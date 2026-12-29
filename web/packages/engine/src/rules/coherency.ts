// Unit coherency (11e 03.03) and its End of Turn enforcement (checklist 2.7):
//   AttackSequence.gd:229-429  check_unit_coherency, coherency_group_ids,
//                              group_battle_shocked, check_attached_unit_coherency,
//                              attached_coherency_offenders
//   PhaseManager.gd:576-642    _enforce_coherency_11e, _most_isolated_offender_11e
// over STATE models (px positions, plan §10.4). src/geometry/coherency.ts is the
// same kernel over inch models; this copy reads px straight from the state so
// no px -> inch -> px round trip can change a verdict.
//
// Godot's enforcement wrote GameState in place, one removal at a time,
// re-checking after each; here enforceCoherency11e returns the same diffs in
// the same order (and applies them to a working copy between re-checks).

import type { Change } from '../core/diff.ts';
import { str } from '../compat/format.ts';
import { truthy } from '../core/queries.ts';
import { pxModelFromState } from './state-geometry.ts';
import { modelDistancePxPrepared } from '../geometry/measure.ts';
import { attachedUnitComponentIds, attachedUnitTargetId } from './attached.ts';
import { largestGroup } from '../geometry/coherency.ts';
import { godotDefectOn } from '../engine/defects.ts';
import { cloneStructured } from '../core/structured-clone.ts';

type Dict = { [key: string]: any };

const has = (d: unknown, k: string): boolean => d !== null && typeof d === 'object' && !Array.isArray(d) && Object.hasOwn(d as Dict, k);
const get = (d: unknown, k: string, dflt: unknown): any => (has(d, k) ? (d as Dict)[k] : dflt);

/** Measurement.DISTANCE_TOLERANCE_INCHES */
const TOL_IN = 0.05;
/** GameConstants.coherency_distance_inches() */
export const COHERENCY_DISTANCE_INCHES = 2.0;
/** GameConstants.coherency_envelope_inches() (11e 03.03) */
export const COHERENCY_ENVELOPE_INCHES = 9.0;

export interface Coherency {
  coherent: boolean;
  /** str(model.id) (or the index among the counted models), in model order */
  offenders: string[];
}

/**
 * GODOT DEFECT COHERENCY-ONE-GROUP: Godot only asks that each model has a mate within 2" (and every other within 9"), so
 * two pairs 5" apart pass; and an attached character out of reach of its unit passes because it is coherent on its own.
 * 03.03 (FAQ): "it must be in a single contiguous group"; 19.01: an Attached unit is one unit. True = play the rule.
 */
export function oneGroup(board: unknown): boolean {
  return !godotDefectOn(board, 'COHERENCY-ONE-GROUP');
}

/**
 * AttackSequence.check_unit_coherency(unit): alive, positioned models; each
 * needs a neighbour within 2.05" and every other model within 9.05"
 * (model_to_model_distance_px). Horizontal only. 1 model: coherent.
 * `single`: the models must also form one group (oneGroup below).
 */
export function checkUnitCoherency(unit: Dict, single = false): Coherency {
  const models: Dict[] = [];
  for (const m of (get(unit, 'models', []) ?? []) as Dict[]) {
    if (truthy(get(m, 'alive', true)) && get(m, 'position', null) !== null) models.push(m);
  }
  if (models.length <= 1) return { coherent: true, offenders: [] };
  const cohPx = (COHERENCY_DISTANCE_INCHES + TOL_IN) * 40.0;
  const envelopePx = (COHERENCY_ENVELOPE_INCHES + TOL_IN) * 40.0;
  const prepped = models.map(pxModelFromState);
  const offenders: string[] = [];
  const near: number[][] = models.map(() => []);
  for (let i = 0; i < models.length; i++) {
    let neighbours = 0;
    let envelopeOk = true;
    for (let j = 0; j < models.length; j++) {
      if (i === j) continue;
      const d = modelDistancePxPrepared(prepped[i], prepped[j]);
      if (d <= cohPx) {
        neighbours++;
        near[i].push(j);
      }
      if (envelopePx > 0.0 && d > envelopePx) envelopeOk = false;
    }
    if (neighbours < 1 || !envelopeOk) offenders.push(str(get(models[i], 'id', i)));
  }
  if (single) {
    const inside = largestGroup(near);
    const out = models.map((m, i) => ({ id: str(get(m, 'id', i)), i })).filter((m) => offenders.includes(m.id) || !inside.has(m.i)).map((m) => m.id);
    return { coherent: out.length === 0, offenders: out };
  }
  return { coherent: offenders.length === 0, offenders };
}

