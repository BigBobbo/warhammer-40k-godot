// Decision records, the additive term ledger and the thinking log
// (AIDecisionMaker.gd:2346-2500, 2832-2843). The record schema is an output
// contract (AIGameRecord, ai-visualizer, exams, the K card, determinism_check.py
// read it), so keys and their order match Godot's dictionaries.

import { gdFormat, str } from '@w40k/engine/compat';
import type { AiMemory, DecisionRecord, Dict } from './memory.ts';
import { gdFloat, get, stableSort } from './gd.ts';

/** _add_thinking_step(text) */
export function addThinkingStep(m: AiMemory, text: string): void {
  m.caches.thinkingSteps.push(text);
}

/** take_thinking_steps(): return and clear. */
export function takeThinkingSteps(m: AiMemory): string[] {
  const steps = m.caches.thinkingSteps.slice();
  m.caches.thinkingSteps.length = 0;
  return steps;
}

/** take_thinking_context(): return and clear the captured board-link context. */
export function takeThinkingContext(m: AiMemory): Dict {
  const ctx = m.persist.thinkingContext;
  m.persist.thinkingContext = {};
  return ctx;
}

/** _t_add(terms, key, delta): book a named additive term; returns delta. */
export function tAdd(terms: Dict, key: string, delta: number): number {
  if (delta !== 0.0) terms[key] = gdFloat(get(terms, key, 0.0)) + delta;
  return delta;
}

/** _t_mul(terms, key, score, factor): book the difference a multiplier made; returns score * factor. */
export function tMul(terms: Dict, key: string, score: number, factor: number): number {
  const after = score * factor;
  if (after !== score) terms[key] = gdFloat(get(terms, key, 0.0)) + (after - score);
  return after;
}

const byScoreDesc = (a: Dict, b: Dict) => gdFloat(get(a, 'score', 0.0)) > gdFloat(get(b, 'score', 0.0));

/**
 * _add_decision_record: `parameters_used` is drained from the resolver's reads;
 * call-site `parametersUsed` names that were not resolved go to context.derived_values.
 */
export function addDecisionRecord(m: AiMemory, decisionType: string, unitId: string, unitName: string,
  candidates: Dict[], chosenIndex: number, parametersUsed: Dict = {}, context: Dict = {}): void {
  const resolved = new Map(m.caches.paramReads);
  m.caches.paramReads.clear();
  const derived: Dict = {};
  for (const k of Object.keys(parametersUsed)) if (!resolved.has(k)) derived[k] = parametersUsed[k];
  if (Object.keys(derived).length > 0) context = { ...context, derived_values: derived };
  const record: DecisionRecord = {
    decision_type: decisionType,
    unit_id: unitId,
    unit_name: unitName,
    candidates,
    chosen_index: chosenIndex,
    parameters_used: Object.fromEntries(resolved),
    context,
  };
  m.caches.decisionRecords.push(record);
  narrateDecisionRecord(m, decisionType, unitName, candidates, chosenIndex);
  captureThinkingContext(m, decisionType, unitId, unitName, candidates, chosenIndex, context);
}

/** _record_choice: rank by score, keep the top K plus the chosen row, emit nothing if the pick is absent. */
export function recordChoice(m: AiMemory, decisionType: string, unitId: string, unitName: string,
  scored: Dict[], chosenKey: string, context: Dict = {}, k = 6): void {
  if (scored.length === 0) return;
  const ranked = stableSort(scored.slice(), byScoreDesc);
  const top: Dict[] = [];
  let chosen = -1;
  for (let i = 0; i < ranked.length; i++) {
    const isChosen = str(get(ranked[i], 'key', '')) === chosenKey;
    if (top.length >= k && !isChosen) continue;
    if (top.length >= k && chosen >= 0) break;
    top.push(ranked[i]);
    if (isChosen) chosen = top.length - 1;
  }
  if (chosen < 0) return;
  const ctx: Dict = { ...context, options_considered: scored.length };
  addDecisionRecord(m, decisionType, unitId, unitName, top, chosen, {}, ctx);
}

/** _narrate_decision_record: chosen option + best three rejected, into the thinking log. */
export function narrateDecisionRecord(m: AiMemory, decisionType: string, unitName: string, candidates: Dict[], chosenIndex: number): void {
  if (candidates.length === 0 || chosenIndex < 0 || chosenIndex >= candidates.length) return;
  const chosen = candidates[chosenIndex];
  addThinkingStep(m, gdFormat('%s [%s]: chose %s (score %.1f)', [unitName, decisionType, str(get(chosen, 'description', '?')), gdFloat(get(chosen, 'score', 0.0))]));
  if (candidates.length < 2) return;
  const rejected = candidates.filter((_, i) => i !== chosenIndex);
  stableSort(rejected, byScoreDesc);
  for (let i = 0; i < Math.min(3, rejected.length); i++) {
    const r = rejected[i];
    addThinkingStep(m, gdFormat('  ✗ rejected: %s (score %.1f)', [str(get(r, 'description', '?')), gdFloat(get(r, 'score', 0.0))]));
  }
  if (rejected.length > 3) addThinkingStep(m, `  … and ${rejected.length - 3} other options scored lower`);
}

/** _capture_thinking_context: keep the FIRST record per decision whose candidates carry board positions. */
export function captureThinkingContext(m: AiMemory, decisionType: string, unitId: string, unitName: string,
  candidates: Dict[], chosenIndex: number, context: Dict): void {
  const linked: Dict[] = [];
  candidates.forEach((cand, i) => {
    const pos = get(cand, 'pos', []);
    if (Array.isArray(pos) && pos.length === 2) {
      linked.push({
        label: str(get(cand, 'description', '')),
        score: gdFloat(get(cand, 'score', 0.0)),
        pos: [gdFloat(pos[0]), gdFloat(pos[1])],
        chosen: i === chosenIndex,
      });
    }
  });
  if (linked.length === 0) return;
  if (Object.keys(m.persist.thinkingContext).length > 0) return;
  m.persist.thinkingContext = {
    decision_type: decisionType,
    unit_id: unitId,
    unit_name: unitName,
    unit_pos: get(context, 'unit_pos', []),
    candidates: linked,
  };
}
