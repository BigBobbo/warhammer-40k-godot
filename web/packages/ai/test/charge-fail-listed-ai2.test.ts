// GODOT DEFECT AI2-CHARGE-FAIL-LISTED (.llm/defect-fix-plan.md), on Y1's human-game gap (cf_g01, fixed profile,
// seq 661, .llm/evidence/y1-human-game/fixed-phone-gap-cf_g01-button-seq661.json.gz on Y1 0ca5df798): after its
// charge roll U_STOMPA_A has no legal charge move, so the AI (AIDecisionMaker._compute_charge_move: "cannot complete
// the charge move — charge fails") sends SKIP_CHARGE. Godot's ChargePhase validates SKIP_CHARGE there (only
// "already acted" is checked) but its get_available_actions lists only APPLY_CHARGE_MOVE for a rolled unit, so a
// list-driven client sees an action that is not offered. The AI matches Godot; the list is the defect. Fixed: the
// list also offers SKIP_CHARGE ("charge fails") for a rolled unit.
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
const D = JSON.parse(gunzipSync(readFileSync(new URL('fixtures/ai-sweep/y1-cf_g01-skip-charge-seq661.json.gz', import.meta.url))).toString()) as Obj;
const UNIT = 'U_STOMPA_A';
const ID: GodotDefectId = 'AI2-CHARGE-FAIL-LISTED';

function setup(fixed: boolean): { ctx: EngineContext; state: State } {
  const state = structuredClone(D.before.state) as State;
  const ctx = engineContextFor({ initialState: state });
  const keep = ((state as Obj).meta.rules_profile?.fixed ?? []).filter((x: string) => x !== ID) as GodotDefectId[];
  withGodotDefectsFixed(ctx as never, ...keep, ...(fixed ? [ID] : []));
  return { ctx, state };
}
const listedFor = (ctx: EngineContext, state: State): string[] =>
  (chargeAvailableActions(ctx, state) as Obj[]).filter((a) => a.actor_unit_id === UNIT).map((a) => String(a.type));

test('the dump: U_STOMPA_A has rolled; the AI says its charge fails (SKIP_CHARGE), as Godot\'s AI does', () => {
  assert.equal(D.aiAction.type, 'SKIP_CHARGE');
  const { ctx, state } = setup(false);
  const snap = structuredClone(state) as Obj;
  const c = createAiContext({ mem: seededAiMemory(DATA, Number(D.aiSeed)), data: DATA, abilityEffects: ABILITY_EFFECTS, engine: ctx, state: snap as State, loadout: nodeLoadoutContext() });
  const a = decideCharge(c, snap, chargeAvailableActions(ctx, state) as Obj[], Number(D.aiAction.player)) as Obj;
  assert.equal(a.type, 'SKIP_CHARGE');
  assert.equal(a.actor_unit_id, UNIT);
  assert.match(String(a._ai_description), /cannot complete the charge move/);
});

test('faithful: the list offers only the move for the rolled unit, yet the validator accepts SKIP_CHARGE', () => {
  const { ctx, state } = setup(false);
  assert.deepEqual(listedFor(ctx, state), ['APPLY_CHARGE_MOVE']);
  const v = ctx.registry.get(Number((state as Obj).meta.phase))!.validate(ctx, state as never, D.aiAction as never) as Obj;
  assert.equal(v.valid, true);
});

test('fixed: the list also offers SKIP_CHARGE (the charge fails) for the rolled unit, and it is accepted', () => {
  const { ctx, state } = setup(true);
  assert.deepEqual(listedFor(ctx, state), ['APPLY_CHARGE_MOVE', 'SKIP_CHARGE']);
  const r = ctx.registry.get(Number((state as Obj).meta.phase))!.validate(ctx, state as never, D.aiAction as never) as Obj;
  assert.equal(r.valid, true);
  // other units' lists are unchanged
  const { ctx: f, state: s } = setup(false);
  const others = (cx: EngineContext, st: State) => (chargeAvailableActions(cx, st) as Obj[]).filter((a) => a.actor_unit_id !== UNIT).map((a) => `${a.type}:${a.actor_unit_id ?? ''}`);
  assert.deepEqual(others(ctx, state), others(f, s));
});
