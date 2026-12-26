// GODOT DEFECT AI3-2 / AI3-3 (.llm/defect-fix-plan.md §6), on the Search and Destroy Orks vs Custodes recording (cf_g08)
// with the Ork reserves still to arrive (the AI5 reserve test's rig; AI5-RESERVE-PLACE faithful, so Godot's planner runs).
//   AI3-2: the logged / recorded `centroid` of a reserve set-up is candidate 0 even when an alternate formation was used
//     (the Deffkoptas: candidate 0 at (1470, 2270) fails, the unit is placed round (235, 198)). Fixed: the placed
//     formation's centroid.
//   AI3-3 (20.04: no set-up within the opponent's deployment zone before the third battle round): strategic-reserve
//     candidates test one polygon made of EVERY opponent zone's vertices concatenated. With two zones (corner squares
//     here) that polygon is not either zone. Fixed: each zone is tested on its own.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { isPointInPolygonPx } from '@w40k/engine/geometry';
import { cloneValue, type EngineContext, type State } from '@w40k/engine/core';
import { FIXED_DEFECT_IDS, godotDefectsWithout, type GodotDefectId } from '@w40k/engine/engine';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { Phase, UnitStatus } from '@w40k/engine/state';
import { createAiContext, type AiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { decideReservesArrival, generateStrategicReservesCandidates } from '../src/phases/reserves.ts';
import { enginePorts } from '../src/ports/engine.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';
import { engineDataTables } from './support/engine-data.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- recorded bundle JSON

const FILE = 'cf_g08_ovc_purge_the_foe_vs_purge_the_foe_1_4008.json.gz';
const BUNDLE = readBundle(FILE);
const DATA = loadAiData();
const RESERVES = ['U_WARBIKERS_C', 'U_WARBIKERS_D', 'U_DEFFKOPTAS_A', 'U_DEFFKOPTAS_B'];

function rig(fixes: GodotDefectId[], round = 3): { c: AiContext; state: Obj; logs: string[] } {
  const state = cloneValue(BUNDLE.final_snapshot) as Obj;
  Object.assign(state.meta, { phase: Phase.MOVEMENT, active_player: 1, battle_round: round });
  for (const id of RESERVES) {
    const u = state.units[id];
    Object.assign(u, { status: UnitStatus.IN_RESERVES, reserve_type: id.includes('DEFFKOPTAS') ? 'deep_strike' : 'strategic_reserves' });
    for (const m of u.models) Object.assign(m, { alive: true, position: null, current_wounds: m.wounds });
  }
  const eng: EngineContext = engineContextFor(fromBundle(BUNDLE, FILE), { data: engineDataTables() as never, settings: { godotDefects: godotDefectsWithout(...fixes) } });
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  const logs: string[] = [];
  const c = createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine: eng, state: state as State, ports: enginePorts(eng, state as State, nodeLoadoutContext()), log: (l: string) => void logs.push(l) });
  return { c, state, logs };
}

describe('AI3-2: the recorded reserve set-up centroid', () => {
  const deploy = (fixes: GodotDefectId[]) => {
    const r = rig(fixes);
    const a = decideReservesArrival(r.c, r.state, [{ type: 'PLACE_REINFORCEMENT', unit_id: 'U_DEFFKOPTAS_A' }], 1) as Obj;
    assert.equal(a.type, 'PLACE_REINFORCEMENT');
    assert.ok(r.logs.some((l) => /formation at candidate 0 .* trying alternates/.test(l)), 'candidate 0 fails, an alternate is used');
    const ps = (a.model_positions as Obj[]).filter((p) => p !== null);
    const mean = { x: ps.reduce((t, p) => t + p.x, 0) / ps.length, y: ps.reduce((t, p) => t + p.y, 0) / ps.length };
    const m = /\[RESERVES\] Deploying .* at \((-?\d+), (-?\d+)\)/.exec(r.logs.find((l) => l.includes('[RESERVES] Deploying')) ?? '');
    assert.ok(m !== null);
    return { logged: { x: Number(m[1]), y: Number(m[2]) }, mean };
  };
  test('faithful: the log names candidate 0, far from where the unit is placed', () => {
    const { logged, mean } = deploy([]);
    assert.deepEqual(logged, { x: 1470, y: 2270 });
    assert.ok(Math.hypot(logged.x - mean.x, logged.y - mean.y) > 400);
  });
  test('fixed: the log names the centroid of the formation actually placed', () => {
    const { logged, mean } = deploy(['AI3-2']);
    assert.ok(Math.abs(logged.x - mean.x) <= 1 && Math.abs(logged.y - mean.y) <= 1, `${JSON.stringify(logged)} vs ${JSON.stringify(mean)}`);
  });
});

describe('AI3-3: strategic-reserve candidates and an opponent with two deployment zones', () => {
  // The opponent (P2) holds the two top corners: 10" squares, x 0-10 and x 34-44, y 0-10 (inches).
  const ZONES = [
    { player: 2, poly: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }] },
    { player: 2, poly: [{ x: 34, y: 0 }, { x: 44, y: 0 }, { x: 44, y: 10 }, { x: 34, y: 10 }] },
  ];
  const squares = ZONES.map((z) => z.poly.map((v) => ({ x: v.x * 40, y: v.y * 40 })));
  const inAZone = (p: { x: number; y: number }) => squares.some((sq) => isPointInPolygonPx(p, sq));
  const candidates = (fixes: GodotDefectId[]) => {
    const r = rig(fixes, 2);
    r.state.board.deployment_zones = ZONES;
    return generateStrategicReservesCandidates(r.c, r.state, 1, [], {}, [], 0, 2);
  };
  test('faithful: the concatenated polygon misjudges the zones (a candidate inside a zone, or a free spot dropped)', () => {
    const faithful = candidates([]);
    const fixed = candidates(['AI3-3']);
    const key = (p: { x: number; y: number }) => `${p.x},${p.y}`;
    const f = new Set(faithful.map(key));
    const x = new Set(fixed.map(key));
    const wrongIn = faithful.filter(inAZone).length;
    const wrongOut = fixed.filter((p) => !f.has(key(p))).length;
    assert.ok(wrongIn + wrongOut > 0, 'Godot\'s merged polygon differs from the two zones');
    assert.notDeepEqual([...f].sort(), [...x].sort());
  });
  test('fixed: no candidate inside either zone, and every free edge spot outside them is kept', () => {
    const fixed = candidates(['AI3-3']);
    assert.equal(fixed.filter(inAZone).length, 0);
    const outside = candidates(['AI3-3']).length;
    // The same edge walk with no opponent zone at all (battle round 3) keeps exactly the fixed set plus the in-zone spots.
    const noZone = (() => { const r = rig(['AI3-3'], 3); r.state.board.deployment_zones = ZONES; return generateStrategicReservesCandidates(r.c, r.state, 1, [], {}, [], 0, 3); })();
    assert.equal(outside, noZone.filter((p) => !inAZone(p)).length);
  });
});

test('new games play AI3-2 and AI3-3 fixed', () => {
  assert.ok(FIXED_DEFECT_IDS.includes('AI3-2'));
  assert.ok(FIXED_DEFECT_IDS.includes('AI3-3'));
});
