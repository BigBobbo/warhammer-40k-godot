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

import { dist, gdFormat, str, isValidFloat, isValidInt, toFloat, toInt, type V } from '@w40k/engine/compat';
import type { AiContext } from '../context.ts';
import { getUsedOncePerBattleAbilities } from '@w40k/engine/abilities';
import { addThinkingStep, recordChoice } from '../records.ts';
import { gdFloat, gdInt, get, isEmpty, truthy, type Dict } from '../gd.ts';
import { getAliveModels, getClosestModelDistanceInches, getModelPosition, getUnitCentroid } from './damage.ts';
import { getOcAtPosition, unitHasModelInControlRange } from './objectives.ts';
import { battleShockFlipValue, bestBattleShockTarget } from './battleshock.ts';
import { getParam } from '../params.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { PIXELS_PER_INCH, dn, getEnemyUnits, getObjectives, getUnitsForPlayer, isMeleeFocusedUnit } from '../util.ts';
import { estimateUnitRangedStrength } from '../reactive/window.ts';
import { getTargetWoundsPerModel } from './damage.ts';

export { estimateUnitRangedStrength };
import { getNearestEnemyForCharge } from '../decide.ts';
import { defaultWindowCodexAi } from '../reactive/codex-ai.ts';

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

/** _faction_stratagem_usable */
function usable(c: AiContext, player: number, strat: Dict, targetUnitId: string): boolean {
  return truthy(get(c.stratagems.canUseStratagem(player, String(get(strat, 'id', '')), targetUnitId), 'can_use', false));
}

const flags = (u: Dict): Dict => get(u, 'flags', {}) as Dict;
const kws = (u: Dict): unknown[] => get(get(u, 'meta', {}), 'keywords', []) as unknown[];

