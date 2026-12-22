// Mission-core parity: replays every record of test/fixtures/godot-objective-goldens.json.gz
// (written by 40k/tools/parity/export_objective_goldens.gd from Godot's REAL
// MissionManager / SecondaryMissionManager at edition 11) against src/missions.
// Every comparison is exact (booleans, ints, ids, per-model in-range strings).
//
// Case inputs: bundle snapshots are read from the committed replay bundle,
// fixtures through the TS save loader (terrain = what Godot's TerrainManager
// reloaded, recorded in the golden), layout/gen boards inline (layout terrain
// from the TS data layer: TerrainLayouts.load).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createContext } from '../src/engine/context.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import { applyChanges } from '../src/core/diff.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { GENERATED_DIR } from '../src/data/build.ts';
import { TerrainLayouts } from '../src/data/terrain/index.ts';
import type { TerrainLayoutFiles } from '../src/data/terrain/index.ts';
import { DeploymentZones } from '../src/data/zones/index.ts';
import type { DeploymentZoneFiles } from '../src/data/zones/index.ts';
import { vec } from '../src/compat/f32.ts';
import * as M from '../src/missions/index.ts';
import type { Dict } from '../src/missions/index.ts';
import type { TerrainPiece } from '../src/geometry/terrain.ts';

const gz = (url: URL): any => JSON.parse(gunzipSync(readFileSync(url)).toString('utf8'));
const G = gz(new URL('./fixtures/godot-objective-goldens.json.gz', import.meta.url));
const BUNDLE = gz(new URL('./fixtures/replay-bundle-asym-1001.json.gz', import.meta.url));
const generated = (name: string): any => JSON.parse(readFileSync(GENERATED_DIR + name, 'utf8'));
const LAYOUTS = new TerrainLayouts(generated('terrain-layouts.json') as TerrainLayoutFiles);
const ZONES = new DeploymentZones(generated('zones-deployment.json') as DeploymentZoneFiles);
const ctx = createContext({ registry: new PhaseRegistry(), data: { terrainLayouts: LAYOUTS, deploymentZones: ZONES } });

test('golden: exported from Godot at edition 11 with every section present', () => {
  assert.equal(G.format, 'w40k-objective-goldens');
  assert.equal(G.edition, 11);
  const kinds = new Set(G.cases.map((c: Dict) => String(c.id).split('.')[0]));
  for (const k of ['bundle', 'fixture', 'layout', 'gen']) assert.ok(kinds.has(k), k);
  assert.ok(G.cases.filter((c: Dict) => c.id.startsWith('bundle.')).length >= 36);
  assert.equal(G.cases.filter((c: Dict) => c.id.startsWith('fixture.')).length, 4);
  assert.equal(G.cases.filter((c: Dict) => c.id.startsWith('layout.')).length, LAYOUTS.layoutIds11e.length);
});

function caseInput(c: Dict): { state: Dict; features: TerrainPiece[] } {
  let state: Dict;
  let feats: unknown;
  if (c.source.bundle !== undefined) {
    const k = c.source.bundle;
    state = structuredClone(k === 'initial' ? BUNDLE.initial_snapshot : k === 'final' ? BUNDLE.final_snapshot : BUNDLE.snapshots[k]);
    feats = state.board.terrain_features;
  } else if (c.source.fixture !== undefined) {
    const r = loadSave(readFileSync(new URL(`../../../../40k/tools/parity/fixtures/${c.source.fixture}.w40ksave`, import.meta.url)), { codec: nodeGzipCodec });
    assert.ok(r.ok, c.id);
    state = r.state as Dict;
    feats = c.terrain_features;
  } else {
    state = structuredClone(c.input);
    feats = c.terrain_features ?? LAYOUTS.load(state.board.terrain_layout).terrain_features;
  }
  state.board.terrain_features = feats;
  // The exporter runs Godot with the units in sorted key order (its writer sorts keys).
  const sorted: Dict = {};
  for (const k of Object.keys(state.units ?? {}).sort()) sorted[k] = state.units[k];
  state.units = sorted;
  if (state.mission_manager) delete state.mission_manager.objective_contested_state;
  return { state, features: M.terrainPiecesFromPx(feats) };
}

