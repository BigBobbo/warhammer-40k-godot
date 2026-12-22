// Ported asserts of the Godot mission-core tests (checklist item 2.3):
//   40k/tests/test_oc_per_model_14_02.gd        (sections A-H, J, L, and the MissionManager / battle-shock parts of K, M)
//   40k/tests/test_iss055_objectives_11e.gd     (sections B, C, D; the 11e halves)
//   40k/tests/test_t013_mission_manager_save_load_pin.gd (dump keys, load defaults, save/load round trip)
//   40k/tests/unit/test_sticky_objectives.gd    (apply / persist / break / wrong player / re-init)
// Not ported (other checklist items or 10e): oc_per_model I (10e marker path,
// plan §10.1), K's CasualtyPreference half (2.4), M's CommandPhase /
// FactionAbilityManager recovery diffs (2.7/2.11, Phase 3), N (AI, Phase 4);
// iss055 A (PhaseManager signal wiring: the TS caller runs checkAllObjectives at
// phase/turn end) and its 10e assert; sticky test_ability_marked_as_implemented
// (UnitAbilityManager ABILITY_EFFECTS table, not mission core).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext } from '../src/engine/context.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import { applyChanges } from '../src/core/diff.ts';
import { GodotPackedVector2Array, GodotVector2 } from '../src/state/schema.ts';
import { loadSave, serializeGameState } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { GENERATED_DIR } from '../src/data/build.ts';
import { CodexHooks } from '../src/codex/hooks.ts';
import * as M from '../src/missions/index.ts';
import { DeploymentZones } from '../src/data/zones/index.ts';
import type { Dict } from '../src/missions/index.ts';

const ctx = createContext({ registry: new PhaseRegistry() });

type P = [number, number];

function models(prefix: string, positions: P[], extra: Dict = {}): Dict[] {
  return positions.map(([x, y], i) => ({ id: `${prefix}${i + 1}`, alive: true, base_mm: 32, base_type: 'circular', position: { x, y }, ...extra }));
}

function unit(id: string, owner: number, oc: number, positions: P[]): Dict {
  return {
    id,
    owner,
    status: 2,
    flags: {},
    attached_to: null,
    attachment_data: { attached_characters: [] },
    meta: { name: id, keywords: ['INFANTRY'], stats: { objective_control: oc } },
    models: models(`${id.toLowerCase()}_m`, positions),
  };
}

function row(x: number, y: number, n: number, step = 24.0): P[] {
  return Array.from({ length: n }, (_, i) => [x + i * step, y] as P);
}

function poly(pts: P[]): GodotPackedVector2Array {
  return new GodotPackedVector2Array(pts.map(([x, y]) => new GodotVector2(x, y)));
}

/** A minimal state: board with objectives + terrain, units, an empty mission dump. */
function mkState(objectives: Dict[], units: Dict, terrain: Dict[] = [], mm: Dict = {}): Dict {
  return {
    meta: { battle_round: 1, active_player: 1, phase: 7 },
    board: { objectives, terrain_features: terrain, size: { width: 44, height: 60 } },
    units,
    players: { '1': { cp: 0, vp: 0 }, '2': { cp: 0, vp: 0 } },
    mission_manager: { objective_control_state: {}, sticky_objectives: {}, ...mm },
  };
}

function apply(state: Dict, changes: unknown[]): void {
  const r = applyChanges(state, changes);
  assert.deepEqual(r.issues, [], 'diffs apply cleanly');
}

const feats = (terrain: Dict[]) => M.terrainPiecesFromPx(terrain);

// ── test_oc_per_model_14_02 ─────────────────────────────────────────────

const AREA = { id: 'area_obj', piece_class: 'area', type: 'ruins', polygon: poly([[600, 300], [1100, 300], [1100, 500], [600, 500]]), height_category: 'tall' };
const TERRAIN_OBJ = { id: 'OBJ_T', position: new GodotVector2(620, 400) };
const F_AREA = feats([AREA]);

function loc(obj: Dict, units: Dict, terrain = F_AREA): M.LevelOfControl {
  return M.getLevelOfControl(obj, mkState([obj], units), ctx, terrain, units);
}

