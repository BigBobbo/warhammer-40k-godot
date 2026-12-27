// GODOT DEFECT AI3-MOVE-STAGE-ROT (wave 13, Y3; whatif ai-refusal-sweep ironhands-vs-wolves fixed seed 14 round 2,
// fixture refusal-sweep/y3-stage-rot-outriders.json.gz): AIPlayer._try_stage_and_confirm stages every model with
// rotation 0.0, while the planner tests a mover's destination at its stored rotation. The Outriders (52x90 mm ovals
// at rotation PI/2) are planned beside a friendly Scout Squad; with Y3-STAGE-ROT fixed the phase validates the stage
// at 0.0, the oval turned 90 degrees: m2 is refused "Cannot end move on top of another model", then the half-moved
// unit fails coherency. Fixed: the planner tests each mover at the rotation it is staged and validated at.
// The Advance is re-planned on the dumped state for its cap (recomputeDestinationsForCap) and handed to the real
// driver (tryStageAndConfirm) with an io over the engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { cloneValue, dispatch, type Action, type State } from '@w40k/engine/core';
import { engineContextFor, type ReplaySource } from '@w40k/engine/replay';
import { FIXED_DEFECT_IDS, godotDefectsWithout, type GodotDefectId } from '@w40k/engine/engine';
import { createAiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { recomputeDestinationsForCap, tryStageAndConfirm } from '../src/driver/movement.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- dumped state JSON

const DATA = loadAiData();
const FIX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'refusal-sweep', 'y3-stage-rot-outriders.json.gz');
const ID: GodotDefectId = 'AI3-MOVE-STAGE-ROT';
const UID = 'U_OUTRIDER_SQUAD_A';

function run(defects: ReadonlySet<GodotDefectId>): { result: string; errors: string[]; rotations: number[] } {
  const d = JSON.parse(gunzipSync(readFileSync(FIX)).toString('utf8')) as Obj;
  const state = cloneValue(d.before.state) as Obj;
  assert.equal(d.aiAction.actor_unit_id, UID);
  const player = Number(d.aiAction.player);
  const am = state.phase_state.movement.active_moves[UID] as Obj;
  assert.equal(am.mode, 'ADVANCE');
  am.staged_moves = [];
  am.original_positions = {};
  am.original_rotations = {};
  am.model_distances = {};
  for (const m of state.units[UID].models as Obj[]) assert.equal(m.rotation, Math.PI / 2, 'the ovals start turned');
  const engine = engineContextFor({ initialState: state, rng: { testModeSeed: 1, counter: 0 } } as unknown as ReplaySource, { settings: { godotDefects: defects } } as never);
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  mem.caches.currentPlayer = player;
  const c = createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine, state: state as State, log: () => {} });
  const snap = cloneValue(state) as Obj;
  const decision = [...(state.phase_log as Obj[])].reverse().find((a) => String(a.type).startsWith('BEGIN_') && a.actor_unit_id === UID) as Obj;
  const dests = recomputeDestinationsForCap(c, player, UID, snap.units[UID], decision, Number(am.move_cap_inches), snap);
  assert.ok(Object.keys(dests).length === 3, 'the planner moves all three Outriders');
  const errors: string[] = [];
  const rotations: number[] = [];
  const io = {
    submit: (a: Obj): Obj => {
      if (a.type === 'STAGE_MODEL_MOVE') rotations.push(Number(a.payload.rotation));
      const r = dispatch(engine, state as State, a as Action) as Obj;
      if (!r.success) errors.push(`${a.type}: ${String(r.error ?? (r.errors ?? []).join(' | '))}`);
      return r;
    },
    snapshot: (): Obj => state,
  };
  const result = tryStageAndConfirm(c, player, UID, dests, 'advance', new Map(), 'Outrider Squad', {}, io as never);
  return { result, errors, rotations };
}

test('copied (every other fix on): planned at PI/2, staged at 0.0, an Outrider overlaps a Scout; the move fails', () => {
  const o = run(godotDefectsWithout(...FIXED_DEFECT_IDS.filter((x) => x !== ID)));
  assert.deepEqual(o.rotations, [0, 0, 0]);
  assert.notEqual(o.result, 'success');
  assert.ok(o.errors.some((e) => /Cannot end move on top of another model/.test(e)), JSON.stringify(o.errors));
});

test('fixed (every fix on): the Outriders are planned at the rotation they are staged at; staged and confirmed', () => {
  const o = run(godotDefectsWithout(...FIXED_DEFECT_IDS));
  assert.deepEqual(o.rotations, [0, 0, 0]);
  assert.deepEqual(o.errors, []);
  assert.equal(o.result, 'success');
});
