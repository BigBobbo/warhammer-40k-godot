// GODOT DEFECT AI2-CHARGE-VALIDATE (.llm/defect-fix-plan.md), on the two charge refusals left in the fixed-profile
// AI-vs-AI sweep after the wave-10 train (whatif/scripts/ai-refusal-sweep.ts, orks-vs-custodes, swapped seats, seeds
// 50 and 15, epic-bell a7d4ea926): the planner's own coherency / 11.04 checks pass a charge move the Charge phase
// refuses ("Unit coherency broken"; "Model m3 could end within 1" of a charge target and must do so"). Godot sends it
// and the charge fails. Fixed: the phase validator vets the move first; models are taken back until it is accepted,
// else the AI fails the charge itself (SKIP_CHARGE).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { EngineContext, State } from '@w40k/engine/core';
import { withGodotDefectsFixed, type GodotDefectId } from '@w40k/engine/engine';
import { engineContextFor, nodeLoadoutContext } from '@w40k/engine/replay';
import { chargeAvailableActions } from '@w40k/engine/phases/charge';
import { createAiContext } from '../src/context.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { decideCharge } from '../src/phases/charge.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts
const DATA = loadAiData();
const ID: GodotDefectId = 'AI2-CHARGE-VALIDATE';
const dump = (f: string): Obj => JSON.parse(gunzipSync(readFileSync(new URL(`fixtures/ai-sweep/${f}`, import.meta.url))).toString()) as Obj;

function decide(d: Obj, fixed: boolean): { ctx: EngineContext; state: State; a: Obj } {
  const state = structuredClone(d.before.state) as State;
  const ctx = engineContextFor({ initialState: state });
  const keep = ((state as Obj).meta.rules_profile?.fixed ?? []).filter((x: string) => x !== ID) as GodotDefectId[];
  withGodotDefectsFixed(ctx as never, ...keep, ...(fixed ? [ID] : []));
  const snap = structuredClone(state) as Obj;
  const c = createAiContext({ mem: seededAiMemory(DATA, Number(d.aiSeed)), data: DATA, abilityEffects: ABILITY_EFFECTS, engine: ctx, state: snap as State, loadout: nodeLoadoutContext() });
  return { ctx, state, a: decideCharge(c, snap, chargeAvailableActions(ctx, state) as Obj[], Number(d.aiAction.player)) as Obj };
}
const validate = (ctx: EngineContext, state: State, a: Obj): { valid: boolean; errors: string[] } => {
  const v = ctx.registry.get(Number((state as Obj).meta.phase))!.validate(ctx, state as never, a as never) as Obj;
  return { valid: v.valid === true, errors: (v.errors ?? []) as string[] };
};

for (const [file, err] of [['ovc-swap-s50-charge-coherency.json.gz', /coherency/], ['ovc-swap-s15-charge-close-obligation.json.gz', /must do so/]] as const) {
  const d = dump(file);
  test(`${file}, faithful: the planned move the phase refuses`, () => {
    const { ctx, state, a } = decide(d, false);
    assert.equal(a.type, 'APPLY_CHARGE_MOVE');
    assert.deepEqual(a.payload.per_model_paths, d.aiAction.payload.per_model_paths);
    const v = validate(ctx, state, { ...a, player: d.aiAction.player });
    assert.equal(v.valid, false);
    assert.ok(v.errors.some((e) => err.test(e)), v.errors.join(' | '));
  });
  test(`${file}, fixed: an accepted move (a subset of the plan) or the charge fails`, () => {
    const { ctx, state, a } = decide(d, true);
    const v = validate(ctx, state, { ...a, player: d.aiAction.player });
    assert.equal(v.valid, true, v.errors.join(' | '));
    if (a.type === 'APPLY_CHARGE_MOVE') {
      for (const k of Object.keys(a.payload.per_model_paths)) assert.deepEqual(a.payload.per_model_paths[k], d.aiAction.payload.per_model_paths[k], k);
    } else assert.equal(a.type, 'SKIP_CHARGE');
  });
}
