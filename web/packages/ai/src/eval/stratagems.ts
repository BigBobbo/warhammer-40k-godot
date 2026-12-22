// Proactive faction stratagems (AI4): AIDecisionMaker.evaluate_proactive_faction_stratagems
// (AIDecisionMaker.gd:26321-26413), _score_faction_stratagem_use (:26415-26752),
// _implemented_faction_stratagems / _faction_stratagem_usable (:26307-26320),
// _get_stratagem_cp_cost (:26054), _p_2d6_fail (:26061), _charge_success_probability
// (:18991), _get_max_weapon_range (:13580), _get_engaging_enemy_units (:12379),
// _get_player_cp_from_snapshot (:28401), _estimate_unit_remaining_wounds (:12425).
// Called by the command decider here and by the shooting / charge / fight
// deciders (phase_name "shooting" | "charge" | "fight" | "movement").
// GRENADE / EXPLOSIVES (evaluate_grenade_usage :25847, _score_grenade_target)
// are AI1's port (shooting slice), kept here after the AI1 merge.

// evaluate_proactive_faction_stratagems / _score_faction_stratagem_use: one copy, AI3's
// src/eval/faction-stratagems.ts (validated by the movement oracle), re-exported here.
export { evaluateProactiveFactionStratagems, scoreFactionStratagemUse } from './faction-stratagems.ts';
import { dist, str, isValidFloat, isValidInt, toFloat, toInt, type V } from '@w40k/engine/compat';
import type { AiContext } from '../context.ts';
import { gdFloat, gdInt, get, isEmpty, truthy, type Dict } from '../gd.ts';
import { getAliveModels, getModelPosition } from './damage.ts';
import { PIXELS_PER_INCH } from '../util.ts';
import { estimateUnitRangedStrength } from '../reactive/window.ts';
import { getTargetWoundsPerModel } from './damage.ts';

export { estimateUnitRangedStrength };

const ENGAGEMENT_RANGE_INCHES_11E = 2.0;

/** _charge_success_probability: P(2D6 >= ceil(distance)). */
export function chargeSuccessProbability(distanceNeeded: number): number {
  const needed = Math.ceil(distanceNeeded);
  if (needed <= 2) return 1.0;
  if (needed > 12) return 0.0;
  let ok = 0;
  for (let d1 = 1; d1 < 7; d1++) for (let d2 = 1; d2 < 7; d2++) if (d1 + d2 >= needed) ok += 1;
  return ok / 36.0;
}

/** _p_2d6_fail(needed): P(2D6 < needed). */
export function p2d6Fail(needed: number): number {
  return 1.0 - chargeSuccessProbability(needed);
}

/** _get_player_cp_from_snapshot */
export function getPlayerCpFromSnapshot(snapshot: Dict, player: number): number {
  const players = get(snapshot, 'players', {});
  const pd = get(players, String(player), get(players, String(player), {}));
  return gdInt(get(pd, 'cp', 0));
}

/** _estimate_unit_remaining_wounds */
export function estimateUnitRemainingWounds(unit: Dict): number {
  let total = 0.0;
  const wpm = gdInt(get(get(get(unit, 'meta', {}), 'stats', {}), 'wounds', 1));
  for (const m of get(unit, 'models', []) as Dict[]) {
    if (truthy(get(m, 'alive', true))) total += gdFloat(get(m, 'current_wounds', get(m, 'wounds', wpm)));
  }
  return total;
}

/** _get_stratagem_cp_cost(strat_id, default) — StratagemManager.stratagems[id].cp_cost. */
export function getStratagemCpCost(c: AiContext, stratId: string, dflt = 1): number {
  const s = c.stratagems.getStratagem(stratId);
  return isEmpty(s) ? dflt : gdInt(get(s, 'cp_cost', dflt));
}

/** _get_max_weapon_range */
export function getMaxWeaponRange(unit: Dict): number {
  let maxRange = 0.0;
  for (const w of get(get(unit, 'meta', {}), 'weapons', []) as Dict[]) {
    if (String(get(w, 'type', '')).toLowerCase() !== 'ranged') continue;
    const r = get(w, 'range', '0') as string;
    if (isValidFloat(r)) maxRange = Math.max(maxRange, toFloat(r));
    else if (isValidInt(r)) maxRange = Math.max(maxRange, toInt(r));
  }
  return maxRange;
}

