// Ports of the rules asserts of 40k/tests/test_iss045_allocation_overlay.gd,
// test_melee_defender_allocation_11e.gd (the batch part; the APPLY_MELEE_SAVES
// phase handling and the CP payment are items 2.15 / 2.8) and
// test_casualty_preference.gd E + H (folded unit), plus the ALLOCATE_SAVES flow
// that replaces AllocationGroupOverlay's dice (order, precision, Command
// Re-roll, casualty picks, auto mode, bodyguard check).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GodotRng } from '../src/rng/index.ts';
import { createContext } from '../src/engine/index.ts';
import { PhaseRegistry } from '../src/core/index.ts';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import { buildAttachedAllocationUnit11e, resolveAllocationBatch11e } from '../src/damage/allocation-11e.ts';
import { computePreferredTargets } from '../src/damage/casualty-preference.ts';
import { pickCasualties, rerollSave, resolveAllocateSaves, startAllocation, failedRollIndices } from '../src/damage/allocate-saves.ts';

type O = { [k: string]: any };
const ctxWith = (over: O = {}) => createContext({ registry: new PhaseRegistry([]), ...over });
const CTX = ctxWith();
const env = (state: O, ctx = CTX) => ({ ctx, state });

function attachedUnits(): O {
  return {
    U_SERAPHIM: { id: 'U_SERAPHIM', owner: 2, flags: {}, attachment_data: { attached_characters: ['U_CELESTINE'] },
      meta: { name: 'Seraphim', keywords: ['INFANTRY'], stats: { toughness: 3, save: 3, wounds: 1 } },
      models: [0, 1, 2, 3].map((i) => ({ id: `s${i}`, alive: true, wounds: 1, current_wounds: 1, base_mm: 32, base_type: 'circular', position: { x: 300, y: 100 + i * 35 } })) },
    U_CELESTINE: { id: 'U_CELESTINE', owner: 2, attached_to: 'U_SERAPHIM', flags: {},
      meta: { name: 'Celestine', keywords: ['INFANTRY', 'CHARACTER'], stats: { toughness: 3, save: 2, wounds: 6, invuln: 4 } },
      models: [{ id: 'c0', alive: true, wounds: 6, current_wounds: 6, invuln: 4, save: 2, base_mm: 32, base_type: 'circular', position: { x: 300, y: 250 } }] },
  };
}
const saveData = (wounds: number, extra: O = {}): O => ({
  target_unit_id: 'U_SERAPHIM', target_unit_name: 'Seraphim', shooter_unit_id: 'U_SHOOTER', weapon_name: 'Test Cannon',
  wounds_to_save: wounds, total_wounds: wounds, ap: -3, damage: 1, damage_raw: '1', base_save: 3,
  is_psychic: false, has_devastating_wounds: false, devastating_wounds: 0, melta_bonus: 0, ...extra,
});
function expectedOutcome(rolls: number[]): { seraphim_alive: number; celestine_wounds: number } {
  let s = 4;
  let c = 6;
  for (const r of [...rolls].sort((a, b) => a - b)) {
    if (s > 0) { if (!(r !== 1 && r - 3 >= 3)) s--; } else if (c > 0) { if (!(r !== 1 && r >= 4)) c--; }
  }
  return { seraphim_alive: s, celestine_wounds: c };
}

test('iss045: resolve_allocation_batch_11e folds the attached unit, honours / rejects orders, remaps diffs', () => {
  const board = { units: attachedUnits(), meta: {} };
  let seed = -1;
  let exp = { seraphim_alive: 0, celestine_wounds: 0 };
  for (let s = 0; s < 2000; s++) {
    const out = expectedOutcome(new GodotRng(BigInt(s)).rollD6(6));
    if (out.seraphim_alive === 0 && out.celestine_wounds < 6) { seed = s; exp = out; break; }
  }
  assert.notEqual(seed, -1);
  const batch = resolveAllocationBatch11e(env(board), saveData(6), [], board, new GodotRng(BigInt(seed)));
  assert.equal(batch.groups.length, 2);
  assert.ok(batch.order_used[batch.order_used.length - 1].startsWith('char'));
  assert.equal(batch.save_rolls.length, 6);
  const b2 = { units: attachedUnits(), meta: {} };
  applyChanges(b2, batch.diffs);
  assert.equal(b2.units.U_SERAPHIM.models.filter((m: O) => m.alive !== false).length, exp.seraphim_alive);
  assert.equal(b2.units.U_CELESTINE.models[0].current_wounds, exp.celestine_wounds, 'CHARACTER diffs remapped to U_CELESTINE');
  const batch2 = resolveAllocationBatch11e(env(board), saveData(6), [batch.order_used[1], batch.order_used[0]], board, new GodotRng(BigInt(seed)));
  assert.deepEqual(batch2.order_used, batch.order_used, 'illegal order -> default');
  assert.deepEqual(board.units, attachedUnits(), 'the board is not mutated');
});

