// GODOT DEFECT AI2-PILEIN-TARGETS (.llm/defect-fix-plan.md): AIDecisionMaker's pile-in aims each model at the closest
// model of ANY enemy unit unless FIX_PILEIN_TARGETS_11E (11e rules audit CH-09, AIDecisionMaker.gd:1997-2010) is on,
// and Godot ships it at 0.0. FightPhase measures "closer" against the 12.03 PILE-IN TARGETS only, so a model drawn
// toward a non-target unit fails the whole move. The dump is Y1's human game (cf_g01 phone run, seq 597, Y1 194a92514
// .llm/evidence/y1-human-game/): P2's U_STORMBOYZ_B is engaged with U_CUSTODIAN_GUARD_D, and its m5 aims at
// U_CUSTODIAN_GUARD_B -> "Model 4: each moved model must end closer to the closest pile-in target (12.03)".
//   faithful: the AI sends exactly the recorded refused move; fixed: it aims at the targets, and the move is accepted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { EngineContext, State } from '@w40k/engine/core';
import { godotDefect, withGodotDefectsFixed } from '@w40k/engine/engine';
import { engineContextFor, nodeLoadoutContext } from '@w40k/engine/replay';
import { createAiContext } from '../src/context.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { computePileInAction } from '../src/move/pile-in.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts
const DUMP = JSON.parse(gunzipSync(readFileSync(new URL('fixtures/human-game/cf_g01-pile-in-targets-seq597.json.gz', import.meta.url))).toString()) as Obj;
const DATA = loadAiData();

function run(fixed: boolean): { action: Obj; verdict: { valid: boolean; errors: string[] }; logs: string[] } {
  const state = structuredClone(DUMP.before.state) as State;
  const ctx: EngineContext = engineContextFor({ initialState: state });
  // the game's own profile has the oval fix but not this one
  assert.equal(godotDefect(ctx, 'AI2-PILEIN-TARGETS'), true);
  if (fixed) withGodotDefectsFixed(ctx as never, 'AI2-PILEIN-TARGETS');
  const snap = structuredClone(state) as Obj;
  const logs: string[] = [];
  const c = createAiContext({ mem: seededAiMemory(DATA, Number(DUMP.aiSeed)), data: DATA, abilityEffects: ABILITY_EFFECTS, engine: ctx, state: snap as State, loadout: nodeLoadoutContext(), log: (l) => logs.push(l) });
  const action = computePileInAction(c, snap, 'U_STORMBOYZ_B', 2) as Obj;
  const v = ctx.registry.get(Number((state as Obj).meta.phase))!.validate(ctx, state as never, { ...action, player: 2 } as never) as Obj;
  return { action, verdict: { valid: v.valid === true, errors: (v.errors ?? []) as string[] }, logs };
}

test('faithful: the AI repeats the refused PILE_IN (m5 aims at a unit that is not a pile-in target)', () => {
  const { action, verdict } = run(false);
  assert.deepEqual(action.movements, DUMP.aiAction.movements);
  assert.equal(verdict.valid, false);
  assert.deepEqual(verdict.errors, ['Model 4: each moved model must end closer to the closest pile-in target (12.03)']);
});

test('fixed: the AI aims at the 12.03 targets (U_CUSTODIAN_GUARD_D) and the engine accepts the move', () => {
  const { action, verdict, logs } = run(true);
  assert.equal(verdict.valid, true, verdict.errors.join(' | '));
  assert.ok(logs.includes('AIDecisionMaker: [FIX_PILEIN_TARGETS_11E] Stormboyz Beta pile-in aim old=U_CUSTODIAN_GUARD_B,U_CUSTODIAN_GUARD_D new=U_CUSTODIAN_GUARD_D'), logs.filter((l) => /FIX_PILEIN/.test(l)).join('\n'));
  assert.equal(Object.keys(action.movements).length, 4);
});