/** _score_faction_stratagem_use -> {unit_id, unit_name, score, reason, context} | {} */
export function scoreFactionStratagemUse(c: AiContext, stratName: string, strat: Dict, snapshot: Dict, player: number, phaseName: string,
  friendly: Dict, enemies: Dict, battleRound: number): Dict {
  const panel = defaultWindowCodexAi().codexForStrat(strat);
  if (panel !== null) {
    let cbest: Dict = {};
    for (const cuid of Object.keys(friendly)) {
      const cs = panel.aiScore(c, strat, player, cuid, '', { phase: phaseName });
      if (cs > gdFloat(get(cbest, 'score', 0.0)) && usable(c, player, strat, cuid)) {
        cbest = { unit_id: cuid, unit_name: dn(friendly[cuid], cuid), score: cs, reason: gdFormat('codex heuristic (%.1f)', [cs]) };
      }
    }
    return cbest;
  }
  switch (stratName) {
    case "'ERE WE GO": {
      if (phaseName !== 'movement') return {};
      let best: Dict = {};
      let bestScore = 0.0;
      for (const uid of Object.keys(friendly)) {
        const unit = friendly[uid] as Dict;
        if (getAliveModels(unit).length === 0 || truthy(get(flags(unit), 'moved', false))) continue;
        if (!isMeleeFocusedUnit(unit)) continue;
        const nearest = getNearestEnemyForCharge(c, unit, enemies);
        if (isEmpty(nearest)) continue;
        const d = gdFloat(get(nearest, 'distance_inches', 99.0));
        const move = gdFloat(get(get(get(unit, 'meta', {}), 'stats', {}), 'move', 6));
        const gap = d - move;
        if (gap >= 6.0 && gap <= 13.0) {
          const s = 2.0 + getAliveModels(unit).length * 0.15 + (gap >= 8.0 ? 2.0 : 1.0);
          if (s > bestScore) {
            bestScore = s;
            best = { unit_id: uid, unit_name: dn(unit, uid), score: s, reason: gdFormat('+2 Advance/Charge closes an %.0f" gap', [gap]) };
          }
        }
      }
      return best;
    }
    case 'MOB RULE': {
      if (phaseName !== 'command') return {};
      const mobs: Array<[string, Dict]> = [];
      for (const uid of Object.keys(friendly)) {
        const unit = friendly[uid] as Dict;
        if (getAliveModels(unit).length >= 10 && kws(unit).includes('MOB')) mobs.push([uid, unit]);
      }
      if (mobs.length === 0) return {};
      for (const uid of Object.keys(friendly)) {
        const unit = friendly[uid] as Dict;
        if (!truthy(get(flags(unit), 'battle_shocked', false))) continue;
        if (!kws(unit).includes('INFANTRY')) continue;
        const up = getUnitCentroid(unit);
        for (const [, mob] of mobs) {
          const mp = getUnitCentroid(mob);
          if (up !== null && mp !== null && dist(up, mp) <= 6.0 * PIXELS_PER_INCH) {
            // Godot finds the mob's id by dictionary equality (first unit equal to it).
            let mobId = '';
            for (const mu of Object.keys(friendly)) {
              if (JSON.stringify(friendly[mu]) === JSON.stringify(mob)) {
                mobId = mu;
                break;
              }
            }
            const pts = gdFloat(get(get(unit, 'meta', {}), 'points', 0));
            return { unit_id: mobId, unit_name: dn(mob, mobId), score: 2.5 + pts / 100.0,
              reason: `unshocks ${dn(unit, uid)} (regains OC + stratagem access)`, context: { battle_shock_target_id: uid } };
          }
        }
      }
      return {};
    }
    case "SQUIG FLINGIN'": {
      if (phaseName !== 'movement') return {};
      if (getParam(c.mem, 'BATTLE_SHOCK_DENIAL_WEIGHT', AI_CONSTS.BATTLE_SHOCK_DENIAL_WEIGHT.value as number) <= 0.0) return {};
      let sfBest: Dict = {};
      let sfBestScore = 0.0;
      for (const uid of Object.keys(friendly)) {
        const flinger = friendly[uid] as Dict;
        if (getAliveModels(flinger).length === 0) continue;
        const fc = getUnitCentroid(flinger);
        if (fc === null) continue;
        const inRange = (_eid: string, enemy: Dict): boolean => {
          const ec = getUnitCentroid(enemy);
          return ec !== null && dist(fc, ec) <= 9.0 * PIXELS_PER_INCH;
        };
        const pick = bestBattleShockTarget(c, snapshot, player, -1, inRange);
        if (pick === null) continue;
        const sc = pick.eval.score;
        if (sc > sfBestScore) {
          sfBestScore = sc;
          sfBest = { unit_id: uid, unit_name: dn(flinger, uid), score: sc,
            reason: gdFormat("battle-shocks %s (%.0f%% fail vs Ld) — OC drops to '-' on %s", [pick.enemy_name, pick.eval.p_fail * 100.0, pick.eval.objectives.join(', ')]),
            context: { enemy_unit_id: pick.enemy_id } };
        }
      }
      return sfBest;
    }
    case 'IMPENDING CRUNCH': {
      if (phaseName !== 'charge') return {};
      if (getParam(c.mem, 'BATTLE_SHOCK_DENIAL_WEIGHT', AI_CONSTS.BATTLE_SHOCK_DENIAL_WEIGHT.value as number) <= 0.0) return {};
      let icBest: Dict = {};
      let icBestScore = 0.0;
      for (const uid of Object.keys(friendly)) {
        const charger = friendly[uid] as Dict;
        if (getAliveModels(charger).length === 0) continue;
        if (!truthy(get(flags(charger), 'charged_this_turn', false))) continue;
        let total = 0.0;
        const names: string[] = [];
        for (const eid of Object.keys(enemies)) {
          const enemy = enemies[eid] as Dict;
          if (getClosestModelDistanceInches(charger, enemy) > ENGAGEMENT_RANGE_INCHES_11E) continue;
          const v = battleShockFlipValue(c, enemy, eid, snapshot, player, -1);
          if (v.score > 0.0) {
            total += v.score;
            names.push(gdFormat('%s (%.0f%%)', [dn(enemy, eid), v.p_fail * 100.0]));
          }
        }
        if (total > icBestScore) {
          icBestScore = total;
          icBest = { unit_id: uid, unit_name: dn(charger, uid), score: total, reason: `battle-shocks ${names.join(', ')} — OC drops to '-' while they hold objectives`, context: {} };
        }
      }
      return icBest;
    }
    case 'GRAB AND BASH': {
      if (phaseName !== 'command') return {};
      let best: Dict = {};
      let bestScore = 0.0;
      for (const uid of Object.keys(friendly)) {
        const unit = friendly[uid] as Dict;
        if (truthy(get(flags(unit), 'waaagh_active', false))) continue;
        if (!isMeleeFocusedUnit(unit) || getAliveModels(unit).length === 0) continue;
        const nearest = getNearestEnemyForCharge(c, unit, enemies);
        if (isEmpty(nearest)) continue;
        const d = gdFloat(get(nearest, 'distance_inches', 99.0));
        const move = gdFloat(get(get(get(unit, 'meta', {}), 'stats', {}), 'move', 6));
        if (d <= move + 14.0) {
          const s = 2.0 + getAliveModels(unit).length * 0.2;
          if (s > bestScore) {
            bestScore = s;
            best = { unit_id: uid, unit_name: dn(unit, uid), score: s, reason: gdFormat('Waaagh! buffs before a %.0f" engagement', [d]) };
          }
        }
      }
      return best;
    }
    case 'ARCHEOTECH MUNITIONS': {
      if (phaseName !== 'shooting') return {};
      let best: Dict = {};
      let bestScore = 0.0;
      for (const uid of Object.keys(friendly)) {
        const unit = friendly[uid] as Dict;
        if (truthy(get(flags(unit), 'has_shot', false)) || getAliveModels(unit).length === 0) continue;
        const strength = estimateUnitRangedStrength(unit);
        if (strength < 4.0) continue;
        let inRange = false;
        const cen = getUnitCentroid(unit);
        const maxR = getMaxWeaponRange(unit);
        if (cen !== null) {
          for (const eid of Object.keys(enemies)) {
            const ep = getUnitCentroid(enemies[eid] as Dict);
            if (ep !== null && dist(cen, ep) <= maxR * PIXELS_PER_INCH) {
              inRange = true;
              break;
            }
          }
        }
        if (!inRange) continue;
        const s = 1.0 + strength * 0.25;
        if (s > bestScore) {
          bestScore = s;
          best = { unit_id: uid, unit_name: dn(unit, uid), score: s, reason: gdFormat('Lethal Hits on ranged output %.1f before it shoots', [strength]) };
        }
      }
      return best;
    }
    case 'AVENGE THE FALLEN': {
      if (phaseName !== 'fight') return {};
      let best: Dict = {};
      let bestScore = 0.0;
      for (const uid of Object.keys(friendly)) {
        const unit = friendly[uid] as Dict;
        const n = getAliveModels(unit).length;
        if (n === 0 || truthy(get(flags(unit), 'fought_this_phase', false))) continue;
        const starting = (get(unit, 'models', []) as unknown[]).length;
        if (n >= starting) continue;
        if (getEngagingEnemyUnits(unit, uid, enemies).length === 0) continue;
        const belowHalf = n * 2 <= starting;
        const bonus = (belowHalf ? 2 : 1) * n;
        const s = 1.0 + bonus * 0.35;
        if (s > bestScore) {
          bestScore = s;
          best = { unit_id: uid, unit_name: dn(unit, uid), score: s, reason: `+${bonus} melee attacks (${belowHalf ? 'below half' : 'below strength'})` };
        }
      }
      return best;
    }
    case 'UNBRIDLED CARNAGE': {
      if (phaseName !== 'fight') return {};
      let best: Dict = {};
      let bestScore = 0.0;
      for (const uid of Object.keys(friendly)) {
        const unit = friendly[uid] as Dict;
        const n = getAliveModels(unit).length;
        if (n === 0 || truthy(get(flags(unit), 'fought_this_phase', false))) continue;
        if (getEngagingEnemyUnits(unit, uid, enemies).length === 0) continue;
        const s = 0.5 + n * 0.3;
        if (s > bestScore) {
          bestScore = s;
          best = { unit_id: uid, unit_name: dn(unit, uid), score: s, reason: `crit on 5+ across ${n} models' melee attacks` };
        }
      }
      return best;
    }
    case 'MULTIPOTENTIALITY': {
      if (phaseName !== 'movement') return {};
      for (const uid of Object.keys(friendly)) {
        const unit = friendly[uid] as Dict;
        if (!truthy(get(flags(unit), 'fell_back', false))) continue;
        if (getAliveModels(unit).length === 0) continue;
        const s = 1.5 + estimateUnitRangedStrength(unit) * 0.2;
        return { unit_id: uid, unit_name: dn(unit, uid), score: s, reason: 'fell back but can still shoot/charge' };
      }
      return {};
    }
    case 'GILDED CHAMPION': {
      if (battleRound >= 5 || isEmpty(enemies)) return {};
      for (const uid of Object.keys(friendly)) {
        const unit = friendly[uid] as Dict;
        if (getAliveModels(unit).length === 0) continue;
        if (!kws(unit).includes('CHARACTER')) continue;
        // UnitAbilityManager.get_used_once_per_battle_abilities(uid): the ledger lives in the engine state (src/abilities/unit.ts).
        const spent = getUsedOncePerBattleAbilities(c.gameState.state, uid);
        if (spent.length === 0) continue;
        if (!usable(c, player, strat, uid)) continue;
        return { unit_id: uid, unit_name: dn(unit, uid), score: battleRound <= 3 ? 2.4 : 2.0, reason: `restores spent '${str(spent[0])}' for one more use` };
      }
      return {};
    }
    case 'VIGILANCE ETERNAL': {
      if (phaseName !== 'movement' || battleRound < 2) return {};
      const objectives = getObjectives(snapshot);
      for (const uid of Object.keys(friendly)) {
        const unit = friendly[uid] as Dict;
        if (getAliveModels(unit).length === 0) continue;
        if (!kws(unit).includes('BATTLELINE')) continue;
        if (truthy(get(flags(unit), 'moved', false))) continue;
        if (getUnitCentroid(unit) === null) continue;
        for (const op of objectives) {
          if (unitHasModelInControlRange(c, unit, op)) {
            const enemyOc = getOcAtPosition(c, op, get(snapshot, 'units', {}) as Dict, player, false);
            if (enemyOc === 0) return { unit_id: uid, unit_name: dn(unit, uid), score: 2.2, reason: 'locks the objective so the holder can push out' };
          }
        }
      }
      return {};
    }
  }
  return {};
}