function modelString(unit: Dict, pred: (m: Dict) => boolean): string {
  let s = '';
  for (const m of unit.models ?? []) {
    if (!M.isAlive(m) || M.get(m, 'position', null) === null) s += '-';
    else s += pred(m) ? '1' : '0';
  }
  return s;
}

function checkRecord(state0: Dict, F: TerrainPiece[], phaseEnd: boolean): Dict {
  const st = structuredClone(state0);
  const r = M.checkAllObjectives(st, ctx, { phaseEnd, features: F });
  const ap = applyChanges(st, r.changes);
  assert.deepEqual(ap.issues, []);
  const ms = M.missionState(st);
  assert.deepEqual(ms.objective_control_state, r.control);
  const ve: Dict = {};
  for (const uid of Object.keys(st.units ?? {})) {
    const fl = st.units[uid].flags;
    if (M.isDict(fl) && Object.hasOwn(fl, M.FLAG_STICKY_OBJECTIVE)) ve[uid] = fl[M.FLAG_STICKY_OBJECTIVE];
  }
  const per: Dict = {};
  for (const o of M.stateObjectives(st)) {
    const id = String(o.id);
    per[id] = { contested: M.isObjectiveContested(st, id), secured: M.isObjectiveSecured(st, id) };
  }
  return {
    control: ms.objective_control_state,
    contested: ms.objective_contested_state,
    sticky: ms.sticky_objectives,
    ve_flags: ve,
    changed: r.events.map((e: any) => [e.objectiveId, e.controller, e.oldController]),
    per_objective: per,
  };
}

function zonesRecord(state: Dict): Dict {
  const units = state.units ?? {};
  const polys: Dict = {};
  for (const p of [1, 2]) polys[p] = M.deploymentZonePolygonPx(state, p).map((v) => [v.x, v.y]);
  const center = vec(880, 1200);
  const lists: Dict = { wholly_own: [], wholly_enemy: [], excluded: [], excluded_mv_bs: [], has_excl_kw: [], rect_q1: [], far_6: [], within_6: [] };
  for (const uid of Object.keys(units)) {
    const u = units[uid];
    const own = M.gdIntOf(M.get(u, 'owner', 0));
    const enemy = own === 1 ? 2 : 1;
    if (M.isUnitWhollyInZone(u, M.deploymentZonePolygonPx(state, own))) lists.wholly_own.push(uid);
    if (M.isUnitWhollyInZone(u, M.deploymentZonePolygonPx(state, enemy))) lists.wholly_enemy.push(uid);
    if (M.isUnitExcluded(u, [])) lists.excluded.push(uid);
    if (M.isUnitExcluded(u, ['MONSTER', 'VEHICLE', 'Battle-shocked'])) lists.excluded_mv_bs.push(uid);
    if (M.unitHasExcludedKeyword(u, ['CHARACTER', 'Battle-shocked'])) lists.has_excl_kw.push(uid);
    if (M.isUnitWhollyInRect(u, vec(0, 0), vec(880, 1200))) lists.rect_q1.push(uid);
    if (M.isUnitFarFromPoint(u, center, 240.0)) lists.far_6.push(uid);
    if (M.hasModelWithinRange(u, center, 240.0)) lists.within_6.push(uid);
  }
  const per: Dict = {};
  for (const p of [1, 2]) {
    per[p] = {
      nml: M.countUnitsWhollyInNml(state, p),
      nml_bs: M.countUnitsWhollyInNml(state, p, ['Battle-shocked']),
      infantry13: M.hasEnemyInfantry13Plus(state, p),
      wounds3: M.hasEnemyModelWithWounds(state, p, 3),
      wounds10: M.hasEnemyModelWithWounds(state, p, 10),
      models5: M.hasEnemyUnitWithModels(state, p, 5),
      models10: M.hasEnemyUnitWithModels(state, p, 10),
      monster_vehicle: M.hasEnemyMonsterOrVehicle(state, p),
      on_battlefield: M.countPlayerUnitsOnBattlefield(state, p),
      opponent_units: M.opponentUnitsOnBattlefield(state, p),
    };
  }
  return { zone_poly: polys, lists, per_player: per, nml_objectives: M.noMansLandObjectives(state).map((o) => String(o.id)) };
}

