// Fixed-mode checks of the two Suggest (K) defects (.llm/godot-defects-copied.md, .llm/defect-fix-plan.md):
//   - AI4-SUGGEST-ALTS: _shooting_alternatives is not in _snapshot_planning_state and _emit_shooting_records consumes
//     it, so a SHOOTING preview eats the stash: asked twice, the second answer's records differ, and the AI's next
//     decision lacks the alternative-target records the preview had. Fixed: the preview restores the stash.
//     Faithful stays Godot's (suggest.test.ts compares records outside SHOOTING only).
//   - AI4-SUGGEST-DISEMBARK: after a disembark the K card answers an "in-progress move" plan for the disembarked unit;
//     its Accept sends RESET_UNIT_MOVE first, which removes the move the disembark opened (nothing staged), so every
//     STAGE_MODEL_MOVE is refused ("No active move for unit"). Fixed: with nothing staged Accept does not reset; the
//     plan is staged onto the open move and confirmed (a unit that disembarks can still make its Normal move).
//     Faithful stays Godot's (suggestion-goldens.test.ts disembark_then_move).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cloneValue, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { FIXED_DEFECT_IDS, godotDefectsWithout, type GodotDefectId } from '@w40k/engine/engine';
import { Phase } from '@w40k/engine/state';
import { ScenarioRun } from '@w40k/engine/testing/scenarios';
import type { Scenario } from '@w40k/engine/testing/scenarios';
import { gunzipSync } from 'node:zlib';
import { AiDriver } from '../src/driver/loop.ts';
import { AiWindowDecider } from '../src/reactive/window-decider.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { configLayers } from '../src/data.ts';
import { acceptDriverFor, acceptSuggestion, requestDriverSuggestion } from '../src/suggest.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state dicts

const data = loadAiData();
const loadout = nodeLoadoutContext();
const bundle = readBundle('cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz');
const source = fromBundle(bundle, 'cf_g01');

// ---------------------------------------------------------------- AI4-SUGGEST-ALTS

/** The cf_g01 game played by the AI; every SHOOTING step: two previews, then the AI's own decision. */
function shootingPreviews(fixed: boolean): { pairs: number; secondDiffers: number; nextDiffers: number } {
  const state = cloneValue(source.initialState) as State;
  const engine = engineContextFor(source, fixed ? { settings: { godotDefects: godotDefectsWithout('AI4-SUGGEST-ALTS') } } : {});
  const mem = seededAiMemory(data, Number(bundle.seed.ai_seed));
  engine.windowDecider = new AiWindowDecider({ mem, data, abilityEffects: ABILITY_EFFECTS, loadout, engine });
  const decisions: Dict[] = [];
  const drv = new AiDriver({ engine, state, mem, data, abilityEffects: ABILITY_EFFECTS, loadout, isAi: () => true, onDecision: (_p, d) => decisions.push(d) });
  drv.start();
  const records = (d: Dict | undefined): string => JSON.stringify(((d?._ai_decision_records ?? []) as Dict[]).filter((r) => r.decision_type !== 'rule_based'));
  let pairs = 0;
  let secondDiffers = 0;
  let nextDiffers = 0;
  for (let i = 0; i < 2500 && !drv.gameOver() && pairs < 6; i++) {
    if (Number(state.meta?.phase) === Phase.SHOOTING && drv.deferred.length === 0 && i % 2 === 0) {
      const s1 = requestDriverSuggestion(drv);
      const s2 = requestDriverSuggestion(drv);
      const n = decisions.length;
      drv.step();
      const next = decisions[n];
      if (next === undefined || s1.meta.window || Number(s1.meta.player) !== Number(next.player)) continue;
      if (!records(s1.decision).includes('alternative') && !records(s1.decision).includes('alt')) continue;
      pairs += 1;
      if (records(s2.decision) !== records(s1.decision)) secondDiffers += 1;
      if (records(next) !== records(s1.decision)) nextDiffers += 1;
      continue;
    }
    drv.step();
  }
  return { pairs, secondDiffers, nextDiffers };
}

test('AI4-SUGGEST-ALTS faithful (Godot): a SHOOTING preview eats the alternatives stash (records differ on the next ask / decision)', () => {
  const r = shootingPreviews(false);
  assert.ok(r.pairs > 0, `SHOOTING previews compared: ${JSON.stringify(r)}`);
  assert.ok(r.secondDiffers + r.nextDiffers > 0, `the defect shows in the faithful profile: ${JSON.stringify(r)}`);
});

test('AI4-SUGGEST-ALTS fixed: the preview leaves the stash; the second ask and the AI\'s next decision have the same records', () => {
  const r = shootingPreviews(true);
  assert.ok(r.pairs > 0, `SHOOTING previews compared: ${JSON.stringify(r)}`);
  assert.deepEqual([r.secondDiffers, r.nextDiffers], [0, 0], JSON.stringify(r));
});