function control(obj: Dict, units: Dict, terrain = F_AREA, st?: Dict): { ctrl: number; work: M.ControlWork } {
  const state = st ?? mkState([obj], units);
  const work = M.newControlWork(state);
  return { ctrl: M.checkObjectiveControl(obj, units, state, ctx, work, true, terrain), work };
}

test('oc_per_model A: 10 x OC2 vs 2 x OC3 on a terrain objective', () => {
  const units = { P1_BOYZ: unit('P1_BOYZ', 1, 2, row(640, 340, 10)), P2_ELITE: unit('P2_ELITE', 2, 3, row(700, 460, 2)) };
  const l = loc(TERRAIN_OBJ, units);
  assert.equal(l[1], 20);
  assert.equal(l[2], 6);
  assert.equal(control(TERRAIN_OBJ, units).ctrl, 1);
  assert.equal(M.modelOc(units.P1_BOYZ, units.P1_BOYZ.models[0], ctx, {}), 2);
});

test('oc_per_model B: open-ground marker range vs terrain-objective area', () => {
  const rPx = (32 * 40) / 25.4 / 2; // Measurement.base_radius_px(32) = mm_to_px(32) / 2
  const ctrlPx = 3.78740157 * 40;
  const marker = { id: 'OBJ_M', position: new GodotVector2(1500, 1500) };
  const ub = { P1_IN: unit('P1_IN', 1, 1, [[1500 + ctrlPx + rPx - 2.0, 1500]]), P1_OUT: unit('P1_OUT', 1, 1, [[1500, 1500 - ctrlPx - rPx - 4.0]]) };
  assert.equal(loc(marker, ub)[1], 1, 'the base within 3" of the marker adds, the one beyond does not');
  const ut = { P1_FAR_ON: unit('P1_FAR_ON', 1, 2, [[1080, 480]]), P1_NEAR_OFF: unit('P1_NEAR_OFF', 1, 5, [[560, 400]]) };
  assert.equal(loc(TERRAIN_OBJ, ut)[1], 2, 'terrain objective: only the on-area model adds');
});

test('oc_per_model C: mixed in/out of range models of one unit', () => {
  const units = { P2_MIXED: unit('P2_MIXED', 2, 1, [...row(640, 400, 4), ...row(300, 700, 6)]) };
  assert.equal(loc(TERRAIN_OBJ, units)[2], 4);
});

test('oc_per_model D: equal per-model totals -> uncontrolled and contested', () => {
  const units = { P1_PAIR: unit('P1_PAIR', 1, 2, row(640, 340, 2)), P2_FOUR: unit('P2_FOUR', 2, 1, row(640, 460, 4)) };
  const st = mkState([TERRAIN_OBJ], units, [], { objective_control_state: { OBJ_T: 0 } });
  const { ctrl, work } = control(TERRAIN_OBJ, units, F_AREA, st);
  assert.equal(ctrl, 0);
  assert.equal(work.contested.OBJ_T, true);
});

test('oc_per_model E: battle-shocked unit adds nothing', () => {
  const units = { P1_ONE: unit('P1_ONE', 1, 1, [[640, 340]]), P2_SHOCKED: unit('P2_SHOCKED', 2, 3, row(640, 460, 3)) };
  units.P2_SHOCKED.flags.battle_shocked = true;
  assert.equal(loc(TERRAIN_OBJ, units)[2], 0);
  assert.equal(control(TERRAIN_OBJ, units).ctrl, 1);
});

test('oc_per_model F: per-model profile OC', () => {
  const kroot = unit('P1_KROOT', 1, 1, row(640, 340, 9));
  kroot.meta.model_profiles = { farstalker: { label: 'Kroot Farstalker', stats_override: {} }, hound: { label: 'Kroot Hound', stats_override: { objective_control: 0 } } };
  kroot.models.forEach((m: Dict, i: number) => (m.model_type = i < 5 ? 'farstalker' : 'hound'));
  assert.equal(loc(TERRAIN_OBJ, { P1_KROOT: kroot })[1], 5);
  const king = unit('P2_KING', 2, 6, row(640, 460, 3));
  king.meta.model_profiles = { menhir: { label: 'Triarchal Menhir', stats_override: { objective_control: 1 } } };
  king.models[1].model_type = 'menhir';
  king.models[2].model_type = 'menhir';
  assert.equal(loc(TERRAIN_OBJ, { P2_KING: king })[2], 8);
});

