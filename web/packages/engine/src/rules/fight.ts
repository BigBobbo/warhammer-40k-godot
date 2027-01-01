// Fight eligibility and per-model melee eligibility (checklist 2.7):
// RulesEngine.gd:13120-13351 — is_eligible_to_fight, fight_targets_in_engagement,
// can_unit_pile_in, can_unit_consolidate, _are_units_in_engagement_range_rules,
// get_eligible_melee_model_indices. The 12.04 selection sequence is
// fight-sequencer.ts; the pile-in / consolidation templates are
// movetypes/fight-moves.ts.
//
// Engagement range: 2" (barricades are 2" too at 11e, see charge.ts). Note
// _are_units_in_engagement_range_rules measures alive models without skipping a
// null position (Measurement reads it as (0, 0)); copied as-is.

import { str } from '../compat/format.ts';
import { truthy } from '../core/queries.ts';
import { attachedUnitModels, isAttachedCharacter } from './attached.ts';
import { alive, distIn, positioned, get, inEngagementRange, isEmpty, keywordsOf, modelsOf, unitsOf, ENGAGEMENT_RANGE_INCHES } from './movetypes/common.ts';
import type { Dict } from './movetypes/common.ts';
import type { Logger } from '../engine/context.ts';
import { godotDefectOn } from '../engine/defects.ts';

const unitAt = (board: Dict, id: string): Dict => (get(unitsOf(board), id, {}) ?? {}) as Dict;
const ownerRaw = (u: Dict): unknown => get(u, 'owner', 0);

/** RulesEngine._are_units_in_engagement_range_rules: any alive pair within 2" (5" vertical). */
export function unitsInEngagementRangeForFight(unit1: Dict, unit2: Dict): boolean {
  for (const m1 of modelsOf(unit1)) {
    if (!alive(m1)) continue;
    for (const m2 of modelsOf(unit2)) {
      if (!alive(m2)) continue;
      if (inEngagementRange(m1, m2)) return true;
    }
  }
  return false;
}

/** RulesEngine.is_eligible_to_fight (T4-4): engaged with an alive enemy it may fight (AIRCRAFT fight only FLY; non-FLY ignore AIRCRAFT). */
export function isEligibleToFight(unitId: string, board: Dict): boolean {
  const units = unitsOf(board);
  const unit = unitAt(board, unitId);
  if (isEmpty(unit)) return false;
  const owner = ownerRaw(unit);
  const kw = keywordsOf(unit);
  const isAircraft = kw.includes('AIRCRAFT');
  if (!modelsOf(unit).some(alive)) return false;
  for (const otherId of Object.keys(units)) {
    const other = (units[otherId] ?? {}) as Dict;
    if (ownerRaw(other) === owner) continue;
    const okw = keywordsOf(other);
    if (isAircraft && !okw.includes('FLY')) continue;
    if (okw.includes('AIRCRAFT') && !kw.includes('FLY')) continue;
    if (!modelsOf(other).some(alive)) continue;
    if (unitsInEngagementRangeForFight(unit, other)) return true;
  }
  return false;
}

/** RulesEngine.fight_targets_in_engagement: enemy Attached units (by bodyguard id, board order) engaged with the unit. */
export function fightTargetsInEngagement(unitId: string, board: Dict): { [targetId: string]: { name: unknown } } {
  const eligible: { [targetId: string]: { name: unknown } } = {};
  const units = unitsOf(board);
  const unit = unitAt(board, unitId);
  if (isEmpty(unit)) return eligible;
  const owner = ownerRaw(unit);
  const kw = keywordsOf(unit);
  const isAircraft = kw.includes('AIRCRAFT');
  const hasFly = kw.includes('FLY');
  for (const targetId of Object.keys(units)) {
    const target = (units[targetId] ?? {}) as Dict;
    if (ownerRaw(target) === owner) continue;
    if (isAttachedCharacter(targetId, board)) continue;
    const tkw = keywordsOf(target);
    if (isAircraft && !tkw.includes('FLY')) continue;
    if (tkw.includes('AIRCRAFT') && !hasFly) continue;
    const group = { models: attachedUnitModels(targetId, board) };
    if (!group.models.some(alive)) continue;
    if (unitsInEngagementRangeForFight(unit, group)) eligible[targetId] = { name: get(get(target, 'meta', {}), 'name', targetId) };
  }
  return eligible;
}

