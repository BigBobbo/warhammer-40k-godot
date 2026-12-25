// GODOT DEFECT AI2-OVAL-CONSOLIDATE (.llm/defect-fix-plan.md): AIDecisionMaker's pile-in / consolidate solvers reject a
// candidate only when the models' average-radius circles touch (_pile_in_position_collides ->
// _position_collides_with_deployed with _model_movement_radius_px = (length + width) / 4) and never checks walls. An
// oval base is longer than that circle: the Deffkoptas (42x75 mm, a 46 px circle, a 59 px half long axis) end 98 px
// apart along their 118 px long axis and in a wall, and FightPhase refuses the CONSOLIDATE (overlap + walls).
// The dumps are Y1's human games (cf_g01, .llm/evidence/y1-human-game/), the room's state entered as is (no prologue):
// seq 846 (Y1 80d179b57): P2 owes the consolidation of U_DEFFKOPTAS_B; seq 814 (Y1 b14684549, another run): its pile in,
// refused with "Model 3 would overlap with walls".
//   faithful: the AI sends exactly the refused move;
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
import { computePileInAction } from '../src/move/pile-in.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts
const dump = (f: string): Obj => JSON.parse(gunzipSync(readFileSync(new URL(`fixtures/human-game/${f}`, import.meta.url))).toString()) as Obj;
const DUMP = dump('cf_g01-consolidate-seq846.json.gz');
const PILE = dump('cf_g01-pile-in-seq814.json.gz');
/** Y4's human-game --active run (cf_g01, --human 2, faithful; epic-bell c0a9e8251 + Y4 b9b60b7c8): seq 508's CONSOLIDATE. */
const ACTIVE508 = dump('cf_g01-consolidate-seq508-active.json.gz');
const DATA = loadAiData();
const UNIT = 'U_DEFFKOPTAS_B';
/** The CONSOLIDATE the AI sent in the human game (the engine refused it). */
const RECORDED: Obj = { 3: { x: 323.6, y: 2145.2 }, 4: { x: 335.9, y: 2046.9 }, 5: { x: 471.1, y: 2108.1 } };

function run(fixed: boolean, d: Obj = DUMP, kind: 'consolidate' | 'pile_in' = 'consolidate', unit = UNIT): { action: Obj; verdict: { valid: boolean; errors: string[] } } {
  const state = structuredClone(d.before.state) as State;
  const ctx: EngineContext = engineContextFor({ initialState: state });
  if (fixed) withGodotDefectsFixed(ctx as never, 'AI2-OVAL-CONSOLIDATE');
  const snap = structuredClone(state) as Obj;
  const c = createAiContext({ mem: seededAiMemory(DATA, Number(d.aiSeed)), data: DATA, abilityEffects: ABILITY_EFFECTS, engine: ctx, state: snap as State, loadout: nodeLoadoutContext() });
  const action = (kind === 'consolidate' ? computeConsolidateAction(c, snap, unit, 2) : computePileInAction(c, snap, unit, 2)) as Obj;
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

test('pile in, faithful: the AI repeats the refused PILE_IN (Model 3 in a wall)', () => {
  const { action, verdict } = run(false, PILE, 'pile_in');
  assert.deepEqual(Object.keys(action.movements).sort(), ['2', '3', '4']);
  assert.equal(verdict.valid, false);
  assert.deepEqual(verdict.errors, ['Model 3 would overlap with walls']);
});

test('pile in, fixed: the engine accepts the PILE_IN, and the unit still closes in', () => {
  const { action, verdict } = run(true, PILE, 'pile_in');
  assert.equal(verdict.valid, true, verdict.errors.join(' | '));
  assert.ok(Object.keys(action.movements).length >= 1, JSON.stringify(action));
  assert.match(String(action._ai_description), /Deffkoptas Beta piles in toward enemy/);
});

// seq 508: the Stormboyz consolidate next to Wazdakka Gutsmek's 120x92 mm oval base; Godot's average-radius circle
// lets Model 2 overlap it, the engine measures the oval.
test('active human game seq 508, faithful: the AI repeats the refused CONSOLIDATE (Model 2 on Wazdakka\'s oval base)', () => {
  const { action, verdict } = run(false, ACTIVE508, 'consolidate', 'U_STORMBOYZ_A');
  assert.deepEqual(action.movements, ACTIVE508.aiAction.movements, 'the same destinations as the human game');
  assert.equal(verdict.valid, false);
  assert.deepEqual(verdict.errors, ['Model 2 would overlap with U_WAZDAKKA_GUTSMEK_A/0']);
});

test('active human game seq 508, fixed: the engine accepts the CONSOLIDATE', () => {
  const { action, verdict } = run(true, ACTIVE508, 'consolidate', 'U_STORMBOYZ_A');
  assert.equal(verdict.valid, true, verdict.errors.join(' | '));
  assert.ok(Object.keys(action.movements).length >= 1, JSON.stringify(action));
});