test('oc_per_model G: override per model of its own dict; +OC per model', () => {
  const boyz = unit('P1_BOYZ_G', 1, 2, row(640, 340, 10));
  const banner = unit('P1_BANNER', 1, 2, [[900, 400]]);
  banner.flags.effect_oc_override = 5;
  banner.attached_to = 'P1_BOYZ_G';
  boyz.attachment_data.attached_characters = ['P1_BANNER'];
  assert.equal(loc(TERRAIN_OBJ, { P1_BOYZ_G: boyz, P1_BANNER: banner })[1], 25);
  const trio = unit('P2_TRIO', 2, 2, row(640, 460, 3));
  trio.flags.effect_oc_override = 5;
  assert.equal(loc(TERRAIN_OBJ, { P2_TRIO: trio })[2], 15);
  const show = unit('P2_SHOW', 2, 2, row(640, 460, 5));
  show.flags[M.FLAG_PLUS_OC] = 1;
  assert.equal(loc(TERRAIN_OBJ, { P2_SHOW: show })[2], 15);
  const both = unit('P2_BOTH', 2, 2, row(640, 460, 2));
  both.flags.effect_oc_override = 5;
  both.flags[M.FLAG_PLUS_OC] = 1;
  assert.equal(loc(TERRAIN_OBJ, { P2_BOTH: both })[2], 12);
  const zero = unit('P2_ZERO', 2, 0, row(640, 460, 3));
  zero.flags[M.FLAG_PLUS_OC] = 1;
  assert.equal(loc(TERRAIN_OBJ, { P2_ZERO: zero })[2], 0);
});

test('oc_per_model H: attached unit summed and battle-shocked as one unit', () => {
  const bg = unit('P1_BG', 1, 2, row(640, 340, 5));
  const ldr = unit('P1_LDR', 1, 1, [[800, 340]]);
  ldr.attached_to = 'P1_BG';
  bg.attachment_data.attached_characters = ['P1_LDR'];
  const units = { P1_BG: bg, P1_LDR: ldr };
  assert.equal(loc(TERRAIN_OBJ, units)[1], 11);
  ldr.flags.battle_shocked = true;
  assert.equal(loc(TERRAIN_OBJ, units)[1], 0, 'leader-only flag zeroes the whole attached unit');
  delete ldr.flags.battle_shocked;
  bg.flags.battle_shocked = true;
  assert.equal(loc(TERRAIN_OBJ, units)[1], 0, 'bodyguard-only flag zeroes the leader too');
  assert.ok(M.groupBattleShocked('P1_LDR', units) && M.groupBattleShocked('P1_BG', units));
  for (const m of bg.models) m.alive = false;
  assert.equal(loc(TERRAIN_OBJ, units)[1], 1, "a wiped bodyguard's stale flag does not shock its leader");
});

test('oc_per_model J: secured objective - per-model tie holds, mid-phase lead does not break, phase-end lead does', () => {
  const secObj = { id: 'OBJ_S', position: new GodotVector2(1500, 1500) };
  const st = mkState([secObj], { P1_DREAD: unit('P1_DREAD', 1, 3, [[1500, 1460]]), P2_SQUAD: unit('P2_SQUAD', 2, 1, row(1460, 1540, 3, 30.0)) }, [], {
    objective_control_state: { OBJ_S: 0 },
    objective_contested_state: {},
  });
  apply(st, M.secureObjective(st, 'OBJ_S', 1));
  apply(st, M.checkAllObjectives(st, ctx, { phaseEnd: true }).changes);
  assert.equal(st.mission_manager.objective_control_state.OBJ_S, 1);
  assert.ok(M.isObjectiveSecured(st, 'OBJ_S').secured);
  st.units.P2_SQUAD.models.push(models('p2_extra', [[1550, 1540]])[0]);
  apply(st, M.checkAllObjectives(st, ctx, { phaseEnd: false }).changes);
  assert.ok(M.isObjectiveSecured(st, 'OBJ_S').secured, 'mid-phase lead does not break the lock');
  apply(st, M.checkAllObjectives(st, ctx, { phaseEnd: true }).changes);
  assert.equal(st.mission_manager.objective_control_state.OBJ_S, 2);
  assert.ok(!M.isObjectiveSecured(st, 'OBJ_S').secured);
});

