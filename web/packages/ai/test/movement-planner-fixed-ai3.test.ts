// GODOT DEFECT AI3-MOVE-TERRAIN / AI3-FALLBACK-GATES / AI3-EDGE-MARGIN / AI3-DOGLEG-WAYPOINT (.llm/defect-fix-plan.md, wave 4):
// movement-planner refusals from the AI-vs-AI refusal sweep (orks-vs-custodes, fixed profile; AI2's
// .llm/evidence/ai2-sweep/ dumps and AI3's re-run). Each fixture is {aiAction, error, before:{state}}, the state
// the refused action was sent on; the move exists (BEGIN_* accepted). The test re-plans that move with the
// planner the driver used (the Advance re-plan for the rolled cap, or the fall-back planner), then stages and
// confirms the destinations through the engine:
//   faithful (Godot): the engine refuses the plan, as in the sweep;
//   fixed (the one switch off): the plan is one the engine accepts.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { cloneValue, dispatch, type Action, type State } from '@w40k/engine/core';
import { engineContextFor, type ReplaySource } from '@w40k/engine/replay';
import { FIXED_DEFECT_IDS, GODOT_FAITHFUL, godotDefectsWithout, type GodotDefectId } from '@w40k/engine/engine';
import { createAiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { recomputeDestinationsForCap } from '../src/driver/movement.ts';
import { computeFallBackDestinations } from '../src/phases/engaged.ts';
import { getObjectives } from '../src/util.ts';
import { Phase } from '@w40k/engine/state';
import { setAiSeed } from '../src/rng.ts';
import { decide } from '../src/decide.ts';
import { movementAvailableActions } from './support/movement-oracle.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- dumped state JSON

const DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'refusal-sweep');
const DATA = loadAiData();

interface Outcome { mode: string; dests: Obj; errors: string[]; confirmed: boolean; logs: string[]; waypoints: number }

/** Re-plan the dumped unit's move and send it to the engine (stage each model, then confirm). */
function replan(name: string, fixedId: GodotDefectId | GodotDefectId[] | null): Outcome {
  const d = JSON.parse(gunzipSync(readFileSync(join(DIR, `${name}.json.gz`))).toString('utf8')) as Obj;
  const state = cloneValue(d.before.state) as Obj;
  const uid = String(d.aiAction.actor_unit_id);
  const player = Number(d.aiAction.player);
  const am = state.phase_state.movement.active_moves[uid] as Obj;
  am.staged_moves = []; // a dump taken at the confirm still holds the refused staging (the driver resets it)
  const engine = engineContextFor({ initialState: state, rng: { testModeSeed: 1, counter: 0 } } as unknown as ReplaySource, {
    settings: { godotDefects: fixedId === null ? GODOT_FAITHFUL : godotDefectsWithout(...(Array.isArray(fixedId) ? fixedId : [fixedId])) },
  } as never);
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  mem.caches.currentPlayer = player; // decide() sets the deciding seat before the move is planned
  const logs: string[] = [];
  const c = createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine, state: state as State, log: (l: string) => void logs.push(l) });
  const snap = cloneValue(state) as Obj;
  let dests: Obj;
  if (am.mode === 'FALL_BACK') {
    const enemies: Obj = {};
    for (const [k, u] of Object.entries(snap.units as Obj)) if (Number((u as Obj).owner) !== player) enemies[k] = u;
    dests = computeFallBackDestinations(c, snap.units[uid], uid, snap, enemies, getObjectives(snap), player);
  } else {
    const decision = [...(state.phase_log as Obj[])].reverse().find((a) => String(a.type).startsWith('BEGIN_') && a.actor_unit_id === uid) as Obj;
    dests = recomputeDestinationsForCap(c, player, uid, snap.units[uid], decision, Number(am.move_cap_inches), snap);
  }
  const errors: string[] = [];
  // TWO-LEG: the driver stages a model's waypoint first (AIPlayer._try_stage_and_confirm), then its destination.
  const waypoints = new Map<string, unknown>();
  for (const e of (mem.persist.moveWaypointLog.get(uid) ?? []) as Obj[]) waypoints.set(String(e.model_id), [e.wp.x, e.wp.y]);
  for (const [mid, p] of Object.entries(dests)) {
    if (waypoints.has(mid)) {
      const w = dispatch(engine, state as State, { type: 'STAGE_MODEL_MOVE', actor_unit_id: uid, player, payload: { model_id: mid, dest: waypoints.get(mid), rotation: 0 } } as Action);
      if (!w.success) errors.push(`waypoint: ${String(w.error ?? (w.errors ?? []).join(' | '))}`);
    }
    const r = dispatch(engine, state as State, { type: 'STAGE_MODEL_MOVE', actor_unit_id: uid, player, payload: { model_id: mid, dest: p, rotation: 0 } } as Action);
    if (!r.success) errors.push(String(r.error ?? (r.errors ?? []).join(' | ')));
  }
  const conf = dispatch(engine, state as State, { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: uid, player } as Action);
  if (!conf.success) errors.push(String(conf.error ?? (conf.errors ?? []).join(' | ')));
  return { mode: String(am.mode), dests, errors, confirmed: conf.success, logs, waypoints: waypoints.size };
}

