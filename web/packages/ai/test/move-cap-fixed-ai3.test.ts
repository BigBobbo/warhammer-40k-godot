// GODOT DEFECT AI3-MOVE-CAP (.llm/defect-fix-plan.md), on a state from the AI-vs-AI refusal sweep
// (whatif/scripts/ai-refusal-sweep.ts, orks-vs-custodes, fixed profile, seed 8, the checkpoint-22 merged tree, 2026-12-24):
// the Telemon Heavy Dreadnought's normal move toward obj_nml_2 crosses two difficult-ground pieces. With
// FIX_MOVE_TERRAIN_11E off (Godot's shipped value) the per-model clamp prices that path with the charge penalty (28",
// so a 1" target), then the collision resolver places the model by raw distance <= the cap: 9.0", which MovementPhase
// costs at 9.0" + 4.0" > 10" and refuses ("would exceed movement cap").
// Fixed: the placement step (collision.ts tryMoveWithCollisionCheck / tryFormationMove) rejects a placement whose
// engine cost (engineMoveCapFailure -> legCostInches, the validator's own distance + penalty) is over the planner's
// cap, and the planner's fraction ladder retries shorter. End to end: whatif/test/ai-refusal-sweep.test.ts (seed 8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { State } from '@w40k/engine/core';
import { FIXED_DEFECT_IDS } from '@w40k/engine/engine';
import { engineContextFor, nodeLoadoutContext } from '@w40k/engine/replay';
import { legCostInches } from '@w40k/engine/preview/movement';
import { createAiContext } from '../src/context.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { engineMoveCapFailure, estimateChargeTerrainPenalty } from '../src/move/compute.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts
const DATA = loadAiData();
const D = JSON.parse(gunzipSync(readFileSync(new URL('fixtures/ai-sweep/ovc-s8-move-cap-difficult-ground.json.gz', import.meta.url))).toString()) as Obj;
const UNIT = 'U_TELEMON_HEAVY_DREADNOUGHT_A';
const CAP_PX = 10 * 40 * 0.95; // the planner's safe_move_px for a 10" Move

function rig() {
  const state = structuredClone(D.before.state) as State;
  const ctx = engineContextFor({ initialState: state });
  const snap = structuredClone(state) as Obj;
  const c = createAiContext({ mem: seededAiMemory(DATA, Number(D.aiSeed)), data: DATA, abilityEffects: ABILITY_EFFECTS, engine: ctx, state: snap as State, loadout: nodeLoadoutContext() });
  const m = snap.units[UNIT].models[0] as Obj;
  const from = { x: Number(m.position.x), y: Number(m.position.y) };
  const to = D.aiAction.payload.dest as number[];
  return { ctx, state, c, snap, from, to };
}

test('AI3-MOVE-CAP is a fixed defect (new games play it fixed)', () => {
  assert.ok(FIXED_DEFECT_IDS.includes('AI3-MOVE-CAP'));
});

test('the dumped move: 9.0" raw (under the 9.5" planner cap), the engine costs 13.0" and refuses it', () => {
  const { ctx, state, c, snap, from, to } = rig();
  const kw = snap.units[UNIT].meta.keywords as string[];
  assert.equal(estimateChargeTerrainPenalty(c, from, { x: to[0], y: to[1] }, false, kw), 28);
  assert.ok(Math.hypot(to[0] - from.x, to[1] - from.y) <= CAP_PX, 'raw distance within the planner cap');
  assert.ok(Math.abs(legCostInches(ctx, state, UNIT, from, { x: to[0], y: to[1] }) - 13.0) < 0.05);
  const a = { ...D.aiAction };
  const v = ctx.registry.get(Number((state as Obj).meta.phase))!.validate(ctx, state as never, a as never) as Obj;
  assert.equal(v.valid, false);
  assert.ok((v.errors as string[]).some((e) => /would exceed movement cap: 13\.0" > 10\.0"/.test(e)), JSON.stringify(v.errors));
});

test('engineMoveCapFailure agrees with the engine validator along the dumped move (difficult ground, then a climb into the piece)', () => {
  const { ctx, state, c, snap, from, to } = rig();
  const unit = snap.units[UNIT] as Obj;
  assert.match(engineMoveCapFailure(c, { m1: to }, { m1: from }, unit, CAP_PX), /^m1 13\.0" \(engine cost\) > 9\.5"$/);
  const accepted: number[] = [];
  for (const f of [0.25, 0.4, 0.5, 0.75, 1.0]) {
    const p = [from.x + (to[0] - from.x) * f, from.y + (to[1] - from.y) * f];
    const gate = engineMoveCapFailure(c, { m1: p }, { m1: from }, unit, CAP_PX);
    const a = { ...D.aiAction, payload: { ...D.aiAction.payload, dest: p } };
    const v = ctx.registry.get(Number((state as Obj).meta.phase))!.validate(ctx, state as never, a as never) as Obj;
    assert.equal(gate === '', v.valid === true, `fraction ${f}: gate "${gate}", engine ${JSON.stringify(v.errors)}`);
    if (gate === '') accepted.push(f);
  }
  assert.deepEqual(accepted, [0.25, 0.4]);
});
