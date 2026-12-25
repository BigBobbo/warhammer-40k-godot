// The Ork code inside Godot's phases (src/codex/orks/phases), exercised the
// way the Godot phases call it. Expected values are read off the Godot source
// (FightPhase.gd:3068-3215, CommandPhase.gd:1483-1531, ShootingPhase.gd:5357-5397,
// 5694-5710, MovementPhase.gd:6444-6537); the Godot tests that drive these
// paths do so through the unported phases (test_ork_codex_fight.gd
// Fight On Death sections, test_ork_army_rules_11e.gd A) and are ported with
// the phases.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { applyChanges } from '../src/core/diff.ts';
import { Tx } from '../src/core/tx.ts';
import { withGameLogSink } from '../src/core/game-log.ts';
import { waaaghEffectsSummary } from '../src/codex/orks/army-rules.ts';
import type { Change } from '../src/core/diff.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { registerCodexModules } from '../src/codex/index.ts';
import { orkCommandPhase as CMD, orkFightPhase as FIGHT, orkMovementPhase as MOVE, orkShootingPhase as SHOOT } from '../src/codex/orks/index.ts';
import { vec } from '../src/compat/f32.ts';
import { GODOT_FAITHFUL, godotDefectsWithout } from '../src/engine/defects.ts';

type Dict = { [k: string]: any };
const ctx = createContext({ registry: new PhaseRegistry([]), codex: registerCodexModules() });
const fixedRng = (...rolls: number[]) => (() => ({ rollD6: (n: number) => rolls.splice(0, n) })) as never;

function board(): Dict {
  const model = (id: string, x: number) => ({ id, alive: true, wounds: 2, current_wounds: 2, base_mm: 32, position: { x, y: 100 } });
  return {
    meta: { active_player: 1, battle_round: 2, phase: 10 },
    units: {
      A: { id: 'A', owner: 1, meta: { name: 'Boyz', keywords: ['ORKS'] }, flags: { ork11e_fod_mode: 'riled_up', ork11e_fod_source: "Orks is Never Beaten" }, models: [model('m1', 0), model('m2', 50), model('m3', 100)] },
      B: { id: 'B', owner: 2, meta: { name: 'Guard' }, flags: {}, models: [model('g1', 400)] },
    },
    phase_state: { fight: { _ork11e_selected_to_fight: {}, _ork11e_fod_rolled: {}, _ork11e_fod_destroyer: {}, units_that_fought: [], active_fighter_id: 'B' } },
  };
}
const groups = (uid: string): string[] => [uid];

test('Fight On Death intercept: a kept model, the pending list, the destroyer (FightPhase.gd:3068-3175)', () => {
  const s = board();
  const env = { ctx, state: s };
  const kills: Change[] = [
    { op: 'set', path: 'units.A.models.0.alive', value: false } as Change,
    { op: 'set', path: 'units.A.models.1.alive', value: false } as Change,
    { op: 'set', path: 'units.B.models.0.alive', value: false } as Change,
  ];
  const r = FIGHT.fodIntercept(env, kills, groups, fixedRng(4, 3));
  assert.equal((r.changes[0] as Dict).value, true, 'a 4 (4+ needed, no modifier): the model stays');
  assert.equal((r.changes[0] as Dict).ork11e_fod_rolled, true, 'the rolled marker rides the diff');
  assert.equal((r.changes[1] as Dict).value, false, 'a 3: removed');
  assert.equal((r.changes[2] as Dict).value, false, 'a unit without the rule is untouched');
  assert.deepEqual(r.changes[3], { op: 'set', path: `units.A.flags.${FIGHT.FLAG_FOD_PENDING}`, value: [0] }, 'pending list appended');
  assert.equal(r.dice.length, 2, 'one dice block per roll');
  assert.equal(r.dice[0].threshold, '4+');
  assert.deepEqual(r.phase_diffs, [
    { op: 'set', path: 'phase_state.fight._ork11e_fod_rolled', value: { 'A:0': true, 'A:1': true } },
    { op: 'set', path: 'phase_state.fight._ork11e_fod_destroyer', value: { A: 'B' } },
  ]);
  assert.ok(r.log[0].includes('NOT REMOVED') && r.log[1].endsWith('removed'));
  assert.equal((kills[0] as Dict).value, false, 'the input diffs are not mutated');
  applyChanges(s, r.changes);
  applyChanges(s, r.phase_diffs);
  // A second pass over the same kill does not roll again.
  const again = FIGHT.fodIntercept(env, [{ op: 'set', path: 'units.A.models.1.alive', value: false } as Change], groups, fixedRng());
  assert.equal(again.dice.length, 0, 'each model is rolled for once');
  // End of the activation: the kept model is removed and credited.
  const rm = FIGHT.fodRemove(s, ['A'], 'its unit has fought');
  assert.deepEqual(rm.diffs, [
    { op: 'set', path: 'units.A.models.0.alive', value: false },
    { op: 'set', path: `units.A.flags.${FIGHT.FLAG_FOD_PENDING}`, value: [] },
  ]);
  assert.deepEqual(rm.destroyed_by, { A: 'B' });
  assert.deepEqual(FIGHT.fodRemoveAll(s, 'x').diffs.length, 2, 'remove_all finds the same unit');
});

