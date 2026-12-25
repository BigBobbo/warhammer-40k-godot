// Manual wound allocation (AllocationGroupOverlay's pick step): flows.savesPreview rolls the first pending shooting
// save batch exactly as ALLOCATE_SAVES {rng_seed} will, so the defender picks casualties before the action is sent.
// cf_g01: Allarus Custodians shoot Gretchin Alpha (human seats). The panel / board clicks are in scripts/e2e.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveSessionFromBundle, resolveAnchor } from '../src/index.ts';
import * as F from '../src/flows.ts';
import { B, engineTables } from './support/cf-g01.ts';

import type { Dict } from '../src/flows.ts';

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
  const first = F.savesPreview(s.ctx, s.state, 1)!;
  assert.equal(first.batches[0].step, 'reroll', 'the defender (3 CP) is offered the Command Re-roll first');
  const pv = F.savesPreview(s.ctx, s.state, 1, null)!; // Keep Rolls
  const p = pv.batches[0];
  assert.equal(pv.batches.length, 1, 'shooting: the first pending batch');
  assert.deepEqual(p.rolls, first.batches[0].rolls, 'Keep Rolls: the same dice');
  assert.deepEqual(F.savesPreview(s.ctx, s.state, 1, null)!.batches[0].rolls, p.rolls, 'same seed, same dice');
  assert.equal(p.step, 'pick');
  assert.equal(p.reroll, null);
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
  const p = F.savesPreview(s.ctx, s.state, 1, null)!.batches[0];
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

test('savesPreview: Command Re-roll of a failed save die — the previewed re-roll is the one ALLOCATE_SAVES {command_reroll} rolls, and it costs 1 CP', () => {
  const s = shot();
  const pv0 = F.savesPreview(s.ctx, s.state, 1)!;
  const b0 = pv0.batches[0];
  assert.equal(b0.step, 'reroll');
  assert.ok(b0.failedDice.length > 0 && b0.failedDice.length === b0.failed, 'every failed die is offered');
  assert.equal(F.savesPreview(s.ctx, s.state, 1, b0.rolls.findIndex((_r, i) => !b0.failedDice.includes(i))), null, 'a passed die cannot be re-rolled');
  const die = b0.failedDice[0];
  const pv = F.savesPreview(s.ctx, s.state, 1, die)!;
  const b = pv.batches[0];
  assert.deepEqual(b.reroll && { die: b.reroll.die, original: b.reroll.original }, { die, original: b0.rolls[die] });
  assert.equal(b.rolls[die], b.reroll!.new);
  assert.ok(b.step === 'pick' || b.step === 'done');
  const picks = b.step === 'pick' ? Object.keys(b.required).flatMap((g) => b.members[g].filter((v) => b.candidates.includes(v) && !b.locked[g].includes(v)).slice(0, b.required[g] - b.locked[g].length)) : null;
  const a = F.manualSavesAction(pv, [picks]);
  assert.deepEqual((a.payload as Dict).command_reroll, { die_index: die });
  const def = String(b.defender);
  const cp0 = Number(s.state.players[def].cp);
  const alive = (): number => (s.state.units[b.targetId].models as Dict[]).filter((m) => m.alive !== false).length;
  const alive0 = alive();
  const r = s.dispatch(a);
  assert.ok(r.success, r.error);
  assert.equal(Number(s.state.players[def].cp), cp0 - 1, 'the Command Re-roll costs 1 CP');
  assert.equal(alive0 - alive(), b.casualties, 'the casualties are the previewed (post re-roll) ones');
  const save = ((s.state.phase_state.shooting.dice_log ?? []) as Dict[]).filter((d) => /save/.test(String(d.context))).at(-1)!;
  assert.deepEqual(save.rolls_raw, b.rolls, 'the logged save dice carry the re-rolled die');
});

test('AllocationGroupOverlay step 1 (Z2 gap row 108): the groups and default order before the roll; a reordered legal order goes in ALLOCATE_SAVES `order` and decides which group takes the failed saves', () => {
  const s = shot();
  const ag = F.allocationGroups(s.ctx, s.state);
  assert.equal(ag.length, 1);
  assert.equal(ag[0].targetId, 'U_GRETCHIN_A');
  assert.equal(ag[0].groups.length, 2, JSON.stringify(ag[0].groups));
  assert.match(ag[0].groups[0].label, /^\d+ model\(s\) {2}W\d+ {2}Sv(\d\+|-) {2}InSv(\d\+|-)( {2}\[wounded\])?$/);
  const def = ag[0].order;
  const rev = [...def].reverse();
  assert.deepEqual(F.allocationOrderCheck(s.ctx, s.state, 0, def), { valid: true, errors: [] });
  assert.equal(F.allocationOrderCheck(s.ctx, s.state, 0, rev).valid, true, 'two non-CHARACTER groups, nothing wounded: either order is legal');
  assert.equal(F.allocationOrderCheck(s.ctx, s.state, 0, [def[0]]).valid, false, 'every group exactly once');
  const a = F.savesPreview(s.ctx, s.state, 1, null)!;
  const b = F.savesPreview(s.ctx, s.state, 1, null, [rev])!;
  assert.deepEqual(b.orders, [rev]);
  assert.deepEqual(b.batches[0].rolls, a.batches[0].rolls, 'the order changes no die');
  assert.ok(a.batches[0].failed > 0, 'setup: some saves fail');
  assert.notDeepEqual(a.batches[0].required, b.batches[0].required, 'the order changes which models the failed saves remove');
  const act = F.manualSavesAction(b, [null]);
  assert.deepEqual(act.payload.order, rev);
  const w2 = (st: Dict): Dict => (st.units.U_GRETCHIN_A.models as Dict[]).find((m) => Number(m.wounds ?? 1) === 2)!;
  assert.equal(ag[0].groups.find((g) => g.id === def[0])?.label.includes('W2'), true, 'setup: the default order puts the W2 model first');
  const r = s.dispatch(act);
  assert.ok(r.success, r.error);
  assert.notEqual(w2(s.state).alive, false, 'W1 group first: the W2 model survives');
  const s2 = shot();
  assert.ok(s2.dispatch(F.manualSavesAction(F.savesPreview(s2.ctx, s2.state, 1, null)!, [null])).success);
  assert.equal(w2(s2.state).alive, false, 'default order (W2 group first): the W2 model is removed');
});