/**
 * AttackSequence.coherency_group_ids(unit_id, units): the Attached unit's
 * component ids, bodyguard first (an attached CHARACTER resolves to its
 * bodyguard by `attached_to`, one hop). A unit with no attachment: [unit_id].
 */
export function coherencyGroupIds(unitId: string, units: Dict): string[] {
  let unit = (get(units, unitId, {}) ?? {}) as Dict;
  if (Object.keys(unit).length === 0) return [unitId];
  const attachedTo = get(unit, 'attached_to', null);
  if (attachedTo !== null && str(attachedTo) !== '' && str(attachedTo) !== unitId && has(units, str(attachedTo))) {
    unitId = str(attachedTo);
    unit = units[unitId];
  }
  const ids = [unitId];
  for (const cid of (get(get(unit, 'attachment_data', {}), 'attached_characters', []) ?? []) as unknown[]) {
    const c = str(cid);
    if (c !== unitId && has(units, c) && !ids.includes(c)) ids.push(c);
  }
  return ids;
}

/**
 * AttackSequence.group_battle_shocked(unit_id, units): a battle_shocked flag on
 * ANY component of the Attached unit. With the RulesEngine node present (the
 * game, every Godot oracle) the group is RulesEngine's
 * attached_unit_component_ids(attached_unit_target_id(...)); without it Godot
 * falls back to coherency_group_ids (`withRulesEngine: false`).
 */
export function groupBattleShocked(unitId: string, units: Dict, withRulesEngine = true): boolean {
  if (truthy(get(get(get(units, unitId, {}), 'flags', {}), 'battle_shocked', false))) return true;
  let group: string[] = coherencyGroupIds(unitId, units);
  if (withRulesEngine) {
    const board = { units };
    group = attachedUnitComponentIds(attachedUnitTargetId(unitId, board), board).map((x: unknown) => str(x));
  }
  for (const gid of group) if (truthy(get(get(get(units, str(gid), {}), 'flags', {}), 'battle_shocked', false))) return true;
  return false;
}

export interface AttachedOffender {
  unit_id: string;
  model_id: string;
}

export interface AttachedCoherency {
  coherent: boolean;
  offenders: AttachedOffender[];
  group_ids: string[];
  model_count: number;
  merged_offenders: string[];
  solo_offenders: string[];
}

/**
 * AttackSequence.attached_coherency_offenders(components): an offender fails
 * BOTH the 19.03 merged reading (all components' models as one unit, ids
 * "<unit>|<model>") and the standalone reading (its own component alone).
 * `single` (oneGroup): the merged reading alone, in one group.
 */
export function attachedCoherencyOffenders(components: readonly { unit_id: unknown; models: unknown }[], single = false): AttachedCoherency {
  const merged: Dict[] = [];
  const ownerByKey = new Map<string, AttachedOffender>();
  for (const comp of components) {
    const gid = str(get(comp, 'unit_id', ''));
    for (const m of (get(comp, 'models', []) ?? []) as Dict[]) {
      if (!truthy(get(m, 'alive', true)) || get(m, 'position', null) === null) continue;
      const key = `${gid}|${str(get(m, 'id', ''))}`;
      merged.push({ ...m, id: key });
      ownerByKey.set(key, { unit_id: gid, model_id: str(get(m, 'id', '')) });
    }
  }
  const mergedRes = checkUnitCoherency({ models: merged }, single);
  // Dictionary keys: insertion order, duplicates collapse (GDScript dict).
  const mergedOffenders: string[] = [];
  for (const key of mergedRes.offenders) if (!mergedOffenders.includes(str(key))) mergedOffenders.push(str(key));
  const solo: string[] = [];
  for (const comp of components) {
    const gid = str(get(comp, 'unit_id', ''));
    for (const mid of checkUnitCoherency({ models: get(comp, 'models', []) }).offenders) {
      const k = `${gid}|${str(mid)}`;
      if (!solo.includes(k)) solo.push(k);
    }
  }
  const offenders: AttachedOffender[] = [];
  for (const key of mergedOffenders) if ((single || solo.includes(key)) && ownerByKey.has(key)) offenders.push(ownerByKey.get(key)!);
  return { coherent: offenders.length === 0, offenders, group_ids: [], model_count: merged.length, merged_offenders: mergedOffenders, solo_offenders: solo };
}