test('Fight On Death: a unit already selected to fight is not rolled for', () => {
  const s = board();
  s.phase_state.fight.units_that_fought = ['A'];
  const r = FIGHT.fodIntercept({ ctx, state: s }, [{ op: 'set', path: 'units.A.models.2.alive', value: false } as Change], groups, fixedRng(6));
  assert.equal((r.changes[0] as Dict).value, false);
  assert.equal(r.dice.length, 0);
  assert.ok(r.log[0].includes('already been selected to fight'));
});

test('CALL_WAAAGH (CommandPhase.gd:549-577, 1483-1531) on ork11e_o34_active', () => {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/ork11e_o34_active.w40ksave', import.meta.url)), { codec: nodeGzipCodec });
  if (!r.ok) throw new Error('fixture');
  const s = r.state as unknown as Dict;
  s.faction_ability_manager = { player_abilities: { 1: ['Waaagh!'], 2: [] }, waaagh_used: { 1: false, 2: false }, waaagh_active: { 1: false, 2: false } };
  s.meta.active_player = 1;
  const env = { ctx, state: s };
  const acts = CMD.waaaghCommandActions(env, 1);
  assert.deepEqual(acts.map((a) => a.type), ['CALL_WAAAGH']);
  assert.deepEqual(CMD.validateCallWaaagh(env, 1), []);
  assert.deepEqual(CMD.validateCallWaaagh(env, 2), ['Waaagh! is not available (already used or not an Ork player)']);
  const res = CMD.handleCallWaaagh(env, 1);
  assert.ok(res.success);
  applyChanges(s, res.changes);
  assert.equal(s.faction_ability_manager.waaagh_used['1'], true);
  assert.equal(s.units.U_BOYZ_B.flags.effect_invuln, 5);
  assert.deepEqual(res.phase_log_entry, { type: 'CALL_WAAAGH', player: 1, turn: s.meta.battle_round });
  assert.deepEqual(CMD.waaaghCommandActions(env, 1), [], 'spent: no entry');
  assert.equal(CMD.handleCallWaaagh(env, 1).success, false);
});

test('post-shot context (ShootingPhase.gd:5357-5397)', () => {
  const s = board();
  s.units.B.models[0].current_wounds = 1;
  const diceLog = [
    { context: 'to_hit', successes: 0, target_unit_id: 'X' },
    { context: 'to_hit', successes: 2, target_unit_id: 'B', weapon_id: 'w1' },
    { context: 'to_wound', successes: 1, target_unit_id: 'B', weapon_id: 'w1' },
  ];
  const tr = { _ork11e_shot_dice_start: 1, _ork11e_shot_hits: { C: 1 }, _ork11e_pre_shot_wounds: { B: 2 }, _sm11e_pre_shot_alive: { B: 1 } };
  const ctxOut = SHOOT.postShotCtx(s, diceLog, tr);
  assert.deepEqual(ctxOut.hit_unit_ids, ['B', 'C']);
  assert.deepEqual(ctxOut.wounded_unit_ids, ['B']);
  assert.deepEqual(ctxOut.targeted_unit_ids, ['B', 'C']);
  assert.deepEqual(ctxOut.hit_by_weapon, { w1: ['B'] });
  assert.deepEqual(ctxOut.models_destroyed_unit_ids, []);
  const d = SHOOT.beginShotTrackingDiffs(s, 'A', 7);
  assert.deepEqual(d[2], { op: 'set', path: 'phase_state.shooting._ork11e_pre_shot_wounds', value: { B: 1 } });
  assert.deepEqual(SHOOT.shootersToQueue(s, 'SHOOT', 0, {}, ['A', 'B'], []), ['A'], 'only the active player\'s shooters');
  assert.deepEqual(SHOOT.shootersToQueue(s, 'SKIP_UNIT', 0, {}, ['A'], []), []);
  const entries = SHOOT.postShotEntries(s, 'A', ctxOut);
  assert.deepEqual(entries.map((e) => [e.player, e.window_id]), [[1, 'unit_has_shot'], [2, 'enemy_has_shot']]);
});

