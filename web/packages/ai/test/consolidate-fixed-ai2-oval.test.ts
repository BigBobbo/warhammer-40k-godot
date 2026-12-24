// GODOT DEFECT AI2-OVAL-CONSOLIDATE (.llm/defect-fix-plan.md): AIDecisionMaker's consolidate solver rejects a
// candidate only when the models' average-radius circles touch (_pile_in_position_collides ->
// _position_collides_with_deployed with _model_movement_radius_px = (length + width) / 4) and never checks walls. An
// oval base is longer than that circle: the Deffkoptas (42x75 mm, a 46 px circle, a 59 px half long axis) end 98 px
// apart along their 118 px long axis and in a wall, and FightPhase refuses the CONSOLIDATE (overlap + walls).
// The dump is Y1's human game (cf_g01, seq 846, Y1 80d179b57 .llm/evidence/y1-human-game/): the room's state when
// P2 owes the consolidation of U_DEFFKOPTAS_B, entered as is (no prologue).
//   faithful: the AI sends exactly the recorded refused move;
//   fixed (AI2-OVAL-CONSOLIDATE off): every candidate also passes the engine's exact test (oriented bases, every
//   model, walls), and the move is accepted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { EngineContext, State } from '@w40k/engine/core';
import { withGodotDefectsFixed } from '@w40k/engine/engine';
import { engineContextFor, nodeLoadoutContext } from '@w40k/engine/replay';
import { createAiContext } from '../src/context.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { computeConsolidateAction } from '../src/move/consolidate.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts
const DUMP = JSON.parse(gunzipSync(readFileSync(new URL('fixtures/human-game/cf_g01-consolidate-seq846.json.gz', import.meta.url))).toString()) as Obj;
const DATA = loadAiData();
const UNIT = 'U_DEFFKOPTAS_B';
/** The CONSOLIDATE the AI sent in the human game (the engine refused it). */
const RECORDED: Obj = { 3: { x: 323.6, y: 2145.2 }, 4: { x: 335.9, y: 2046.9 }, 5: { x: 471.1, y: 2108.1 } };

function run(fixed: boolean): { action: Obj; verdict: { valid: boolean; errors: string[] } } {
  const state = structuredClone(DUMP.before.state) as State;
  const ctx: EngineContext = engineContextFor({ initialState: state });
  if (fixed) withGodotDefectsFixed(ctx as never, 'AI2-OVAL-CONSOLIDATE');
  const snap = structuredClone(state) as Obj;
  const c = createAiContext({ mem: seededAiMemory(DATA, Number(DUMP.aiSeed)), data: DATA, abilityEffects: ABILITY_EFFECTS, engine: ctx, state: snap as State, loadout: nodeLoadoutContext() });
  const action = computeConsolidateAction(c, snap, UNIT, 2) as Obj;
  const h = ctx.registry.get(Number((state as Obj).meta.phase))!;
  const v = h.validate(ctx, state as never, { ...action, player: 2 } as never) as Obj;
  return { action, verdict: { valid: v.valid === true, errors: (v.errors ?? []) as string[] } };
}

test('faithful: the AI repeats the human game\'s refused consolidate (ovals overlap, walls)', () => {
  const { action, verdict } = run(false);
  assert.deepEqual(Object.keys(action.movements).sort(), ['3', '4', '5']);
  for (const k of ['3', '4', '5']) {
    assert.ok(Math.abs(action.movements[k].x - RECORDED[k].x) < 0.06 && Math.abs(action.movements[k].y - RECORDED[k].y) < 0.06, `${k}: ${JSON.stringify(action.movements[k])}`);
  }
  assert.equal(verdict.valid, false);
  assert.ok(verdict.errors.some((e) => e === `Model 3 would overlap with ${UNIT}/4`), verdict.errors.join(' | '));
  assert.ok(verdict.errors.some((e) => e === 'Model 3 would overlap with walls'), verdict.errors.join(' | '));
});

test('fixed: the engine accepts the consolidate, and the unit still closes in', () => {
  const { action, verdict } = run(true);
  assert.equal(verdict.valid, true, verdict.errors.join(' | '));
  assert.ok(Object.keys(action.movements).length >= 1, JSON.stringify(action));
  assert.match(String(action._ai_description), /Deffkoptas Beta consolidates toward enemy/);
});