function boyzBoard(n = 10): O {
  const unit = (id: string, owner: number, count: number, x0: number): O => ({ id, owner, flags: {},
    meta: { name: id, keywords: ['INFANTRY'], stats: { toughness: 4, save: 5, wounds: 1, move: 6 } },
    models: Array.from({ length: count }, (_, i) => ({ id: `m${i + 1}`, alive: true, wounds: 1, current_wounds: 1, base_mm: 32, base_type: 'circular', position: { x: x0 + i * 45.0, y: 400.0 } })) });
  return { units: { U_KOMMANDOS: unit('U_KOMMANDOS', 1, 5, 300.0), U_BOYZ: unit('U_BOYZ', 2, n, 900.0) }, players: { 1: { cp: 3 }, 2: { cp: 3 } }, meta: { phase: 10, active_player: 1 } };
}
const boyzSd = (wounds: number): O => ({ target_unit_id: 'U_BOYZ', target_unit_name: 'Boyz', shooter_unit_id: 'U_KOMMANDOS', weapon_name: 'Choppa',
  wounds_to_save: wounds, total_wounds: wounds, ap: -10, damage: 1, damage_raw: '1', base_save: 5, is_psychic: false, has_devastating_wounds: false, devastating_wounds: 0, melta_bonus: 0, is_melee: true });

test('melee defender allocation: forced rolls + the defender\'s picks', () => {
  const board = boyzBoard();
  const summary = resolveAllocationBatch11e(env(board), boyzSd(2), [], board, new GodotRng(11n), { forced_save_rolls: [3, 4], preferred_targets: [7, 8] });
  assert.equal(summary.saves_failed, 2);
  assert.deepEqual(summary.models_destroyed, [7, 8]);
});

test('casualty preference E + H: the batch consumes the order; the folded unit keeps the leader last', () => {
  const model = (id: string, x: number, y: number): O => ({ id, alive: true, wounds: 1, current_wounds: 1, base_mm: 32, base_type: 'circular', position: { x, y } });
  const enemy = { id: 'U_ENEMY', owner: 1, flags: {}, meta: { name: 'U_ENEMY', keywords: ['INFANTRY'], stats: { toughness: 4, save: 3, wounds: 2, objective_control: 2 } }, models: [model('e1', 760, 400)] };
  const boyz = { id: 'U_BOYZ', owner: 2, flags: {}, meta: { name: 'Boyz', keywords: ['INFANTRY'], stats: { toughness: 5, save: 5, wounds: 1, objective_control: 2 } }, models: [0, 1, 2, 3, 4].map((i) => model(`m${i + 1}`, 300 + i * 60, 400)) };
  const s = { units: { U_BOYZ: boyz, U_ENEMY: enemy }, board: { objectives: [] }, meta: {}, players: {} };
  const pref = computePreferredTargets(boyz, { ctx: CTX, state: s });
  const sd = { target_unit_id: 'U_BOYZ', shooter_unit_id: 'U_ENEMY', wounds_to_save: 2, ap: -10, damage: 1, damage_raw: '1', has_devastating_wounds: false };
  const batch = resolveAllocationBatch11e(env(s), sd, [], s, new GodotRng(7n), { forced_save_rolls: [1, 1], preferred_targets: pref });
  assert.equal(batch.casualties, 2);
  assert.deepEqual(batch.models_destroyed, [4, 3]);

  const guard = { id: 'U_GUARD', owner: 2, flags: {}, meta: { name: 'Custodian Guard', keywords: ['INFANTRY'], stats: { toughness: 6, save: 2, wounds: 3, objective_control: 2 } },
    attachment_data: { attached_characters: ['U_LEADER'] }, models: [model('g1', 460, 400), model('g2', 560, 400), model('g3', 760, 400), model('g4', 860, 400)] };
  const leader = { id: 'U_LEADER', owner: 2, flags: {}, attached_to: 'U_GUARD', meta: { name: 'Blade Champion', keywords: ['INFANTRY', 'CHARACTER'], stats: { toughness: 6, save: 2, wounds: 5, objective_control: 1 } }, models: [model('L', 660, 400)] };
  const sh = { units: { U_GUARD: guard, U_LEADER: leader, U_ENEMY: { ...enemy, models: [model('e1', 560, 700)] } }, board: { objectives: [] }, meta: {}, players: {} };
  const folded = buildAttachedAllocationUnit11e(env(sh), 'U_GUARD', sh).unit;
  assert.equal(folded.models.length, 5);
  const o = computePreferredTargets(folded, { ctx: CTX, state: sh }, { defender_player: 2 });
  assert.equal(o[0], 0, 'folded unit reaches the same first pick');
  assert.equal(o[4], 4, 'the attached CHARACTER is the very last pick');
  assert.equal(buildAttachedAllocationUnit11e(env(sh), 'U_LEADER', sh).unit.id, 'U_GUARD', 'a character resolves to its bodyguard (19.02)');
});