test('oc_per_model K (MissionManager half): the heavy model decides control', () => {
  const cpObj = { id: 'OBJ_C', position: new GodotVector2(700, 426) };
  const hold = unit('P2_HOLD', 2, 1, [[800, 400], [800, 452], [852, 400], [852, 452], [904, 400], [904, 452]]);
  hold.meta.model_profiles = { heavy: { label: 'Heavy', stats_override: { objective_control: 2 } }, trooper: { label: 'Trooper', stats_override: {} } };
  hold.models.forEach((m: Dict, i: number) => (m.model_type = i === 0 ? 'heavy' : 'trooper'));
  const foe = unit('P1_FOE', 1, 3, [[600, 426]]);
  const units = { P2_HOLD: hold, P1_FOE: foe };
  const l = loc(cpObj, units, []);
  assert.equal(l[2], 5);
  assert.equal(l[1], 3);
  assert.equal(control(cpObj, units, []).ctrl, 2);
  hold.models[0].alive = false;
  assert.equal(control(cpObj, units, []).ctrl, 0);
  hold.models[0].alive = true;
  hold.models[1].alive = false;
  assert.equal(control(cpObj, units, []).ctrl, 2);
});

test('oc_per_model L: a unit in Reserves with stale positions adds nothing', () => {
  const ghostObj = { id: 'OBJ_R', position: new GodotVector2(1500, 1500) };
  const ghost = unit('P1_GHOST', 1, 2, row(1460, 1480, 5, 30.0));
  const units = { P1_GHOST: ghost };
  assert.equal(loc(ghostObj, units)[1], 10);
  ghost.status = 7;
  assert.equal(loc(ghostObj, units)[1], 0);
  assert.equal(control(ghostObj, units).ctrl, 0);
});

test('oc_per_model M (OC half): a back-pointer-only leader shocks / un-shocks the group', () => {
  const recObj = { id: 'OBJ_B', position: new GodotVector2(660, 620) };
  const b = unit('BG', 1, 2, row(600, 600, 5, 30.0));
  const l = unit('LDR', 1, 1, [[600, 640]]);
  l.attached_to = 'BG';
  l.flags.battle_shocked = true;
  const units = { BG: b, LDR: l };
  assert.ok(M.groupBattleShocked('BG', units));
  assert.equal(loc(recObj, units)[1], 0);
  delete l.flags.battle_shocked;
  assert.equal(loc(recObj, units)[1], 11, '5 x OC2 + OC1 after recovery');
});

// ── test_iss055_objectives_11e ───────────────────────────────────────────

test('iss055 B: secured objectives (14.03) and battle-shock', () => {
  const st = mkState([{ id: 'OBJ_T', position: new GodotVector2(800, 800) }], {}, [], { objective_control_state: { OBJ_T: 0 } });
  apply(st, M.secureObjective(st, 'OBJ_T', 1));
  assert.ok(M.isObjectiveSecured(st, 'OBJ_T').secured);
  apply(st, M.checkAllObjectives(st, ctx).changes);
  assert.equal(st.mission_manager.objective_control_state.OBJ_T, 1, 'secured objective stays controlled with no units');
  st.units.U_FOE = {
    id: 'U_FOE',
    owner: 2,
    flags: {},
    status: 2,
    meta: { keywords: ['INFANTRY'], stats: { objective_control: 2 } },
    models: [{ id: 'm0', alive: true, base_mm: 32, base_type: 'circular', position: { x: 800, y: 800 } }],
  };
  apply(st, M.checkAllObjectives(st, ctx).changes);
  assert.equal(st.mission_manager.objective_control_state.OBJ_T, 2);
  assert.ok(!M.isObjectiveSecured(st, 'OBJ_T').secured, 'greater enemy control breaks the lock');
  st.units.U_FOE.flags.battle_shocked = true;
  st.mission_manager.sticky_objectives = {};
  st.mission_manager.objective_control_state.OBJ_T = 0;
  apply(st, M.checkAllObjectives(st, ctx).changes);
  assert.equal(st.mission_manager.objective_control_state.OBJ_T, 0, 'battle-shocked unit exerts no control');
});