test('GUN-CRAZY SHOW-OFFS value helpers (ShootingPhase.gd:5694-5710)', () => {
  assert.equal(SHOOT.avgValue('D6'), 3.5);
  assert.equal(SHOOT.avgValue('2D3'), 4);
  assert.equal(SHOOT.avgValue('D6+1'), 4.5);
  assert.equal(SHOOT.avgValue('3'), 3);
  assert.equal(SHOOT.avgValue(' d3 + 2 '), 4);
});

test('AI reactive move search (MovementPhase.gd:6444-6537)', () => {
  assert.equal(MOVE.moveTypeOf('FALL_BACK'), 'fall_back');
  assert.equal(MOVE.moveTypeOf('DISEMBARK'), 'disembark');
  const entries = [{ pos: vec(0, 0) }, { pos: vec(40, 0) }];
  const seen: Array<{ x: number; y: number }> = [];
  const v = MOVE.autoReactiveTranslation(entries, 1, 6, {}, vec(20, -400), (t) => {
    seen.push(t);
    return seen.length === 3;
  });
  assert.ok(v !== null);
  assert.equal(seen.length, 3, 'first legal heading wins');
  assert.ok(Math.abs(Math.hypot(seen[0].x, seen[0].y) - (6 - 0.05) * 40) < 1e-3, 'full distance first: cap - 0.05"');
  assert.ok(Math.abs(seen[0].x) < 1e-3 && seen[0].y < 0, 'straight at the target');
  assert.equal(MOVE.autoReactiveTranslation(entries, 1, 6, {}, null, () => false), null, 'no legal move');
  const s = board();
  s.board = { objectives: [{ id: 'o1', position: { x: 0, y: 1000 } }, { id: 'o2', position: { x: 0, y: 200 } }] };
  const t = MOVE.autoMoveTarget(s, 1, vec(0, 100), {}, { o2: 1 }, () => null, () => false);
  assert.deepEqual(t, vec(0, 1000), 'skips the objective the player controls');
  const rec = MOVE.reactiveActiveMove(s, 'A', 3, 'SCARPER!', 1, (m) => m.position);
  assert.equal(rec.move_cap_inches, 3);
  assert.deepEqual(Object.keys(rec.original_positions), ['A:m1', 'A:m2', 'A:m3']);
});

