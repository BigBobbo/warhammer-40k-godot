// GODOT DEFECT AI2-HI-VEHICLE (the AI side): AIDecisionMaker.evaluate_heroic_intervention scores the units of
// StratagemManager's eligible list, which lets a CHARACTER VEHICLE in that ChargePhase refuses. cf_g01 desktop faithful
// seq 665: the AI sends USE_HEROIC_INTERVENTION with Wazdakka Gutsmek and the engine refuses it ("VEHICLE units cannot
// use Heroic Intervention unless they have the WALKER keyword"). Fixed: the list follows the validator, so the AI's
// answer is one the engine accepts. State: engine/test/fixtures/ai2-hi-vehicle-seq665.json.gz.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { State } from '@w40k/engine/core';
import { engineContextFor, nodeLoadoutContext } from '@w40k/engine/replay';
import { createAiContext } from '../src/context.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { evaluateHeroicIntervention } from '../src/reactive/charge-fight.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type O = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts
const DATA = loadAiData();
const d = JSON.parse(gunzipSync(readFileSync(new URL('../../engine/test/fixtures/ai2-hi-vehicle-seq665.json.gz', import.meta.url))).toString()) as O;

function answer(fixed: boolean): { action: O; valid: boolean; errors: string[] } {
  const state = structuredClone(d.before.state) as O;
  state.meta.rules_profile = { fixed: fixed ? ['AI2-HI-VEHICLE'] : [] };
  const ctx = engineContextFor({ initialState: state as State });
  const snap = structuredClone(state);
  const c = createAiContext({ mem: seededAiMemory(DATA, Number(d.aiSeed)), data: DATA, abilityEffects: ABILITY_EFFECTS, engine: ctx, state: snap as State, loadout: nodeLoadoutContext() });
  const action = evaluateHeroicIntervention(c, 2, '', snap) as O;
  const v = ctx.registry.get(Number(state.meta.phase))!.validate(ctx, state as never, { ...action, player: 2 } as never) as O;
  return { action, valid: v.valid === true, errors: (v.errors ?? []) as string[] };
}

test('AI2-HI-VEHICLE faithful: the AI repeats the human game\'s refused Heroic Intervention with Wazdakka Gutsmek', () => {
  const r = answer(false);
  assert.equal(r.action.type, 'USE_HEROIC_INTERVENTION');
  assert.equal(r.action.unit_id, d.aiAction.unit_id);
  assert.equal(r.valid, false);
  assert.deepEqual(r.errors, ['VEHICLE units cannot use Heroic Intervention unless they have the WALKER keyword']);
});

test('AI2-HI-VEHICLE fixed: the AI\'s answer is one the engine accepts', () => {
  const r = answer(true);
  assert.notEqual(r.action.unit_id, 'U_WAZDAKKA_GUTSMEK_A');
  assert.equal(r.valid, true, `${JSON.stringify(r.action).slice(0, 200)}: ${r.errors.join(' | ')}`);
});