for (const c of G.cases as Dict[]) {
  test(`case ${c.id}`, () => {
    const { state, features: F } = caseInput(c);
    const units = state.units ?? {};

    // objectives: hosts, level of control, per-unit OC, per-model range
    const objs: Dict = {};
    for (const obj of M.stateObjectives(state)) {
      const hosts = M.objectiveHostAreas11e(obj, F);
      const loc = M.getLevelOfControl(obj, state, ctx, F, units);
      const uoc: Dict = {};
      const inr: Dict = {};
      const w3: Dict = {};
      const objPx = M.objectivePosPx(obj);
      for (const uid of Object.keys(units)) {
        const v = M.unitOcInRange(uid, units[uid], obj, hosts, units, ctx, state);
        if (v !== 0) uoc[uid] = v;
        const s1 = modelString(units[uid], (m) => M.modelInRangeOfHosts(m, objPx, hosts));
        const s2 = modelString(units[uid], (m) => M.modelWithinInchesOfObjective(m, obj, 3.0, F));
        if (s1.includes('1')) inr[uid] = s1;
        if (s2.includes('1')) w3[uid] = s2;
      }
      objs[String(obj.id)] = { hosts: hosts.map((h) => h.piece.id), loc: { '1': loc[1], '2': loc[2] }, unit_oc: uoc, in_range: inr, within3: w3 };
    }
    assert.deepEqual(objs, c.objectives, 'objectives');

    const us: Dict = {};
    for (const uid of Object.keys(units)) {
      const u = units[uid];
      us[uid] = {
        model_oc: (u.models ?? []).map((m: Dict) => (M.isAlive(m) ? M.modelOc(u, m, ctx, state) : null)),
        peak: M.unitPeakModelOc(u, ctx, state),
        shocked: M.groupBattleShocked(uid, units),
      };
    }
    assert.deepEqual(us, c.units, 'units');

    const nearest: Dict = {};
    for (const uid of Object.keys(units)) {
      const n = M.findNearestControlledObjective(state, uid, F);
      if (n !== '') nearest[uid] = n;
    }
    assert.deepEqual(nearest, c.nearest, 'nearest');
    assert.deepEqual(zonesRecord(state), c.zones, 'zones');
    assert.deepEqual({ '1': M.killsThisTurn11e(state, 1), '2': M.killsThisTurn11e(state, 2) }, c.kills_turn, 'kills_turn');

    assert.deepEqual(checkRecord(state, F, true), c.check_end, 'check_all_objectives(true)');
    assert.deepEqual(checkRecord(state, F, false), c.check_mid, 'check_all_objectives(false)');

    const sa: Dict = {};
    for (const p of [1, 2]) {
      const st = structuredClone(state);
      assert.deepEqual(applyChanges(st, M.applyStickyObjectives(st, ctx, p, F)).issues, []);
      sa[p] = M.getStickyObjectives(st);
    }
    assert.deepEqual(sa, c.sticky_apply, 'apply_sticky_objectives');
  });
}

const plainObjectives = (objs: Dict[]): Dict[] => JSON.parse(JSON.stringify(objs));