test('Big Booms (UnitAbilityManager.gd:3746-3851, ShootingPhase.gd:1553-1575): wave rolls, counter tick, Z1-P1', async () => {
  const { SeedSource } = await import('../src/rng/seeds.ts');
  const { GodotRng } = await import('../src/rng/index.ts');
  const m = (id: string, x: number) => ({ id, alive: true, base_mm: 32, position: { x: x * 40, y: 400 } });
  const s: Dict = {
    meta: { active_player: 1 },
    units: {
      STOMPA: { id: 'STOMPA', owner: 1, meta: { abilities: [{ name: 'Big Booms' }], weapons: [{ name: 'Supa-kannon' }] }, models: [m('s1', 0)] },
      T: { id: 'T', owner: 2, meta: {}, models: [m('t1', 30)] },
      NEAR: { id: 'NEAR', owner: 2, meta: {}, models: [m('n1', 32)] },
      FAR: { id: 'FAR', owner: 2, meta: {}, models: [m('f1', 50)] },
    },
  };
  // Z1-P1: the ability lives in meta.abilities, Godot reads the top-level `abilities`: no wave, no draw.
  const rng = new GodotRng(5n);
  const before = rng.randiRange(1, 6);
  const rng2 = new GodotRng(5n);
  assert.deepEqual(SHOOT.rollBigBoomsConcussiveWave(s, 'STOMPA', 'T', rng2), []);
  assert.equal(rng2.randiRange(1, 6), before, 'no die drawn');
  // With the top-level list Godot checks: the target and every unit within 3" of it, 5+ struck.
  s.units.STOMPA.abilities = ['Big Booms'];
  const r = SHOOT.rollBigBoomsConcussiveWave(s, 'STOMPA', 'T', new GodotRng(7n));
  assert.deepEqual(r.map((x) => x.unit_id), ['T', 'NEAR']);
  const ref = new GodotRng(7n);
  assert.deepEqual(r.map((x) => x.roll), [ref.randiRange(1, 6), ref.randiRange(1, 6)]);
  for (const x of r) assert.equal(x.struck, x.roll >= 5);
  // The assignment step makes the action's RNG for any supa-kannon (test-seed counter tick), none otherwise.
  delete s.units.STOMPA.abilities;
  const seeds = new SeedSource({ testModeSeed: 1001, counter: 3 });
  const c2 = createContext({ registry: new PhaseRegistry([]), seeds });
  SHOOT.bigBoomsOnAssignment({ ctx: c2, state: s }, { type: 'ASSIGN_TARGET' }, 'STOMPA', 'stompa_lascannon', 'T');
  assert.equal(seeds.counter, 3, 'another weapon: no RNG');
  const res = SHOOT.bigBoomsOnAssignment({ ctx: c2, state: s }, { type: 'ASSIGN_TARGET' }, 'STOMPA', 'stompa_supa-kannon', 'T');
  assert.equal(seeds.counter, 4, 'supa-kannon: rng_for_action ticks the counter');
  assert.equal(res.pending, null);
  assert.deepEqual(SHOOT.bigBoomsMortalWounds({ ctx: c2, state: s }, {}, []).diffs, [], 'nothing pending: no RNG');
  assert.equal(seeds.counter, 4);
});

test('CALL_WAAAGH writes its Game Log line (FactionAbilityManager.gd:312-314 GameEventLog.add_player_entry) as a game_log event of the run', () => {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/ork11e_o34_active.w40ksave', import.meta.url)), { codec: nodeGzipCodec });
  if (!r.ok) throw new Error('fixture');
  const s = r.state as unknown as Dict;
  s.faction_ability_manager = { player_abilities: { 1: ['Waaagh!'], 2: [] }, waaagh_used: { 1: false, 2: false }, waaagh_active: { 1: false, 2: false } };
  s.meta.active_player = 1;
  const tx = new Tx(s as never);
  const res = withGameLogSink(tx, () => CMD.handleCallWaaagh({ ctx, state: s }, 1));
  assert.ok(res.success);
  assert.deepEqual(tx.events.filter((e) => e.type === 'game_log'), [{ type: 'game_log', player: 1, text: `WAAAGH! Called — ${waaaghEffectsSummary()}!` }]);
});