function assertAccepted(o: Outcome): void {
  assert.ok(Object.keys(o.dests).length > 0, 'the planner finds a move');
  assert.deepEqual(o.errors, []);
  assert.ok(o.confirmed);
}

describe('AI3-MOVE-TERRAIN: the Normal/Advance planner pays the engine terrain cost (Battlewagon Advance, cap 14")', () => {
  test('faithful: the re-plan for the rolled cap ignores the climb and is refused (15.0" > 14.0")', () => {
    const o = replan('ai3-stage-climb-advance', null);
    assert.equal(o.mode, 'ADVANCE');
    assert.ok(o.errors.some((e) => /would exceed movement cap: 15\.0" > 14\.0"/.test(e)), JSON.stringify(o.errors));
  });
  test('fixed: the re-plan fits the cap with the climb, staged and confirmed', () => {
    assertAccepted(replan('ai3-stage-climb-advance', 'AI3-MOVE-TERRAIN'));
  });
});

describe('AI3-FALLBACK-GATES: the fall-back planner checks 13.06 dense terrain, the terrain cost and coherency', () => {
  test('faithful: a Battlewagon falls back through dense terrain and is refused (catwalk-26)', () => {
    const o = replan('ai3-stage-dense-terrain', null);
    assert.equal(o.mode, 'FALL_BACK');
    assert.ok(o.errors.some((e) => /Dense terrain blocks this model's path \(rule 13\.06\): catwalk-26/.test(e)), JSON.stringify(o.errors));
  });
  test('fixed: the dense-terrain candidate is skipped and the fall back is accepted', () => {
    const o = replan('ai3-stage-dense-terrain', 'AI3-FALLBACK-GATES');
    assertAccepted(o);
    assert.ok(o.logs.some((l) => /\[AI3-FALLBACK-GATES\] U_BATTLEWAGON_A .* rejected: m1 dense terrain catwalk-26/.test(l)));
  });
  test('faithful: a Sentinel Guard fall back breaks coherency and the confirm is refused', () => {
    const o = replan('ai3-confirm-coherency', null);
    assert.ok(o.errors.some((e) => /Unit coherency broken/.test(e)), JSON.stringify(o.errors));
    assert.equal(o.confirmed, false);
  });
  test('fixed: the incoherent candidate is skipped and the fall back is confirmed', () => {
    const o = replan('ai3-confirm-coherency', 'AI3-FALLBACK-GATES');
    assertAccepted(o);
    assert.ok(o.logs.some((l) => /\[AI3-FALLBACK-GATES\] U_SENTINEL_GUARD_SODALITY_A .* rejected: coherency/.test(l)));
  });
  test('faithful: a Meganobz fall back stages m1 onto m3 before m3 moves, refused', () => {
    const o = replan('ai3-stage-fallback-order', null);
    assert.ok(o.errors.includes('Cannot end move on top of another model'), JSON.stringify(o.errors));
  });
  test('fixed: a candidate that lands on a mate not yet staged is skipped and the fall back is confirmed', () => {
    const o = replan('ai3-stage-fallback-order', 'AI3-FALLBACK-GATES');
    assertAccepted(o);
    assert.ok(o.logs.some((l) => /\[AI3-FALLBACK-GATES\] U_MEGANOBZ_A .* rejected: m1 lands on m3 before it moves/.test(l)), o.logs.filter((l) => l.includes('AI3-FALLBACK')).join('\n'));
  });
});

describe('AI3-EDGE-MARGIN: model centres stay a base radius from the board edge (Allarus, 40 mm bases)', () => {
  test('faithful: m1 is clamped to x = 30 px, inside its 31.5 px radius, and refused', () => {
    const o = replan('ai3-stage-board-edge', null);
    assert.deepEqual((o.dests.m1 as number[])[0], 30);
    assert.ok(o.errors.includes('Model cannot be placed beyond the board edge'), JSON.stringify(o.errors));
  });
  test('fixed: m1 is clamped to the base radius + 0.5 px and the move is accepted', () => {
    const o = replan('ai3-stage-board-edge', 'AI3-EDGE-MARGIN');
    assert.ok((o.dests.m1 as number[])[0] >= (40 / 2) * (40 / 25.4));
    assertAccepted(o);
  });
});

describe('AI3-DOGLEG-WAYPOINT: the TWO-LEG waypoint is checked for other models (Telemon around catwalk-25)', () => {
  test('faithful: the waypoint lands on another model, then the straight line crosses the dense feature', () => {
    const o = replan('ai3-stage-dogleg-waypoint', null);
    assert.equal(o.waypoints, 1);
    assert.ok(o.errors.includes('waypoint: Cannot end move on top of another model'), JSON.stringify(o.errors));
    assert.ok(o.errors.some((e) => /^Dense terrain blocks this model's path \(rule 13\.06\): catwalk-25/.test(e)), JSON.stringify(o.errors));
  });
  test('AI3-MOVE-TERRAIN alone does not help: the occupied waypoint is still planned and refused', () => {
    const o = replan('ai3-stage-dogleg-waypoint', 'AI3-MOVE-TERRAIN');
    assert.ok(o.errors.includes('waypoint: Cannot end move on top of another model'), JSON.stringify(o.errors));
  });
  test('fixed (with AI3-MOVE-TERRAIN, as in the fixed profile): no occupied waypoint, the move is accepted', () => {
    const o = replan('ai3-stage-dogleg-waypoint', ['AI3-DOGLEG-WAYPOINT', 'AI3-MOVE-TERRAIN']);
    assertAccepted(o);
  });
});

// ironhands-vs-wolves fixed-swap sweep, seeds 1 and 9 (Thunderwolf Cavalry): found when COHERENCY-ONE-GROUP changed those games.
describe('AI3-DOGLEG-WAYPOINT: every model of the unit needs room at its waypoint', () => {
  const CASES = [
    ['dogleg-waypoint-off-board', 'waypoint: Model cannot be placed beyond the board edge'],
    ['dogleg-waypoint-on-squad-mate', 'waypoint: Cannot end move on top of another model'],
  ] as const;
  for (const [name, error] of CASES) {
    test(`${name}: refused without the fix`, () => {
      const o = replan(name, FIXED_DEFECT_IDS.filter((id) => id !== 'AI3-DOGLEG-WAYPOINT'));
      assert.ok(o.errors.includes(error), JSON.stringify(o.errors));
    });
    test(`${name}: accepted in the fixed profile`, () => {
      assertAccepted(replan(name, [...FIXED_DEFECT_IDS]));
    });
  }
});

// Y1's human-game gap (cf_g01, P2 Stompa, 180 mm base = 141.7 px radius, 1.5 px from the bottom edge's
// reach): decide() plans a TWO-LEG move whose destination is clamped 30 px from the edge only. Unlike the
// dumps above, this one is the state BEFORE the BEGIN, so the decision itself is replayed (seeded with aiSeed).
function decideStompa(fixedIds: GodotDefectId[] | null): { dest: number[]; staged: boolean; error: string } {
  const d = JSON.parse(gunzipSync(readFileSync(join(DIR, 'y1-stompa-dogleg-offboard.json.gz'))).toString('utf8')) as Obj;
  const state = cloneValue(d.before.state) as Obj;
  const uid = 'U_STOMPA_A';
  const engine = engineContextFor({ initialState: state, rng: { testModeSeed: 1, counter: 0 } } as unknown as ReplaySource, {
    settings: { godotDefects: fixedIds === null ? GODOT_FAITHFUL : godotDefectsWithout(...fixedIds) },
  } as never);
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  setAiSeed(mem, Number(d.aiSeed));
  const c = createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine, state: state as State, log: () => {} });
  const avail = movementAvailableActions(engine, state as State).filter((a) => (a as Obj).actor_unit_id === uid || (a as Obj).actor_unit_id === undefined);
  const dec = decide(c, Phase.MOVEMENT, cloneValue(state) as Obj, avail, 2) as Obj;
  assert.equal(dec.type, 'BEGIN_NORMAL_MOVE');
  assert.ok(dispatch(engine, state as State, { ...dec, player: 2 } as Action).success);
  const dest = dec._ai_model_destinations.m1 as number[];
  const r = dispatch(engine, state as State, { type: 'STAGE_MODEL_MOVE', actor_unit_id: uid, player: 2, payload: { model_id: 'm1', dest, rotation: 0 } } as Action);
  return { dest, staged: r.success, error: String(r.error ?? '') };
}

describe('AI3-EDGE-MARGIN: a big base (Stompa, 180 mm) going around terrain near the board edge', () => {
  test('faithful: the destination leaves the base over the edge and the stage is refused', () => {
    const o = decideStompa(null);
    assert.ok(o.dest[1] + 141.7 > 2400, JSON.stringify(o.dest));
    assert.equal(o.staged, false);
    assert.equal(o.error, 'Model cannot be placed beyond the board edge');
  });
  test('fixed: the destination keeps the base on the board and the stage is accepted', () => {
    const o = decideStompa(['AI3-EDGE-MARGIN']);
    assert.ok(o.dest[1] + 141.7 <= 2400, JSON.stringify(o.dest));
    assert.ok(o.staged, o.error);
  });
});
