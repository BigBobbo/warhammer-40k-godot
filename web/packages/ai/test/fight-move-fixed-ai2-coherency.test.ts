// GODOT DEFECT AI2-FIGHT-MOVE-COHERENCY and AI2-HI-COHERENCY (.llm/defect-fix-plan.md), on states from the AI-vs-AI
// refusal sweep (whatif/scripts/ai-refusal-sweep.ts, orks-vs-custodes, fixed profile, 2026-12-24):
//   - AIDecisionMaker's pile-in / consolidate never re-checks the unit's coherency ("coherency is not re-checked"), so
//     FightPhase refuses moves that leave models out of 03.03 coherency. Fixed: the AI takes moves back (an offending
//     model's newest first) until the phase accepts the move.
//   - the Heroic Intervention move uses the charge move's weak 2"-mate pre-check (AI2-C1, on the HI path), so
//     ChargePhase refuses it. Fixed: the engine's 11e coherency over the attached unit, and where no legal move is
//     found the AI aborts the Heroic Intervention itself (its driver's failure path) instead of sending a refused move.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { EngineContext, State } from '@w40k/engine/core';
import { godotDefect, withGodotDefectsFixed, type GodotDefectId } from '@w40k/engine/engine';
import { engineContextFor, nodeLoadoutContext } from '@w40k/engine/replay';
import { chargeAvailableActions } from '@w40k/engine/phases/charge';
import { createAiContext } from '../src/context.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { computeConsolidateAction } from '../src/move/consolidate.ts';
import { computePileInAction } from '../src/move/pile-in.ts';
import { decideCharge } from '../src/phases/charge.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts
const DATA = loadAiData();
const dump = (f: string): Obj => JSON.parse(gunzipSync(readFileSync(new URL(`fixtures/ai-sweep/${f}`, import.meta.url))).toString()) as Obj;

function setup(d: Obj, fix: GodotDefectId | null): { ctx: EngineContext; state: State; snap: Obj; c: ReturnType<typeof createAiContext> } {
  const state = structuredClone(d.before.state) as State;
  const ctx = engineContextFor({ initialState: state });
  // the sweep's games ran with this build's earlier fixed set; keep it, and add `fix`
  const keep = [...((state as Obj).meta.rules_profile?.fixed ?? [])] as GodotDefectId[];
  withGodotDefectsFixed(ctx as never, ...keep, ...(fix ? [fix] : []));
  const snap = structuredClone(state) as Obj;
  const c = createAiContext({ mem: seededAiMemory(DATA, Number(d.aiSeed)), data: DATA, abilityEffects: ABILITY_EFFECTS, engine: ctx, state: snap as State, loadout: nodeLoadoutContext() });
  return { ctx, state, snap, c };
}
const validate = (ctx: EngineContext, state: State, a: Obj): { valid: boolean; errors: string[] } => {
  const v = ctx.registry.get(Number((state as Obj).meta.phase))!.validate(ctx, state as never, a as never) as Obj;
  return { valid: v.valid === true, errors: (v.errors ?? []) as string[] };
};

for (const [file, kind] of [['ovc-s2-consolidate-coherency.json.gz', 'consolidate'], ['ovc-s3-pile-in-coherency.json.gz', 'pile_in']] as const) {
  const d = dump(file);
  const unit = String(d.aiAction.unit_id);
  const solve = (s: ReturnType<typeof setup>): Obj => (kind === 'consolidate' ? computeConsolidateAction(s.c, s.snap, unit, Number(d.aiAction.player ?? 2)) : computePileInAction(s.c, s.snap, unit, Number(d.aiAction.player ?? 2))) as Obj;

  test(`${kind} (${unit}), faithful: the refused move, out of coherency`, () => {
    const s = setup(d, null);
    assert.equal(godotDefect(s.ctx, 'AI2-FIGHT-MOVE-COHERENCY'), true);
    const a = solve(s);
    assert.deepEqual(a.movements, d.aiAction.movements);
    const v = validate(s.ctx, s.state, { ...a, player: d.aiAction.player });
    assert.equal(v.valid, false);
    assert.ok(v.errors.some((e) => /coherency/.test(e)), v.errors.join(' | '));
  });

  test(`${kind} (${unit}), fixed: moves held until the phase accepts it`, () => {
    const s = setup(d, 'AI2-FIGHT-MOVE-COHERENCY');
    const a = solve(s);
    const v = validate(s.ctx, s.state, { ...a, player: d.aiAction.player });
    assert.equal(v.valid, true, v.errors.join(' | '));
    assert.ok(Object.keys(a.movements).length < Object.keys(d.aiAction.movements).length, 'some moves are held');
    assert.ok(Object.keys(a.movements).every((k) => Object.hasOwn(d.aiAction.movements, k)), 'only the solver\'s own moves');
  });
}

const HI = dump('ovc-s5-heroic-intervention-coherency.json.gz');
const hiDecide = (s: ReturnType<typeof setup>): Obj => decideCharge(s.c, s.snap, chargeAvailableActions(s.ctx, s.state) as Obj[], Number(HI.aiAction.player)) as Obj;

test('heroic intervention, faithful: the refused move (out of coherency)', () => {
  const s = setup(HI, null);
  const a = hiDecide(s);
  assert.equal(a.type, 'APPLY_HEROIC_INTERVENTION_MOVE');
  const v = validate(s.ctx, s.state, { ...a, player: HI.aiAction.player });
  assert.equal(v.valid, false);
  assert.ok(v.errors.some((e) => /coherency/.test(e)), v.errors.join(' | '));
});

test('heroic intervention, fixed: a move the phase accepts, else the AI aborts it itself', () => {
  const s = setup(HI, 'AI2-HI-COHERENCY');
  const a = hiDecide(s);
  if (a.type === 'APPLY_HEROIC_INTERVENTION_MOVE') assert.equal(validate(s.ctx, s.state, { ...a, player: HI.aiAction.player }).valid, true);
  else {
    assert.equal(a.type, 'ABORT_HEROIC_INTERVENTION_MOVE');
    assert.equal(validate(s.ctx, s.state, a).valid, true, 'the abort is accepted');
  }
});