// ---------------------------------------------------------------- fixed: Z1-P1
// Kannonwagon, Big Booms (Warhammer Legends faction pack, 11e v1.2; checked by C1 on Wahapedia): "In your Shooting
// phase, just after selecting a target for this model's supa-kannon, roll one D6 for the target unit and every other
// unit within 3" of that unit: on a 5+, the unit being rolled for is struck by a concussive wave. After this model has
// finished making its attacks against that target unit this phase, each unit struck by a concussive wave this phase
// suffers D3 mortal wounds." Godot reads the ability from the top-level `abilities` (never set on army units: no wave,
// GODOT DEFECT Z1-P1, copied by default: the test above). Fixed: meta.abilities.
describe('fixed: Z1-P1', () => {
  const m = (id: string, x: number) => ({ id, alive: true, base_mm: 32, wounds: 2, current_wounds: 2, position: { x: x * 40, y: 400 } });
  const wagon = (): Dict => ({
    meta: { active_player: 1 },
    units: {
      KW: { id: 'KW', owner: 1, meta: { name: 'Kannonwagon', abilities: [{ name: 'Big Booms' }], weapons: [{ name: 'Supa-kannon' }] }, models: [m('k1', 0)] },
      T: { id: 'T', owner: 2, meta: { name: 'Target' }, models: [m('t1', 30), m('t2', 31)] },
      NEAR: { id: 'NEAR', owner: 2, meta: { name: 'Near' }, models: [m('n1', 32), m('n2', 33)] },
      FAR: { id: 'FAR', owner: 2, meta: { name: 'Far' }, models: [m('f1', 50)] },
    },
  });

  test('the wave is rolled for the target and every other unit within 3" of it (meta.abilities)', async () => {
    const { GodotRng } = await import('../src/rng/index.ts');
    const s = wagon();
    assert.deepEqual(SHOOT.rollBigBoomsConcussiveWave(s, 'KW', 'T', new GodotRng(7n)), [], 'Godot-faithful: no wave');
    const r = SHOOT.rollBigBoomsConcussiveWave(s, 'KW', 'T', new GodotRng(7n), false);
    assert.deepEqual(r.map((x) => x.unit_id), ['T', 'NEAR'], 'two D6: the target and the unit within 3"');
    const ref = new GodotRng(7n);
    assert.deepEqual(r.map((x) => x.roll), [ref.randiRange(1, 6), ref.randiRange(1, 6)]);
    for (const x of r) assert.equal(x.struck, x.roll >= 5, '5+ struck');
    // "every other unit within 3\"": the Kannonwagon itself too, when it is that close (Godot leaves it out)
    s.units.KW.models[0].position = { x: 29 * 40, y: 400 };
    assert.deepEqual(SHOOT.rollBigBoomsConcussiveWave(s, 'KW', 'T', new GodotRng(7n), false).map((x) => x.unit_id).sort(), ['KW', 'NEAR', 'T']);
  });

  test('through the hooks (ctx.settings.godotDefects without Z1-P1): struck units suffer D3 mortal wounds after the attacks', async () => {
    const { SeedSource } = await import('../src/rng/seeds.ts');
    const s = wagon();
    const c = createContext({ registry: new PhaseRegistry([]), codex: registerCodexModules(), seeds: new SeedSource({ testModeSeed: 1001, counter: 0 }), settings: { godotDefects: godotDefectsWithout('Z1-P1') } } as never);
    const faithful = createContext({ registry: new PhaseRegistry([]), codex: registerCodexModules(), seeds: new SeedSource({ testModeSeed: 1001, counter: 0 }), settings: { godotDefects: GODOT_FAITHFUL } } as never);
    assert.equal(SHOOT.bigBoomsOnAssignment({ ctx: faithful, state: s }, { type: 'ASSIGN_TARGET' }, 'KW', 'kannonwagon_supa-kannon', 'T').pending, null, 'faithful: nothing pending');
    // seeds whose first two D6 include a 5+, so a wave lands (the rolls are the action RNG's: rng_for_action)
    let res: { pending: Dict | null; log: string[] } = { pending: null, log: [] };
    let seed = 1001;
    for (; seed < 1100 && res.pending === null; seed++) {
      const cs = createContext({ registry: new PhaseRegistry([]), codex: registerCodexModules(), seeds: new SeedSource({ testModeSeed: seed, counter: 0 }), settings: { godotDefects: godotDefectsWithout('Z1-P1') } } as never);
      res = SHOOT.bigBoomsOnAssignment({ ctx: cs, state: s }, { type: 'ASSIGN_TARGET' }, 'KW', 'kannonwagon_supa-kannon', 'T');
    }
    assert.ok(res.pending !== null, 'a seed with a struck unit');
    const pending = res.pending as Dict;
    assert.deepEqual((pending.rolls as Dict[]).map((x) => x.unit_id), ['T', 'NEAR'], 'two D6 rolled');
    const struck = pending.struck_unit_ids as string[];
    assert.ok(struck.length > 0 && struck.every((u) => (pending.rolls as Dict[]).find((x) => x.unit_id === u)!.roll >= 5));
    const mw = SHOOT.bigBoomsMortalWounds({ ctx: c, state: s }, {}, [pending]);
    for (const u of struck) assert.ok(mw.diffs.some((d) => String(d.path).startsWith(`units.${u}.`)), `${u} suffers mortal wounds`);
    assert.ok(mw.log.every((l) => /^Big Booms: \w+ suffers [123] mortal wound\(s\)$/.test(l)) && mw.log.length === struck.length, 'D3 each');
    assert.ok(!mw.diffs.some((d) => String(d.path).startsWith('units.FAR.')), 'the unit beyond 3" is untouched');
  });
});