/** RulesEngine.can_unit_pile_in (T4-4): not an AIRCRAFT. */
export function canUnitPileIn(unitId: string, board: Dict): boolean {
  const unit = unitAt(board, unitId);
  if (isEmpty(unit)) return false;
  return !keywordsOf(unit).includes('AIRCRAFT');
}

/** RulesEngine.can_unit_consolidate (T4-4): not an AIRCRAFT. */
export function canUnitConsolidate(unitId: string, board: Dict): boolean {
  return canUnitPileIn(unitId, board);
}

/** RulesEngine.BASE_CONTACT_TOLERANCE_INCHES */
export const BASE_CONTACT_TOLERANCE_INCHES = 0.1;

/**
 * RulesEngine.get_eligible_melee_model_indices(attacker_unit, board): indices of
 * alive models within engagement range of an enemy model (3" with
 * effect_fight_range_3), then models in base contact (<= 0.1") with a friendly
 * model that is itself in base contact with an enemy (one link). Order: the
 * engagement pass in index order, then the chain pass.
 *
 * GODOT DEFECT FIGHT-SECOND-RANK: no published 11e rule lets a model fight through a friend. 04.02: "Each target must be
 * engaged with the model that has that weapon", and 03.04 engages models within 2" of each other, nobody else. Fixed: no
 * chain pass.
 */
export function eligibleMeleeModelIndices(attackerUnit: Dict, board: Dict, log?: Logger): number[] {
  const eligible: number[] = [];
  const models = modelsOf(attackerUnit);
  const owner = str(ownerRaw(attackerUnit));
  const all = unitsOf(board);
  const inEr: number[] = [];
  const inContact: number[] = [];
  const range3 = truthy(get(get(attackerUnit, 'flags', {}), 'effect_fight_range_3', false));
  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    if (!alive(model)) continue;
    let er = false;
    let contact = false;
    for (const otherId of Object.keys(all)) {
      const other = (all[otherId] ?? {}) as Dict;
      if (str(ownerRaw(other)) === owner) continue;
      for (const em of modelsOf(other)) {
        if (!alive(em)) continue;
        const d = distIn(model, em);
        if (d <= BASE_CONTACT_TOLERANCE_INCHES) {
          contact = true;
          er = true;
          break;
        } else {
          let eff = ENGAGEMENT_RANGE_INCHES;
          if (range3) eff = Math.max(eff, 3.0);
          if (inEngagementRange(model, em, eff)) er = true;
        }
      }
      if (contact) break;
    }
    if (er) {
      inEr.push(i);
      eligible.push(i);
    }
    if (contact) inContact.push(i);
  }
  const chain = godotDefectOn(board, 'FIGHT-SECOND-RANK'); // GODOT DEFECT FIGHT-SECOND-RANK fixed: nobody fights through a friend
  for (let i = 0; chain && i < models.length; i++) {
    const model = models[i];
    if (!alive(model)) continue;
    if (eligible.includes(i)) continue;
    for (const j of inContact) {
      const d = distIn(model, models[j]);
      if (d <= BASE_CONTACT_TOLERANCE_INCHES) {
        eligible.push(i);
        log?.info(`RulesEngine: Model ${i} eligible via base-contact chain (${d.toFixed(2)}" from model ${j} in base contact with enemy)`);
        break;
      }
    }
  }
  log?.info(`RulesEngine: Per-model eligibility: ${eligible.length}/${models.length} models eligible (ER: ${inEr.length}, base-contact with enemy: ${inContact.length})`);
  return eligible;
}

/**
 * 04.02 "Each target must be engaged with the model that has that weapon": the indices of the unit's own living models
 * within engagement range of a living model of `targetId` (its whole Attached unit, 19.01).
 */
export function modelsEngagedWithTarget(attackerUnit: Dict, targetId: string, board: Dict): number[] {
  const foes = (attachedUnitModels(targetId, board) as Dict[]).filter((m) => alive(m) && positioned(m));
  const range = truthy(get(get(attackerUnit, 'flags', {}), 'effect_fight_range_3', false)) ? Math.max(ENGAGEMENT_RANGE_INCHES, 3.0) : ENGAGEMENT_RANGE_INCHES;
  const out: number[] = [];
  modelsOf(attackerUnit).forEach((m, i) => {
    if (alive(m) && positioned(m) && foes.some((e) => inEngagementRange(m, e, range))) out.push(i);
  });
  return out;
}