for (const s of G.setups as Dict[]) {
  test(`setup ${s.id}`, () => {
    const state = { meta: { deployment_type: s.deployment_type }, board: { size: { width: 44, height: 60 } } };
    const lo = s.layout === '' ? [] : LAYOUTS.load(s.layout).layout_objectives;
    assert.deepEqual(plainObjectives(M.buildObjectives(state, s.deployment_type, lo, ZONES)), s.objectives);
    if (s.layout !== '') {
      const withLayout = { ...state, board: { ...state.board, terrain_layout: s.layout } };
      const { changes } = M.setupObjectivesChanges(withLayout, ctx);
      assert.deepEqual(plainObjectives((changes[0] as Dict).value), s.objectives, 'layout objectives via ctx.data.terrainLayouts');
    }
  });
}

test('ops: kill tracking', () => {
  const k = G.ops.kills;
  const st: Dict = structuredClone(k.start);
  k.ops.forEach((op: unknown[], i: number) => {
    let ch: unknown[] = [];
    switch (op[0]) {
      case 'snapshot':
        ch = M.snapshotAliveUnits(st);
        break;
      case 'record':
        ch = M.recordUnitDestroyed(st, op[1] as number);
        break;
      case 'record_detailed':
        ch = M.recordUnitDestroyedDetailed(st, op[1] as number, op[2] as number);
        break;
      case 'kill':
        for (const m of st.units[op[1] as string].models) m.alive = false;
        break;
      case 'count':
        ch = M.countDestroyedUnitsThisRound(st);
        break;
      case 'round':
        st.meta.battle_round = op[1];
        break;
      case 'reset':
        ch = M.resetRoundKills();
        break;
    }
    assert.deepEqual(applyChanges(st, ch).issues, []);
    const ms = M.missionState(st);
    const step = k.steps[i];
    assert.deepEqual(
      { kills_this_round: ms.kills_this_round, kills_per_round: ms.kills_per_round, units_alive_at_round_start: ms.units_alive_at_round_start, turn: { '1': M.killsThisTurn11e(st, 1), '2': M.killsThisTurn11e(st, 2) } },
      step,
      `step ${i} ${JSON.stringify(op)}`,
    );
  });
});

test('ops: 11e primary VP award and caps', () => {
  const v = G.ops.vp;
  const st: Dict = structuredClone(v.start);
  v.ops.forEach((op: unknown[], i: number) => {
    let signals: unknown[] = [];
    if (op[0] === 'award') {
      const r = M.awardPrimaryVp11e(st, op[1] as number, op[2] as number, 'test', op[3] as string);
      assert.deepEqual(applyChanges(st, r.changes).issues, []);
      signals = r.events.map((e: any) => [e.player, e.points, e.reason]);
    } else {
      st.mission_manager.primary_vp_this_turn = { '1': 0, '2': 0 };
    }
    const step = v.steps[i];
    assert.deepEqual({ players: st.players, primary_vp_this_turn: M.missionState(st).primary_vp_this_turn, signals }, step, `step ${i} ${JSON.stringify(op)}`);
  });
});

test('ops: secure / lock / clear sticky', () => {
  const o = G.ops.sticky;
  const st: Dict = structuredClone(o.start);
  o.ops.forEach((op: unknown[], i: number) => {
    let ret: unknown = null;
    let ch: unknown[] = [];
    if (op[0] === 'secure') ch = M.secureObjective(st, op[1] as string, op[2] as number, op[3] as string);
    else if (op[0] === 'lock') {
      const r = M.lockObjectiveViaStratagem(st, op[1] as string, op[2] as number, op[3] as string);
      ret = r.locked;
      ch = r.changes;
    } else ch = M.clearStickyObjectivesForPlayer(st, op[1] as number);
    assert.deepEqual(applyChanges(st, ch).issues, []);
    const ms = M.missionState(st);
    const secured: Dict = {};
    for (const ob of M.stateObjectives(st)) secured[ob.id] = M.isObjectiveSecured(st, ob.id);
    assert.deepEqual({ ret, sticky: ms.sticky_objectives, control: ms.objective_control_state, secured }, o.steps[i], `step ${i} ${JSON.stringify(op)}`);
  });
});
