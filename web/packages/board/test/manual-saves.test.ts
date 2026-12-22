// Manual wound allocation (AllocationGroupOverlay's pick step): flows.savesPreview rolls the first pending shooting
// save batch exactly as ALLOCATE_SAVES {rng_seed} will, so the defender picks casualties before the action is sent.
// cf_g01: Allarus Custodians shoot Gretchin Alpha (human seats). The panel / board clicks are in scripts/e2e.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveSessionFromBundle, resolveAnchor } from '../src/index.ts';
import * as F from '../src/flows.ts';
import { B, engineTables } from './support/cf-g01.ts';

type Dict = { [key: string]: any };

function shot() {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'shooting-kill'), { seats: 'human' });
  const decl = () => { for (let i = 0; i < 4; i++) { const w = F.pendingWindow(s.state); if (!w) break; assert.ok(s.dispatch(F.declineWindowAction(w)).success); } };
  assert.ok(s.dispatch({ type: 'SELECT_SHOOTER', actor_unit_id: 'U_ALLARUS_CUSTODIANS_A' }).success);
  decl();
  const assigns = F.shootingAssignActions(s.ctx, s.state, 'U_ALLARUS_CUSTODIANS_A', 'U_GRETCHIN_A').map((a) => a.payload);
  assert.ok(s.dispatch({ type: 'SHOOT', actor_unit_id: 'U_ALLARUS_CUSTODIANS_A', payload: { assignments: assigns } }).success);
  decl();
  return s;
}

test('savesPreview: the dice ALLOCATE_SAVES {rng_seed} rolls; the picks go in casualty_picks and are the models removed', () => {
  const s = shot();
  assert.equal(F.savesPreview(s.ctx, s.state, 1)?.targetId, 'U_GRETCHIN_A');
  const p = F.savesPreview(s.ctx, s.state, 1)!;
  assert.deepEqual(F.savesPreview(s.ctx, s.state, 1)!.rolls, p.rolls, 'same seed, same dice');
  assert.equal(p.step, 'pick');
  const gid = Object.keys(p.required)[0];
  const need = p.required[gid] - p.locked[gid].length;
  const free = p.members[gid].filter((v) => p.candidates.includes(v) && !p.locked[gid].includes(v));
  const picks = free.slice(-need);
  const spared = free[0];
  assert.ok(!picks.includes(spared));
  const r = s.dispatch({ type: 'ALLOCATE_SAVES', player: p.defender, payload: { rng_seed: 1, casualty_picks: picks } });
  assert.ok(r.success, r.error);
  const dead = (vi: number): boolean => (s.state.units[p.models[vi].unitId].models as Dict[]).find((m) => String(m.id) === p.models[vi].modelId)!.alive === false;
  assert.ok(picks.every(dead), 'the picked models are removed');
  assert.equal(dead(spared), false, 'an unpicked candidate survives');
});

test('savesPreview: a wrong pick count is refused by the engine (the overlay never sends one)', () => {
  const s = shot();
  const p = F.savesPreview(s.ctx, s.state, 1)!;
  const gid = Object.keys(p.required)[0];
  const free = p.members[gid].filter((v) => p.candidates.includes(v) && !p.locked[gid].includes(v));
  const r = s.dispatch({ type: 'ALLOCATE_SAVES', player: p.defender, payload: { rng_seed: 1, casualty_picks: free.slice(0, 1) } });
  assert.equal(r.success, false);
  assert.match(String(r.error), /pick \d+ model\(s\), got 1/);
});