function iss055State(pos: { x: number; y: number }, extra: Dict = {}): Dict {
  const ruin = { id: 'obj_ruin', type: 'ruins', polygon: poly([[600, 600], [880, 600], [880, 1000], [600, 1000]]), height_category: 'tall' };
  return mkState(
    [{ id: 'OBJ_T', position: new GodotVector2(800, 800) }],
    {
      U_FOE: {
        id: 'U_FOE',
        owner: 2,
        flags: {},
        status: 2,
        meta: { keywords: ['INFANTRY'], stats: { objective_control: 2 } },
        models: [{ id: 'm0', alive: true, base_mm: 32, base_type: 'circular', position: pos }],
      },
      ...extra,
    },
    [ruin],
    { objective_control_state: { OBJ_T: 0 } },
  );
}

function ctrlAfterCheck(st: Dict): number {
  apply(st, M.checkAllObjectives(st, ctx).changes);
  return st.mission_manager.objective_control_state.OBJ_T;
}

test('iss055 C: terrain objectives (14.01)', () => {
  assert.equal(ctrlAfterCheck(iss055State({ x: 620, y: 620 })), 2, 'inside the area, ~6" from the marker: controls');
  assert.equal(ctrlAfterCheck(iss055State({ x: 920, y: 800 })), 0, 'outside the area, within 3" of the point: no control');
});

test('iss055 D: partial base overlap; contested vs uncontrolled', () => {
  const st = iss055State({ x: 900, y: 800 });
  assert.equal(ctrlAfterCheck(st), 2, 'base partially on the area controls');
  assert.ok(!M.isObjectiveContested(st, 'OBJ_T'), 'one-sided control is not contested');
  st.units.U_FOE.models[0].position = { x: 910, y: 800 };
  assert.equal(ctrlAfterCheck(st), 0, 'base short of the area edge: no control');
  st.units.U_FOE.models[0].position = { x: 1500, y: 300 };
  assert.equal(ctrlAfterCheck(st), 0);
  assert.ok(!M.isObjectiveContested(st, 'OBJ_T'), 'empty objective is not contested');
  st.units.U_FOE.models[0].position = { x: 700, y: 800 };
  st.units.U_ALLY = {
    id: 'U_ALLY',
    owner: 1,
    flags: {},
    status: 2,
    meta: { keywords: ['INFANTRY'], stats: { objective_control: 2 } },
    models: [{ id: 'm0', alive: true, base_mm: 32, base_type: 'circular', position: { x: 640, y: 800 } }],
  };
  assert.equal(ctrlAfterCheck(st), 0);
  assert.ok(M.isObjectiveContested(st, 'OBJ_T'), 'equal nonzero OC is contested');
});

// ── test_t013_mission_manager_save_load_pin ──────────────────────────────