// ---------------------------------------------------------------- AI4-SUGGEST-DISEMBARK

const GOLDENS = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-suggestion-goldens.json.gz', import.meta.url))).toString('utf8')) as { cases: Record<string, { source: Dict; ops: unknown[][] }> };
const COPY_KEYS = ['fixture', 'edition', 'rng_seed', 'transition_to_phase', 'disable_ai'];

/** The golden case disembark_then_move: K -> Accept (the AI disembarks Nobz), then K -> Accept again. */
function disembarkThenMove(fixed: GodotDefectId[], frame = true): Array<{ decision: Dict; accept: Dict; nobz: string }> {
  const c = GOLDENS.cases.disembark_then_move;
  const sc: Dict = { id: 'suggest_fixed_disembark_then_move', steps: [] };
  for (const k of COPY_KEYS) if (k in c.source) sc[k] = c.source[k];
  const run = new ScenarioRun(sc as Scenario);
  if (fixed.length > 0) (run.ctx as { settings: Dict }).settings = { ...run.ctx.settings, godotDefects: godotDefectsWithout(...fixed) };
  const state = run.state as State;
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  const drv = new AiDriver({ engine: run.ctx, state, mem, data, abilityEffects: ABILITY_EFFECTS, loadout, isAi: () => false });
  const out: Array<{ decision: Dict; accept: Dict; nobz: string }> = [];
  for (const op of c.ops) {
    assert.equal(op[0], 'accept');
    const s = requestDriverSuggestion(drv, '', { boardSeed: () => 1 });
    const accept = acceptSuggestion(acceptDriverFor(drv, { isAi: () => false }), s.decision, s.meta) as Dict;
    drv.drainDeferred();
    // the harness flushes the call_deferred work after each action (ScenarioRunner awaits a frame); a room does not, so
    // the disembark's move set-up is still queued (_deferred_disembark_init) when the next action comes
    if (frame) run.endOfFrame();
    out.push({ decision: s.decision, accept, nobz: JSON.stringify(((state as Dict).units.U_NOBZ_A.models as Dict[]).map((m) => m.position)) });
  }
  return out;
}

test('AI4-SUGGEST-DISEMBARK faithful (Godot): after the disembark the card answers an in-progress plan whose Accept is refused', () => {
  const [first, second] = disembarkThenMove([]);
  assert.equal(first.decision.type, 'CONFIRM_DISEMBARK');
  assert.equal(first.accept.success, true, JSON.stringify(first.accept));
  assert.match(String(second.accept.description ?? second.decision._ai_description ?? ''), /in progress/, JSON.stringify(second.accept).slice(0, 300));
  assert.notEqual(second.accept.success, true, `Godot's Accept fails: ${JSON.stringify(second.accept).slice(0, 300)}`);
});

test('AI4-SUGGEST-DISEMBARK fixed: the in-progress plan of the disembarked unit is staged onto its open move and Accept is carried out', () => {
  const [first, second] = disembarkThenMove(['AI4-SUGGEST-DISEMBARK']);
  assert.equal(first.decision.type, 'CONFIRM_DISEMBARK');
  assert.equal(first.accept.success, true, JSON.stringify(first.accept));
  assert.equal(second.decision.type, 'BEGIN_NORMAL_MOVE');
  assert.equal(second.decision.actor_unit_id, 'U_NOBZ_A');
  assert.equal(second.accept.success, true, `Accept carried out: ${JSON.stringify(second.accept).slice(0, 300)}`);
  assert.notEqual(second.nobz, first.nobz, 'the Nobz moved to the AI\'s planned positions');
});

test('AI4-SUGGEST-DISEMBARK, as the room runs it (no end-of-frame flush: the move set-up still queued): faithful refused, fixed carried out', () => {
  const [, faithful] = disembarkThenMove([], false);
  assert.notEqual(faithful.accept.success, true, `faithful: ${JSON.stringify(faithful.accept).slice(0, 200)}`);
  const [first, fixed] = disembarkThenMove(['AI4-SUGGEST-DISEMBARK'], false);
  assert.equal(fixed.decision.actor_unit_id, 'U_NOBZ_A');
  assert.equal(fixed.accept.success, true, `fixed: ${JSON.stringify(fixed.accept).slice(0, 300)}`);
  assert.notEqual(fixed.nobz, first.nobz, 'the Nobz moved');
});

test('new games play them fixed: FIXED_DEFECT_IDS has AI4-SUGGEST-ALTS and AI4-SUGGEST-DISEMBARK', () => {
  assert.ok(FIXED_DEFECT_IDS.includes('AI4-SUGGEST-ALTS'));
  assert.ok(FIXED_DEFECT_IDS.includes('AI4-SUGGEST-DISEMBARK'));
});