/** evaluate_proactive_faction_stratagems(snapshot, player, phase_name) -> USE_STRATAGEM action or {} */
export function evaluateProactiveFactionStratagems(c: AiContext, snapshot: Dict, player: number, phaseName: string): Dict {
  const strats = c.stratagems.getImplementedFactionStratagemsForPlayer(player) as Dict[];
  if (strats.length === 0) return {};
  const friendly = getUnitsForPlayer(snapshot, player) as Dict;
  const enemies = getEnemyUnits(snapshot, player) as Dict;
  const battleRound = gdInt(get(get(snapshot, 'meta', {}), 'battle_round', get(snapshot, 'battle_round', 1)));
  const cp = getPlayerCpFromSnapshot(snapshot, player);
  let best: Dict = {};
  let bestScore = 0.0;
  const considered: string[] = [];
  const scored: Dict[] = [];
  for (const strat of strats) {
    const timing = get(strat, 'timing', {});
    if (!isEmpty(get(timing, 'windows', []))) continue;
    const name = String(get(strat, 'name', '')).replaceAll('’', "'").toUpperCase();
    const sp = String(get(timing, 'phase', ''));
    if (sp !== 'any' && sp !== phaseName && !sp.split('_or_').includes(phaseName)) continue;
    const cost = gdInt(get(strat, 'cp_cost', 1));
    if (cp < cost) continue;
    const pick = scoreFactionStratagemUse(c, name, strat, snapshot, player, phaseName, friendly, enemies, battleRound);
    if (isEmpty(pick)) continue;
    considered.push(gdFormat('%s on %s: %.1f', [name, get(pick, 'unit_name', '?'), get(pick, 'score', 0.0)]));
    const ok = usable(c, player, strat, String(get(pick, 'unit_id', '')));
    scored.push({ description: `${String(get(strat, 'name', name))} on ${String(get(pick, 'unit_name', '?'))} — ${String(get(pick, 'reason', ''))}${ok ? '' : ' (not usable right now)'}`,
      score: gdFloat(get(pick, 'score', 0.0)), key: `${String(get(strat, 'id', ''))}|${String(get(pick, 'unit_id', ''))}`,
      score_breakdown: { stratagem_value: gdFloat(get(pick, 'score', 0.0)), cp_cost: cost }, eligible: ok });
    if (gdFloat(get(pick, 'score', 0.0)) > bestScore && ok) {
      bestScore = gdFloat(get(pick, 'score', 0.0));
      best = { strat, unit_id: get(pick, 'unit_id', ''), unit_name: get(pick, 'unit_name', ''), reason: get(pick, 'reason', ''), context: get(pick, 'context', {}) };
    }
  }
  let threshold = 2.0;
  if (cp <= gdInt(get(get(best, 'strat', {}), 'cp_cost', 1))) threshold = 3.0;
  if (scored.length > 0) {
    const use = !isEmpty(best) && bestScore >= threshold;
    for (const pc of scored) (pc.score_breakdown as Dict).use_threshold = threshold;
    scored.push({ description: 'Hold (save the CP)', score: threshold, key: 'hold', score_breakdown: { use_threshold: threshold, cp_available: cp } });
    recordChoice(c.mem, 'proactive_stratagem', String(get(best, 'unit_id', '')), `${phaseName} phase stratagems`, scored,
      use ? `${String(get(get(best, 'strat', {}), 'id', ''))}|${String(get(best, 'unit_id', ''))}` : 'hold', { phase: phaseName, cp });
  }
  if (!isEmpty(best) && bestScore >= threshold) {
    const strat = best.strat as Dict;
    for (const s of considered) addThinkingStep(c.mem, `  weighed ${s}`);
    addThinkingStep(c.mem, gdFormat('Using %s on %s — %s (score %.1f, %d CP)', [get(strat, 'name', '?'), best.unit_name, best.reason, bestScore, gdInt(get(strat, 'cp_cost', 1))]));
    const action: Dict = { type: 'USE_STRATAGEM', stratagem_id: get(strat, 'id', ''), target_unit_id: best.unit_id, cp_cost: gdInt(get(strat, 'cp_cost', 1)),
      _ai_description: `AI uses ${String(get(strat, 'name', '?'))} on ${String(best.unit_name)} (${String(best.reason)})` };
    if (!isEmpty(best.context)) action.context = best.context;
    return action;
  }
  if (considered.length > 0) {
    for (const s of considered) addThinkingStep(c.mem, `  weighed ${s}`);
    addThinkingStep(c.mem, gdFormat('Holding faction stratagems this phase: best %.1f < %.1f threshold (CP: %d)', [bestScore, threshold, cp]));
  }
  return {};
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