/** AttackSequence.check_attached_unit_coherency(unit_id, units): the End of Turn 03.03 verdict for the Attached unit. */
export function checkAttachedUnitCoherency(unitId: string, units: Dict, single = false): AttachedCoherency {
  const group = coherencyGroupIds(unitId, units);
  const components = group.map((gid) => ({ unit_id: gid, models: get(get(units, gid, {}), 'models', []) }));
  const verdict = attachedCoherencyOffenders(components, single);
  verdict.group_ids = group;
  return verdict;
}

/** PhaseManager._most_isolated_offender_11e: the offender with the greatest total distance to the rest of the group (first wins ties). */
export function mostIsolatedOffender11e(groupIds: readonly string[], units: Dict, offenders: readonly AttachedOffender[]): AttachedOffender {
  const all: { unit_id: string; model_id: string; model: Dict }[] = [];
  for (const gid of groupIds) {
    for (const m of (get(get(units, gid, {}), 'models', []) ?? []) as Dict[]) {
      if (truthy(get(m, 'alive', true)) && get(m, 'position', null) !== null) all.push({ unit_id: str(gid), model_id: str(get(m, 'id', '')), model: m });
    }
  }
  let best = offenders[0];
  let bestScore = -1.0;
  for (const off of offenders) {
    const ou = str(get(off, 'unit_id', ''));
    const om = str(get(off, 'model_id', ''));
    const entry = all.find((e) => e.unit_id === ou && e.model_id === om);
    if (entry === undefined) continue;
    const pm = pxModelFromState(entry.model);
    let total = 0.0;
    for (const e of all) {
      if (e.unit_id === ou && e.model_id === om) continue;
      total += modelDistancePxPrepared(pm, pxModelFromState(e.model));
    }
    if (total > bestScore) {
      bestScore = total;
      best = off;
    }
  }
  return best;
}

export interface CoherencyEnforcement {
  /** Diffs in Godot's write order (alive=false, current_wounds=0 per removal). */
  diffs: Change[];
  /** "<unit>/<model>" per removal, grouped by the unit whose check removed them. */
  removed: { unit_id: string; removed: string[] }[];
}

/**
 * PhaseManager._enforce_coherency_11e: for every unit not attached to another
 * and not embarked, remove the most isolated offender until the Attached unit
 * is coherent (at most model_count removals). `units` is not mutated; the
 * returned diffs reproduce Godot's in-place writes.
 */
export function enforceCoherency11e(units: Dict, single = false): CoherencyEnforcement {
  const work: Dict = cloneStructured(units); // structuredClone's result, without its serialisation
  const diffs: Change[] = [];
  const removedAll: { unit_id: string; removed: string[] }[] = [];
  for (const unitId of Object.keys(work)) {
    const unit = work[unitId];
    if (get(unit, 'attached_to', null) !== null || get(unit, 'embarked_in', null) !== null) continue;
    const removed: string[] = [];
    let coh = checkAttachedUnitCoherency(str(unitId), work, single);
    const n = Math.trunc(Number(coh.model_count));
    for (let i = 0; i < n; i++) {
      if (coh.coherent) break;
      const offender = mostIsolatedOffender11e(coh.group_ids, work, coh.offenders);
      const offUnit = str(get(offender, 'unit_id', ''));
      const offModel = str(get(offender, 'model_id', ''));
      const offModels = (get(get(work, offUnit, {}), 'models', []) ?? []) as Dict[];
      const changes: Change[] = [];
      for (let mi = 0; mi < offModels.length; mi++) {
        if (str(get(offModels[mi], 'id', mi)) === offModel) {
          changes.push({ op: 'set', path: `units.${offUnit}.models.${mi}.alive`, value: false });
          changes.push({ op: 'set', path: `units.${offUnit}.models.${mi}.current_wounds`, value: 0 });
          offModels[mi].alive = false;
          offModels[mi].current_wounds = 0;
          break;
        }
      }
      if (changes.length === 0) break;
      diffs.push(...changes);
      removed.push(`${offUnit}/${offModel}`);
      coh = checkAttachedUnitCoherency(str(unitId), work, single);
    }
    if (removed.length > 0) removedAll.push({ unit_id: str(unitId), removed });
  }
  return { diffs, removed: removedAll };
}