/** _get_engaging_enemy_units(unit, unit_id, enemies) -> [{enemy_id, enemy_unit}] */
export function getEngagingEnemyUnits(unit: Dict, _unitId: string, enemies: Dict): Dict[] {
  const out: Dict[] = [];
  const alive = (get(unit, 'models', []) as Dict[]).filter((m) => truthy(get(m, 'alive', true)) && get(m, 'position', null) !== null);
  const own = get(unit, 'models', []) as Dict[];
  const ownBase = own.length > 0 ? get(own[0], 'base_mm', 32) : 32;
  const ownR = (ownBase / 2.0) * (PIXELS_PER_INCH / 25.4);
  for (const eid of Object.keys(enemies)) {
    const enemy = enemies[eid] as Dict;
    let engaging = false;
    for (const em of get(enemy, 'models', []) as Dict[]) {
      if (engaging) break;
      if (!truthy(get(em, 'alive', true))) continue;
      const ep = getModelPosition(em);
      if (ep === null) continue;
      const er = (get(em, 'base_mm', 32) / 2.0) * (PIXELS_PER_INCH / 25.4);
      const thr = ownR + er + ENGAGEMENT_RANGE_INCHES_11E * PIXELS_PER_INCH;
      for (const om of alive) {
        const op = getModelPosition(om);
        if (op === null) continue;
        if (dist(op, ep) < thr) {
          engaging = true;
          break;
        }
      }
    }
    if (engaging) out.push({ enemy_id: eid, enemy_unit: enemy });
  }
  return out;
}





/** _score_grenade_target: mortal wounds (avg 3 from 6D6 at 4+) vs remaining wounds, 1W / elite / CHARACTER bonuses. */
export function scoreGrenadeTarget(target: Dict): number {
  const alive = getAliveModels(target);
  if (alive.length === 0) return 0.0;
  let wpm = getTargetWoundsPerModel(target);
  const avgMw = 3.0;
  if (wpm <= 0) wpm = 1;
  let remaining = 0.0;
  for (const m of alive) remaining += gdFloat(get(m, 'wounds', wpm));
  let score = (avgMw / Math.max(remaining, 1.0)) * 5.0;
  if (wpm === 1) score += 1.0;
  if (alive.length <= 3 && wpm >= 3) score += 1.0;
  for (const kw of get(get(target, 'meta', {}), 'keywords', []) as unknown[]) {
    if (str(kw).toUpperCase() === 'CHARACTER') {
      score += 1.5;
      break;
    }
  }
  return score;
}

/** evaluate_grenade_usage(snapshot, player) -> {should_use, grenade_unit_id, target_unit_id, description}. */
export function evaluateGrenadeUsage(c: AiContext, snapshot: Dict, player: number): Dict {
  const eligible = c.stratagems.getGrenadeEligibleUnits(player);
  if (eligible.length === 0) return { should_use: false };
  let best = 0.0;
  let bestUnit = '', bestTarget = '', bestUnitName = '', bestTargetName = '';
  for (const entry of eligible) {
    const uid = str(entry.unit_id);
    const unit = get(get(snapshot, 'units', {}), uid, {}) as Dict;
    if (isEmpty(unit)) continue;
    const strength = estimateUnitRangedStrength(unit);
    const targets = c.rules.getGrenadeEligibleTargets(uid, snapshot);
    if (targets.length === 0) continue;
    for (const ti of targets) {
      const tid = str(ti.unit_id);
      const target = get(get(snapshot, 'units', {}), tid, {}) as Dict;
      if (isEmpty(target)) continue;
      let score = scoreGrenadeTarget(target);
      if (strength > 4.0) score *= 0.3;
      else if (strength > 2.0) score *= 0.7;
      if (score > best) {
        best = score;
        bestUnit = uid;
        bestTarget = tid;
        bestUnitName = str(get(entry, 'unit_name', uid));
        bestTargetName = str(get(ti, 'unit_name', tid));
      }
    }
  }
  if (best >= 2.0 && bestUnit !== '' && bestTarget !== '') {
    return { should_use: true, grenade_unit_id: bestUnit, target_unit_id: bestTarget, description: `${bestUnitName} throws GRENADE at ${bestTargetName}` };
  }
  return { should_use: false };
}

export type { V };
