// Shooting-phase stratagem use (AIDecisionMaker.gd): GRENADE / EXPLOSIVES
// (evaluate_grenade_usage :25847, _estimate_unit_ranged_strength,
// _score_grenade_target) and the proactive faction stratagem pass
// (evaluate_proactive_faction_stratagems :26321). The engine is the authority
// for eligibility (StratagemManager.get_grenade_eligible_units,
// can_use_stratagem); the AI only ranks the legal options.

import { gdFormat, str } from '@w40k/engine/compat';
import { NotPortedError, type AiContext } from '../context.ts';
import { addThinkingStep, recordChoice } from '../records.ts';
import { gdFloat, gdInt, get, isEmpty, truthy, type Dict } from '../gd.ts';
import { getEnemyUnits, getUnitsForPlayer } from '../util.ts';
import { getAliveModels, getTargetWoundsPerModel, parseAverageDamage } from './damage.ts';

/** _get_player_cp_from_snapshot */
export function getPlayerCpFromSnapshot(snapshot: Dict, player: number): number {
  const players = get(snapshot, 'players', {});
  const pd = get(players, String(player), get(players, String(player), {}));
  return gdInt(get(pd, 'cp', 0));
}

/** _estimate_unit_ranged_strength: rough expected output (BS from "bs", 50% wound, 50% save). */
export function estimateUnitRangedStrength(unit: Dict): number {
  let total = 0.0;
  const n = getAliveModels(unit).length;
  if (n === 0) return 0.0;
  for (const w of get(get(unit, 'meta', {}), 'weapons', []) as Dict[]) {
    if (str(get(w, 'type', '')).toLowerCase() !== 'ranged') continue;
    const attacks = parseAverageDamage(str(get(w, 'attacks', '1')));
    const avg = parseAverageDamage(str(get(w, 'damage', '1')));
    const bsStr = str(get(w, 'bs', '4+'));
    const bs = bsStr.includes('+') ? gdInt(bsStr.split('+').join('')) : 4;
    const hit = Math.max(0.0, (7.0 - bs) / 6.0);
    total += attacks * hit * 0.5 * 0.5 * avg * n;
  }
  return total;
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

/** _faction_stratagem_usable: StratagemManager.can_use_stratagem(player, id, target).can_use. */
function factionStratagemUsable(c: AiContext, player: number, strat: Dict, targetUnitId: string): boolean {
  return truthy(get(c.stratagems.canUseStratagem(player, str(get(strat, 'id', '')), targetUnitId), 'can_use', false));
}

/**
 * _score_faction_stratagem_use: the named per-stratagem heuristics of the
 * shipped detachments (Orks / Custodes / Space Marines, ~340 lines of
 * AIDecisionMaker.gd:26415-26750) plus the codex panel handlers. Codex
 * territory, not reached by the codex-free games (they have no implemented
 * faction stratagems): stops with a named NotPortedError until ported.
 */
export function scoreFactionStratagemUse(_c: AiContext, stratName: string, _strat: Dict): Dict {
  throw new NotPortedError('U (codex / faction & unit abilities)', `AIDecisionMaker._score_faction_stratagem_use (${stratName}) — AI1 shooting slice: faction stratagem heuristics not ported yet`);
}

/** evaluate_proactive_faction_stratagems(snapshot, player, phase_name) -> USE_STRATAGEM action or {}. */
export function evaluateProactiveFactionStratagems(c: AiContext, snapshot: Dict, player: number, phaseName: string): Dict {
  const m = c.mem;
  const strats = c.stratagems.getImplementedFactionStratagemsForPlayer(player) as Dict[];
  if (strats.length === 0) return {};
  getUnitsForPlayer(snapshot, player);
  getEnemyUnits(snapshot, player);
  const cp = getPlayerCpFromSnapshot(snapshot, player);
  let best: Dict = {};
  let bestScore = 0.0;
  const considered: string[] = [];
  const scored: Dict[] = [];
  for (const strat of strats) {
    if (!isEmpty(get(get(strat, 'timing', {}), 'windows', []))) continue;
    const name = str(get(strat, 'name', '')).split('’').join("'").toUpperCase();
    const sphase = str(get(get(strat, 'timing', {}), 'phase', ''));
    if (sphase !== 'any' && sphase !== phaseName && !sphase.split('_or_').includes(phaseName)) continue;
    const cost = gdInt(get(strat, 'cp_cost', 1));
    if (cp < cost) continue;
    const pick = scoreFactionStratagemUse(c, name, strat);
    if (isEmpty(pick)) continue;
    considered.push(gdFormat('%s on %s: %.1f', [name, get(pick, 'unit_name', '?'), get(pick, 'score', 0.0)]));
    const usable = factionStratagemUsable(c, player, strat, str(get(pick, 'unit_id', '')));
    scored.push({
      description: `${str(get(strat, 'name', name))} on ${str(get(pick, 'unit_name', '?'))} — ${str(get(pick, 'reason', ''))}${usable ? '' : ' (not usable right now)'}`,
      score: gdFloat(get(pick, 'score', 0.0)),
      key: `${str(get(strat, 'id', ''))}|${str(get(pick, 'unit_id', ''))}`,
      score_breakdown: { stratagem_value: gdFloat(get(pick, 'score', 0.0)), cp_cost: cost },
      eligible: usable,
    });
    if (gdFloat(get(pick, 'score', 0.0)) > bestScore && usable) {
      bestScore = gdFloat(get(pick, 'score', 0.0));
      best = { strat, unit_id: get(pick, 'unit_id', ''), unit_name: get(pick, 'unit_name', ''), reason: get(pick, 'reason', ''), context: get(pick, 'context', {}) };
    }
  }
  const threshold = cp <= gdInt(get(get(best, 'strat', {}), 'cp_cost', 1)) ? 3.0 : 2.0;
  if (scored.length > 0) {
    const use = !isEmpty(best) && bestScore >= threshold;
    for (const pc of scored) (pc.score_breakdown as Dict).use_threshold = threshold;
    scored.push({ description: 'Hold (save the CP)', score: threshold, key: 'hold', score_breakdown: { use_threshold: threshold, cp_available: cp } });
    recordChoice(m, 'proactive_stratagem', str(get(best, 'unit_id', '')), `${phaseName} phase stratagems`, scored,
      use ? `${str(get(get(best, 'strat', {}), 'id', ''))}|${str(get(best, 'unit_id', ''))}` : 'hold', { phase: phaseName, cp });
  }
  if (!isEmpty(best) && bestScore >= threshold) {
    const strat = best.strat as Dict;
    for (const s of considered) addThinkingStep(m, `  weighed ${s}`);
    addThinkingStep(m, gdFormat('Using %s on %s — %s (score %.1f, %d CP)', [get(strat, 'name', '?'), best.unit_name, best.reason, bestScore, gdInt(get(strat, 'cp_cost', 1))]));
    const action: Dict = {
      type: 'USE_STRATAGEM',
      stratagem_id: get(strat, 'id', ''),
      target_unit_id: best.unit_id,
      cp_cost: gdInt(get(strat, 'cp_cost', 1)),
      _ai_description: `AI uses ${str(get(strat, 'name', '?'))} on ${str(best.unit_name)} (${str(best.reason)})`,
    };
    if (!isEmpty(best.context)) action.context = best.context;
    return action;
  }
  if (considered.length > 0) {
    for (const s of considered) addThinkingStep(m, `  weighed ${s}`);
    addThinkingStep(m, gdFormat('Holding faction stratagems this phase: best %.1f < %.1f threshold (CP: %d)', [bestScore, threshold, cp]));
  }
  return {};
}