test('ALLOCATE_SAVES: seeds follow the overlay (save dice seed, damage seed), illegal order rejected', () => {
  const board = { units: attachedUnits(), meta: {} };
  const rng = new GodotRng(1234n);
  const probe = new GodotRng(1234n);
  const saveSeed = probe.randi();
  const r = resolveAllocateSaves(env(board), saveData(6), 2, {}, board, rng);
  assert.ok(r.success);
  assert.deepEqual(r.session?.current_rolls, new GodotRng(BigInt(saveSeed)).rollD6(6));
  assert.equal(r.session?.batch_seed, probe.randi());
  assert.equal(r.session?.auto_mode, false);
  const bad = resolveAllocateSaves(env(board), saveData(6), 2, { order: ['char_4', 'grp_1_3_0'] }, board, new GodotRng(1n));
  assert.equal(bad.success, false);
  assert.match(bad.errors[0], /Illegal order/);
  // the final diffs are the batch re-run with the same forced dice and damage seed
  const again = resolveAllocationBatch11e(env(board), saveData(6), r.session!.order, board, new GodotRng(BigInt(r.session!.batch_seed)), { forced_save_rolls: r.session!.current_rolls });
  assert.deepEqual(r.batch?.diffs, again.diffs);
});

test('ALLOCATE_SAVES: casualty picks inside a group, Auto-pick, illegal picks', () => {
  const board = boyzBoard();
  const sd = boyzSd(2);
  const st = startAllocation(env(board), sd, 2, {}, board, new GodotRng(5n));
  assert.equal(st.session?.step, 'pick', 'AP-10 vs Sv5+: both fail -> 2 casualties from a 10-model group: a choice');
  assert.deepEqual(st.session?.pick?.required, { grp_1_5_0: 2 });
  assert.equal(st.session?.pick?.candidates.length, 10);
  const r = resolveAllocateSaves(env(board), sd, 2, { casualty_picks: [7, 8] }, board, new GodotRng(5n));
  assert.ok(r.success, r.errors.join());
  assert.deepEqual(r.batch?.models_destroyed, [7, 8]);
  const post = cloneValue(board);
  applyChanges(post, r.diffs);
  assert.equal(post.units.U_BOYZ.models.filter((m: O) => m.alive !== false).length, 8);
  assert.equal(post.units.U_BOYZ.models[7].alive, false);
  assert.deepEqual(r.secondary_reports, ['U_BOYZ']);
  const auto = resolveAllocateSaves(env(board), sd, 2, {}, board, new GodotRng(5n));
  assert.deepEqual(auto.batch?.models_destroyed, [0, 1], 'Auto-pick keeps the engine allocation');
  assert.equal(resolveAllocateSaves(env(board), sd, 2, { casualty_picks: [7] }, board, new GodotRng(5n)).success, false, 'too few picks');
  assert.equal(resolveAllocateSaves(env(board), sd, 2, { casualty_picks: [7, 7] }, board, new GodotRng(5n)).success, false, 'duplicate');
  // a pre-wounded model is locked into the casualty set (05.04)
  const wb = boyzBoard();
  for (const m of wb.units.U_BOYZ.models) { m.wounds = 2; m.current_wounds = 2; }
  wb.units.U_BOYZ.models[3].current_wounds = 1;
  wb.units.U_BOYZ.meta.stats.wounds = 2;
  const ws = startAllocation(env(wb), { ...sd, damage_raw: '2' }, 2, {}, wb, new GodotRng(5n));
  assert.deepEqual(ws.session?.pick?.locked, { grp_2_5_0: [3] });
  const wr = pickCasualties(env(wb), ws.session!, [6], wb);
  assert.deepEqual(wr.batch?.models_destroyed, [3, 6]);
});