test('t013: the mission dump keeps every runtime key through save/load', () => {
  assert.equal(M.MISSION_SAVE_KEYS.length, 27);
  const st = mkState([], {}, [], {
    sticky_objectives: { obj_center: 1 },
    kills_this_round: { '1': 3, '2': 1 },
    supply_drop_resolved_round_4: true,
    vp_timeline: { r1_p1: 5, r1_p2: 0 },
    units_alive_at_round_start: { '1': { U_FOO: 1 } },
  });
  const blob = M.missionStateForSave(st);
  for (const k of M.MISSION_SAVE_KEYS) assert.ok(Object.hasOwn(blob, k), k);
  assert.equal(blob.sticky_objectives.obj_center, 1);
  assert.equal(blob.kills_this_round['1'], 3);
  assert.equal(blob.supply_drop_resolved_round_4, true);
  assert.equal(blob.vp_timeline.r1_p1, 5);
  assert.ok(Object.hasOwn(blob.units_alive_at_round_start, '1'));

  // load_state: a partial dump reads with Godot's defaults
  const partial = mkState([], {}, [], {});
  partial.mission_manager = { sticky_objectives: { obj_load_test: 2 }, kills_this_round: { '1': 7, '2': 2 }, burned_objectives_arr: ['obj_burned_test'], supply_drop_resolved_round_4: true, units_alive_at_round_start: { '2': { U_LOAD_TEST: 2 } } };
  const ms = M.missionState(partial);
  assert.equal((ms.sticky_objectives as Dict).obj_load_test, 2);
  assert.equal(ms.kills_this_round['1'], 7);
  assert.equal(ms.supply_drop_resolved_round_4, true);
  assert.ok(ms.burned_objectives_arr.includes('obj_burned_test'));
  assert.ok(Object.hasOwn(ms.units_alive_at_round_start, '2'));
  assert.deepEqual(ms.primary_vp_this_turn, { '1': 0, '2': 0 });
  assert.equal(ms.eog_primary_scored, false);

  // disk round trip through the TS serializer, on a real fixture state
  const fx = readFileSync(new URL('../../../../40k/tools/parity/fixtures/codexfree_asym_2000_predeploy.w40ksave', import.meta.url));
  const loaded = loadSave(fx, { codec: nodeGzipCodec });
  assert.ok(loaded.ok);
  const s = loaded.state as Dict;
  s.mission_manager = { ...(s.mission_manager ?? {}), sticky_objectives: { obj_disk_a: { player: 1, source_unit_id: '' }, obj_disk_b: { player: 2, source_unit_id: '' } }, supply_drop_resolved_round_4: true };
  const text = serializeGameState(s, { codec: nodeGzipCodec });
  s.mission_manager.sticky_objectives = { obj_pollution: 9 };
  const back = loadSave(text, { codec: nodeGzipCodec });
  assert.ok(back.ok);
  const bm = M.missionState(back.state as Dict);
  assert.deepEqual(Object.keys(bm.sticky_objectives).sort(), ['obj_disk_a', 'obj_disk_b']);
  assert.equal(bm.sticky_objectives.obj_disk_b.player, 2);
  assert.equal(bm.supply_drop_resolved_round_4, true);
});

// ── unit/test_sticky_objectives ───────────────────────────────────────────

function boyz(id: string, owner: number, pos: P): Dict {
  return {
    id,
    squad_id: id,
    owner,
    status: 2,
    meta: {
      name: 'Boyz',
      keywords: ['INFANTRY', 'ORKS', 'BOYZ'],
      stats: { move: 6, toughness: 4, save: 5, wounds: 1, leadership: 7, objective_control: 2 },
      abilities: [{ name: 'Waaagh!', type: 'Faction', description: 'Faction ability' }, { name: 'Objective Secured', type: 'Datasheet', description: 'Sticky objectives' }],
      weapons: [],
    },
    models: [{ id: id + '_m1', wounds: 1, current_wounds: 1, base_mm: 32, position: { x: pos[0], y: pos[1] }, alive: true, status_effects: [] }],
    flags: {},
    attachment_data: { attached_characters: [] },
  };
}

function generic(id: string, owner: number, pos: P, oc = 1): Dict {
  const u = boyz(id, owner, pos);
  u.meta = { name: 'Generic Unit', keywords: ['INFANTRY'], stats: { move: 6, toughness: 4, save: 4, wounds: 2, leadership: 7, objective_control: oc }, abilities: [], weapons: [] };
  return u;
}

function stickyState(units: Dict, control = 0, sticky: Dict = {}): Dict {
  return mkState([{ id: 'obj_1', position: new GodotVector2(200, 200), zone: 'no_mans_land' }], units, [], { objective_control_state: { obj_1: control }, sticky_objectives: sticky });
}

test('sticky: ability detection', () => {
  const st = stickyState({ boyz_1: boyz('boyz_1', 1, [100, 100]), generic_1: generic('generic_1', 1, [100, 100]) });
  assert.ok(M.hasStickyObjectivesAbility(st, ctx, 'boyz_1'));
  assert.ok(!M.hasStickyObjectivesAbility(st, ctx, 'generic_1'));
  assert.ok(!M.hasStickyObjectivesAbility(st, ctx, 'nonexistent'));
  // WP-M4b: retired for a Codex: Space Marines (11e) army (codex hook is_sm_army)
  const smCtx = createContext({ registry: new PhaseRegistry(), codex: new CodexHooks().register('is_sm_army', () => true, 'test') });
  assert.ok(!M.hasStickyObjectivesAbility(st, smCtx, 'boyz_1'));
});

