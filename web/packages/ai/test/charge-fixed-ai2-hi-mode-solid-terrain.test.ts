// GODOT DEFECT AI2-HI-MODE and AI2-CHARGE-SOLID-TERRAIN (.llm/defect-fix-plan.md), on states from the AI-vs-AI refusal
// sweep (whatif/scripts/ai-refusal-sweep.ts, orks-vs-custodes, fixed profile, seeds 28 and 14 (swapped seats), 2026-12-24):
//   - the Heroic Intervention mode is judged from the bodyguard unit's own models and falls back to leap_to_defend
//     when nothing is in reach; ChargePhase picks the target from the whole attached group, so USE_HEROIC_INTERVENTION
//     is refused. Fixed: a mode the engine's target test (closestHiTarget11e) can serve, else decline.
//   - the charge planner never asks whether a base may cross terrain (13.06), so a Vehicle's path through a ruin is
//     refused. Fixed: the phase validator's traversal test (canMoveThrough11e) on each candidate's path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { EngineContext, State } from '@w40k/engine/core';
import { withGodotDefectsFixed, type GodotDefectId } from '@w40k/engine/engine';
import { engineContextFor, nodeLoadoutContext } from '@w40k/engine/replay';
import { chargeAvailableActions, closestHiTarget11e } from '@w40k/engine/phases/charge';
import { createAiContext } from '../src/context.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { decideCharge } from '../src/phases/charge.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts
const DATA = loadAiData();
const dump = (f: string): Obj => JSON.parse(gunzipSync(readFileSync(new URL(`fixtures/ai-sweep/${f}`, import.meta.url))).toString()) as Obj;

function decide(d: Obj, id: GodotDefectId, fixed: boolean): { ctx: EngineContext; state: State; a: Obj } {
  const state = structuredClone(d.before.state) as State;
  const ctx = engineContextFor({ initialState: state });
  const keep = ((state as Obj).meta.rules_profile?.fixed ?? []).filter((x: string) => x !== id) as GodotDefectId[];
  withGodotDefectsFixed(ctx as never, ...keep, ...(fixed ? [id] : []));
  const snap = structuredClone(state) as Obj;
  const c = createAiContext({ mem: seededAiMemory(DATA, Number(d.aiSeed)), data: DATA, abilityEffects: ABILITY_EFFECTS, engine: ctx, state: snap as State, loadout: nodeLoadoutContext() });
  const a = decideCharge(c, snap, chargeAvailableActions(ctx, state) as Obj[], Number(d.aiAction.player)) as Obj;
  return { ctx, state, a };
}
const validate = (ctx: EngineContext, state: State, a: Obj): { valid: boolean; errors: string[] } => {
  const v = ctx.registry.get(Number((state as Obj).meta.phase))!.validate(ctx, state as never, a as never) as Obj;
  return { valid: v.valid === true, errors: (v.errors ?? []) as string[] };
};
const hiTarget = (state: State, a: Obj): string =>
  closestHiTarget11e(state, String(a.unit_id), Number(a.player), a.mode === 'into_the_fray' ? 6.0 : 12.0, a.mode !== 'into_the_fray');

const HI = dump('ovc-s28-use-hi-no-target.json.gz');

test('Heroic Intervention mode, faithful: leap_to_defend with no charger in reach (the refused USE)', () => {
  const { state, a } = decide(HI, 'AI2-HI-MODE', false);
  assert.equal(a.type, 'USE_HEROIC_INTERVENTION');
  assert.equal(a.mode, 'leap_to_defend');
  assert.equal(hiTarget(state, a), '', 'the engine finds no target: "No eligible charged enemy within 12""');
});

test('Heroic Intervention mode, fixed: a mode the engine can serve (or a decline)', () => {
  const { state, a } = decide(HI, 'AI2-HI-MODE', true);
  if (a.type === 'USE_HEROIC_INTERVENTION') assert.notEqual(hiTarget(state, a), '', `mode ${a.mode} has a target`);
  else assert.equal(a.type, 'DECLINE_HEROIC_INTERVENTION');
  // on this state the attached Shield-Captain is within 6" of the Battlewagon: into_the_fray
  assert.equal(a.mode, 'into_the_fray');
});

const SOLID = dump('ovc-swap-s14-charge-solid-terrain.json.gz');

test('charge path, faithful: the dumped move through solid terrain, refused', () => {
  const { ctx, state, a } = decide(SOLID, 'AI2-CHARGE-SOLID-TERRAIN', false);
  assert.equal(a.type, 'APPLY_CHARGE_MOVE');
  assert.deepEqual(a.payload.per_model_paths, SOLID.aiAction.payload.per_model_paths);
  const v = validate(ctx, state, { ...a, player: SOLID.aiAction.player });
  assert.equal(v.valid, false);
  assert.ok(v.errors.some((e) => /solid terrain/.test(e)), v.errors.join(' | '));
});

test('charge path, fixed: no path through solid terrain; the move is accepted or the charge fails', () => {
  const { ctx, state, a } = decide(SOLID, 'AI2-CHARGE-SOLID-TERRAIN', true);
  assert.ok(a.type === 'APPLY_CHARGE_MOVE' || a.type === 'SKIP_CHARGE', a.type);
  const v = validate(ctx, state, { ...a, player: SOLID.aiAction.player });
  assert.equal(v.valid, true, v.errors.join(' | '));
});