test('ALLOCATE_SAVES: Command Re-roll of one failed save die', () => {
  const board = boyzBoard();
  const sd = { ...boyzSd(3), ap: 0 };
  // find a seed where at least one save fails and one passes
  let seed = 0n;
  for (let s = 1n; s < 200n; s++) {
    const st = startAllocation(env(board), sd, 2, {}, board, new GodotRng(s), { commandRerollAvailable: true });
    if (st.session?.step === 'reroll' && st.batch!.saves_passed > 0) { seed = s; break; }
  }
  assert.notEqual(seed, 0n);
  const st = startAllocation(env(board), sd, 2, {}, board, new GodotRng(seed), { commandRerollAvailable: true });
  const failed = failedRollIndices(st.batch!, st.session!.current_rolls);
  const passed = [0, 1, 2].find((i) => !failed.includes(i))!;
  const rng = new GodotRng(seed);
  rng.randi(); rng.randi(); // the save dice seed and the damage seed
  const bad = rerollSave(env(board), cloneValue(st.session!), passed, board, new GodotRng(seed));
  assert.match(bad.errors[0], /did not fail/);
  const s2 = cloneValue(st.session!);
  const rr = rerollSave(env(board), s2, failed[0], board, rng);
  assert.ok(rr.batch);
  assert.equal(s2.command_reroll?.die_index, failed[0]);
  assert.equal(s2.command_reroll?.original, st.session!.current_rolls[failed[0]]);
  assert.equal(s2.current_rolls[failed[0]], s2.command_reroll?.new);
  assert.equal(rerollSave(env(board), s2, null, board, rng).errors.length, 1, 'only one re-roll step');
  // without availability the step is skipped (no failed-die offer)
  const noRr = startAllocation(env(board), sd, 2, {}, board, new GodotRng(seed));
  assert.notEqual(noRr.session?.step, 'reroll');
});

test('ALLOCATE_SAVES: auto mode (AI defender) uses CasualtyPreference; bodyguard wiped -> leader detached', () => {
  const aiCtx = ctxWith({ seats: { isAi: (p: number) => p === 2, networked: false } });
  const board = { units: attachedUnits(), meta: {} };
  const r = resolveAllocateSaves(env(board, aiCtx), saveData(30, { ap: -5 }), 2, { casualty_picks: [0] }, board, new GodotRng(3n));
  assert.ok(r.success);
  assert.equal(r.session?.auto_mode, true);
  assert.deepEqual(r.session?.preferred, computePreferredTargets(buildAttachedAllocationUnit11e(env(board), 'U_SERAPHIM', board).unit, { ctx: aiCtx, state: board }, { defender_player: 2 }));
  const post = cloneValue(board);
  applyChanges(post, r.diffs);
  assert.equal(post.units.U_SERAPHIM.models.filter((m: O) => m.alive !== false).length, 0, '30 wounds at AP-5 wipe the Seraphim');
  assert.equal(post.units.U_CELESTINE.attached_to ?? null, null, 'CharacterAttachmentManager.check_bodyguard_destroyed detached the leader');
  // networked human: never auto
  const net = ctxWith({ seats: { isAi: () => true, networked: true } });
  assert.equal(startAllocation(env(board, net), saveData(1), 2, {}, board, new GodotRng(1n)).session?.auto_mode, false);
});