test('sticky: applied / not applied', () => {
  const near = (): Dict => ({ boyz_1: boyz('boyz_1', 1, [210, 200]) });
  let st = stickyState(near(), 1);
  apply(st, M.applyStickyObjectives(st, ctx, 1));
  assert.deepEqual(M.getStickyObjectives(st).obj_1, { player: 1, source_unit_id: 'boyz_1' });
  st = stickyState(near(), 2);
  apply(st, M.applyStickyObjectives(st, ctx, 1));
  assert.ok(!Object.hasOwn(M.getStickyObjectives(st), 'obj_1'), 'objective controlled by the opponent');
  st = stickyState({ boyz_1: boyz('boyz_1', 1, [1200, 200]) }, 1);
  apply(st, M.applyStickyObjectives(st, ctx, 1));
  assert.ok(!Object.hasOwn(M.getStickyObjectives(st), 'obj_1'), 'unit out of range');
  st = stickyState(near(), 1);
  st.units.boyz_1.flags.battle_shocked = true;
  apply(st, M.applyStickyObjectives(st, ctx, 1));
  assert.ok(!Object.hasOwn(M.getStickyObjectives(st), 'obj_1'), 'battle-shocked');
  st = stickyState(near(), 1);
  apply(st, M.applyStickyObjectives(st, ctx, 2));
  assert.ok(!Object.hasOwn(M.getStickyObjectives(st), 'obj_1'), 'wrong player');
});

test('sticky: persistence and breaking', () => {
  const lock = { obj_1: { player: 1, source_unit_id: 'boyz_1' } };
  let st = stickyState({ boyz_1: boyz('boyz_1', 1, [5000, 5000]) }, 0, structuredClone(lock));
  apply(st, M.checkAllObjectives(st, ctx).changes);
  assert.equal(st.mission_manager.objective_control_state.obj_1, 1, 'persists with no OC present');

  st = stickyState({ boyz_1: boyz('boyz_1', 1, [5000, 5000]), enemy_1: generic('enemy_1', 2, [205, 200], 2) }, 0, structuredClone(lock));
  apply(st, M.checkAllObjectives(st, ctx).changes);
  assert.equal(st.mission_manager.objective_control_state.obj_1, 2, 'opponent OC breaks it');
  assert.ok(!Object.hasOwn(st.mission_manager.sticky_objectives, 'obj_1'));

  const dead = boyz('boyz_1', 1, [5000, 5000]);
  dead.models[0].alive = false;
  st = stickyState({ boyz_1: dead }, 0, structuredClone(lock));
  apply(st, M.checkAllObjectives(st, ctx).changes);
  assert.equal(st.mission_manager.objective_control_state.obj_1, 0, 'source destroyed');
  assert.ok(!Object.hasOwn(st.mission_manager.sticky_objectives, 'obj_1'));

  st = stickyState({ boyz_1: boyz('boyz_1', 1, [205, 200]) }, 0, structuredClone(lock));
  apply(st, M.checkAllObjectives(st, ctx).changes);
  assert.equal(st.mission_manager.objective_control_state.obj_1, 1, 'own OC + sticky');
});

test('sticky: cleared when the objectives are set up again (initialize_mission)', () => {
  const st = stickyState({}, 0, { obj_1: { player: 1, source_unit_id: 'boyz_1' } });
  st.meta.deployment_type = 'hammer_anvil';
  const zones = new DeploymentZones(JSON.parse(readFileSync(GENERATED_DIR + 'zones-deployment.json', 'utf8')));
  const zctx = createContext({ registry: new PhaseRegistry(), data: { deploymentZones: zones } });
  apply(st, M.setupObjectivesChanges(st, zctx).changes);
  assert.equal(Object.keys(st.mission_manager.sticky_objectives).length, 0);
  assert.ok(st.board.objectives.length > 0);
});

// ── VP caps match the data ────────────────────────────────────────────────

test('vp: caps equal PrimaryMissionData11e', () => {
  const cards = JSON.parse(readFileSync(GENERATED_DIR + 'missions-cards.json', 'utf8'));
  assert.equal(M.MAX_PRIMARY_VP_11E, cards.primary.MAX_PRIMARY_VP_11E);
  assert.equal(M.MAX_PRIMARY_VP_PER_TURN_11E, cards.primary.MAX_PRIMARY_VP_PER_TURN_11E);
});
