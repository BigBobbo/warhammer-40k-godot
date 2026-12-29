// AI3-FALLBACK-GATES (fixed), the MONSTER / VEHICLE path rule (wave 13, Y3; whatif ai-refusal-sweep ironhands-vs-
// wolves fixed seed 13, fixture refusal-sweep/y3-fallback-through-vehicle.json.gz): the fixed fall-back gates checked
// dense terrain, the cap, landing on a mate and coherency, but not the errata the phase applies in every mode
// (MovementPhase._path_crosses_monster_vehicle_bases: no move across a MONSTER / VEHICLE base unless the unit can FLY
// or move through models), so Wulfen with Storm Shields fell back across a vehicle and the stage was refused
// ("Cannot move through Monster or Vehicle models"). Now the gate rejects such a candidate (next fraction / direction).
// The fall back is re-planned on the dumped state (computeFallBackDestinations), then staged and confirmed as the
// driver does (movement-planner-fixed-ai3.test.ts pattern).
import { test } from 'node:test';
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
import { computeFallBackDestinations } from '../src/phases/engaged.ts';
import { getObjectives } from '../src/util.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- dumped state JSON

const DATA = loadAiData();
const fixture = (name: string): string => join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'refusal-sweep', name);
const FIX = fixture('y3-fallback-through-vehicle.json.gz');

function replan(defects: ReadonlySet<GodotDefectId>, file = FIX): { dests: Obj; errors: string[]; confirmed: boolean } {
  const d = JSON.parse(gunzipSync(readFileSync(file)).toString('utf8')) as Obj;
  const state = cloneValue(d.before.state) as Obj;
  const uid = String(d.aiAction.actor_unit_id);
  const player = Number(d.aiAction.player);
  const am = state.phase_state.movement.active_moves[uid] as Obj;
  assert.equal(am.mode, 'FALL_BACK');
  am.staged_moves = [];
  const engine = engineContextFor({ initialState: state, rng: { testModeSeed: 1, counter: 0 } } as unknown as ReplaySource, { settings: { godotDefects: defects } } as never);
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  mem.caches.currentPlayer = player;
  const c = createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine, state: state as State, log: () => {} });
  const snap = cloneValue(state) as Obj;
  const enemies: Obj = {};
  for (const [k, u] of Object.entries(snap.units as Obj)) if (Number((u as Obj).owner) !== player) enemies[k] = u;
  const dests = computeFallBackDestinations(c, snap.units[uid], uid, snap, enemies, getObjectives(snap), player);
  const errors: string[] = [];
  for (const [mid, p] of Object.entries(dests)) {
    const r = dispatch(engine, state as State, { type: 'STAGE_MODEL_MOVE', actor_unit_id: uid, player, payload: { model_id: mid, dest: p, rotation: 0 } } as Action);
    if (!r.success) errors.push(String(r.error ?? (r.errors ?? []).join(' | ')));
  }
  const conf = dispatch(engine, state as State, { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: uid, player } as Action);
  if (!conf.success) errors.push(String(conf.error ?? (conf.errors ?? []).join(' | ')));
  return { dests, errors, confirmed: conf.success };
}

test('faithful (no fall-back gates, Godot): the fall back is planned across a MONSTER / VEHICLE base and refused', () => {
  const o = replan(GODOT_FAITHFUL);
  assert.ok(o.errors.some((e) => /Cannot move through Monster or Vehicle models/.test(e)), JSON.stringify(o.errors));
});

test('fixed (every fix on): the planned fall back crosses no MONSTER / VEHICLE base; staged and confirmed', () => {
  const o = replan(godotDefectsWithout(...FIXED_DEFECT_IDS));
  assert.ok(Object.keys(o.dests).length > 0, 'the planner finds a fall back');
  assert.deepEqual(o.errors, []);
  assert.ok(o.confirmed);
});

// ironhands-vs-wolves fixed seed 6, round 5: the candidate search takes an oval base for a circle of its mean radius, so
// a Captain on Bike (90 x 52 mm) fell back with its long axis over a Thunderwolf ("Cannot end move on top of another model").
test('fixed: an oval base falls back clear of the other units; staged and confirmed', () => {
  const o = replan(godotDefectsWithout(...FIXED_DEFECT_IDS), fixture('fallback-oval-overlap.json.gz'));
  assert.ok(Object.keys(o.dests).length > 0, 'the planner finds a fall back');
  assert.deepEqual(o.errors, []);
  assert.ok(o.confirmed);
});
