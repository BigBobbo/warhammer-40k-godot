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
  assert.equal(F.savesPreview(s.ctx, s.state, 1)?.batches[0].targetId, 'U_GRETCHIN_A');
  const pv = F.savesPreview(s.ctx, s.state, 1)!;
  const p = pv.batches[0];
  assert.equal(pv.batches.length, 1, 'shooting: the first pending batch');
  assert.deepEqual(F.savesPreview(s.ctx, s.state, 1)!.batches[0].rolls, p.rolls, 'same seed, same dice');
  assert.equal(p.step, 'pick');
  const gid = Object.keys(p.required)[0];
  const need = p.required[gid] - p.locked[gid].length;
  const free = p.members[gid].filter((v) => p.candidates.includes(v) && !p.locked[gid].includes(v));
  const picks = free.slice(-need);
  const spared = free[0];
  assert.ok(!picks.includes(spared));
  const a = F.manualSavesAction(pv, [picks]);
  assert.deepEqual(a.payload, { rng_seed: 1, casualty_picks: [...picks].sort((x, y) => x - y) });
  const r = s.dispatch(a);
  assert.ok(r.success, r.error);
  const dead = (vi: number): boolean => (s.state.units[p.models[vi].unitId].models as Dict[]).find((m) => String(m.id) === p.models[vi].modelId)!.alive === false;
  assert.ok(picks.every(dead), 'the picked models are removed');
  assert.equal(dead(spared), false, 'an unpicked candidate survives');
});

test('savesPreview: a wrong pick count is refused by the engine (the overlay never sends one)', () => {
  const s = shot();
  const p = F.savesPreview(s.ctx, s.state, 1)!.batches[0];
  const gid = Object.keys(p.required)[0];
  const free = p.members[gid].filter((v) => p.candidates.includes(v) && !p.locked[gid].includes(v));
  const r = s.dispatch({ type: 'ALLOCATE_SAVES', player: p.defender, payload: { rng_seed: 1, casualty_picks: free.slice(0, 1) } });
  assert.equal(r.success, false);
  assert.match(String(r.error), /pick \d+ model\(s\), got 1/);
});

test('savesPreview FIGHT: every pending melee batch rolled ahead; ALLOCATE_SAVES {rng_seed, allocations} rolls exactly those dice (g03 #427)', async () => {
  const { readFileSync } = await import('node:fs');
  const { gunzipSync } = await import('node:zlib');
  const { parseGodotJson } = await import('@w40k/engine/state');
  const { availableActionsFor } = await import('../src/actions.ts');
  const g03 = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(new URL('../../engine/test/fixtures/replay/g03_cvo_disruption_vs_purge_the_foe_2_4003.json.gz', import.meta.url))))) as never;
  const s = liveSessionFromBundle(g03, engineTables(), 427, { seats: 'human' });
  for (let i = 0; i < 40; i++) {
    const av = availableActionsFor(s.ctx, s.state).actions;
    if (av.some((a) => a.type === 'APPLY_MELEE_SAVES')) break;
    const a = ['PILE_IN', 'END_PILE_IN', 'SELECT_FIGHTER', 'ROLL_DICE', 'CONFIRM_AND_RESOLVE_ATTACKS', 'ASSIGN_ATTACKS_UI', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES'].map((t) => av.find((x) => x.type === t)).find(Boolean)!;
    assert.ok(a, `step ${i}: ${av.map((x) => x.type).join(',')}`);
    if (a.type === 'ASSIGN_ATTACKS_UI') {
      const f = F.fightAttackTargets(s.ctx, s.state, av)!;
      const ws = F.meleeWeaponIds(s.ctx, s.state, f.fighter);
      assert.ok(f.targets.some((t) => ws.some((x) => s.dispatch({ type: 'ASSIGN_ATTACKS', unit_id: f.fighter, target_id: t, weapon_id: x.id }).success)));
      continue;
    }
    assert.ok(s.dispatch(a.type === 'ROLL_DICE' ? a : (F.asDispatchable(a) ?? a)).success, String(a.type));
  }
  const pending = (s.state.phase_state.fight.pending_melee_save_data ?? []) as Dict[];
  assert.ok(pending.length > 0, 'melee saves pending');
  const pv = F.savesPreview(s.ctx, s.state, 7)!;
  assert.equal(pv.phase, 10);
  assert.equal(pv.batches.length, pending.length, 'every pending melee batch');
  const a = F.manualSavesAction(pv, pv.batches.map(() => null));
  assert.deepEqual(a.payload, { rng_seed: 7, allocations: pv.batches.map(() => ({})) });
  assert.ok(s.dispatch(a).success);
  const saves = ((s.state.phase_state.fight.dice_log ?? []) as Dict[]).filter((d) => d.context === 'save');
  assert.deepEqual(saves.slice(-pv.batches.length).map((d) => d.rolls_raw), pv.batches.map((b) => b.rolls), 'the phase rolled the previewed dice');
});
