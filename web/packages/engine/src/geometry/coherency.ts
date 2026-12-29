// AttackSequence.check_unit_coherency (scripts/rules/AttackSequence.gd:229). Spec §4.6.
// Horizontal only (no vertical test, unlike Measurement.is_within_coherency).

import { prepModel } from './bases.ts';
import type { GeomModel } from './bases.ts';
import { DISTANCE_TOLERANCE_INCHES, modelDistancePxPrepared } from './measure.ts';
import type { Edition } from './measure.ts';

export const COHERENCY_DISTANCE_INCHES = 2.0;
export const COHERENCY_VERTICAL_INCHES = 5.0;
/** 11e 03.03: every model within 9" of every other model. */
export const COHERENCY_ENVELOPE_INCHES = 9.0;

export interface CoherencyResult {
  coherent: boolean;
  /** str(model.id) (or the index among the counted models), in model order */
  offenders: string[];
}

/**
 * Alive models with a position: each needs a neighbour within 2.05" (two at 7+
 * models in 10e) and, at 11e, every other model within 9.05" (model_to_model_distance_px).
 * `oneGroup` (not in Godot, COHERENCY-ONE-GROUP): the models must also form one group.
 */
export function unitCoherency(models: readonly GeomModel[], edition: Edition = 11, oneGroup = false): CoherencyResult {
  const ms = models.filter((m) => m.alive !== false && m.position !== null && m.position !== undefined);
  if (ms.length <= 1) return { coherent: true, offenders: [] };
  const cohPx = (COHERENCY_DISTANCE_INCHES + DISTANCE_TOLERANCE_INCHES) * 40;
  const required = edition < 11 && ms.length >= 7 ? 2 : 1;
  const envelopePx = edition >= 11 ? (COHERENCY_ENVELOPE_INCHES + DISTANCE_TOLERANCE_INCHES) * 40 : 0.0;
  const prepped = ms.map(prepModel);
  const offenders: string[] = [];
  const near: number[][] = ms.map(() => []);
  for (let i = 0; i < ms.length; i++) {
    let neighbours = 0;
    let envelopeOk = true;
    for (let j = 0; j < ms.length; j++) {
      if (i === j) continue;
      const d = modelDistancePxPrepared(prepped[i], prepped[j]);
      if (d <= cohPx) {
        neighbours++;
        near[i].push(j);
      }
      if (envelopePx > 0.0 && d > envelopePx) envelopeOk = false;
    }
    if (neighbours < required || !envelopeOk) offenders.push(String(ms[i].id ?? i));
  }
  if (oneGroup) {
    const inside = largestGroup(near);
    return { coherent: offenders.length === 0 && inside.size === ms.length, offenders: ms.map((m, i) => ({ id: String(m.id ?? i), i })).filter((m) => offenders.includes(m.id) || !inside.has(m.i)).map((m) => m.id) };
  }
  return { coherent: offenders.length === 0, offenders };
}

/** The biggest set of models linked by steps of 2" (the first of equals). `near[i]`: the models within 2" of model i. */
export function largestGroup(near: readonly (readonly number[])[]): Set<number> {
  let best = new Set<number>();
  const seen = new Set<number>();
  for (let s = 0; s < near.length; s++) {
    if (seen.has(s)) continue;
    const group = new Set([s]);
    for (const i of group) for (const j of near[i]) group.add(j);
    for (const i of group) seen.add(i);
    if (group.size > best.size) best = group;
  }
  return best;
}
