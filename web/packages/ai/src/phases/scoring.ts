// Scoring phase decider (AIDecisionMaker._decide_scoring, AIDecisionMaker.gd:22601-22845) — AI4.
// Order of the gates, as in Godot: the mandatory 11e 03.03 coherency removal,
// Acrobatic Escape vanish, the end-of-turn Strategic Reserves redeploy
// verdict, the 11e score-or-hold advice on pending Tactical cards, then the
// T7-47 discard of the least achievable secondary for +1 CP, else END_SCORING.
// SecondaryMissionManager is c.secondaries; the achievability assessors and the
// redeploy verdict live in src/eval/missions.ts.

import { gdFormat, str } from '@w40k/engine/compat';
import { Phase } from '@w40k/engine/state';
import type { AiContext } from '../context.ts';
import type { PhasePlugin } from '../driver/interfaces.ts';
import { gdEq, gdInt, get, truthy, type Dict } from '../gd.ts';
import { addThinkingStep, recordChoice } from '../records.ts';
import { evaluateEndTurnRedeploy, evaluateMissionAchievability } from '../eval/missions.ts';
import { dn } from '../util.ts';

/** SecondaryMissionData.TIMING_END_OF_EITHER_TURN (scripts/data/SecondaryMissionData.gd:16) */
const TIMING_END_OF_EITHER_TURN = 'end_of_either_turn';

/** _decide_scoring(snapshot, available_actions, player) */
export function decideScoring(c: AiContext, snapshot: Dict, available: readonly Dict[], player: number): Dict {
  const actionTypesMap = new Map<unknown, Dict[]>();
  for (const action of available) {
    const t = get(action, 'type', '');
    if (!actionTypesMap.has(t)) actionTypesMap.set(t, []);
    actionTypesMap.get(t)!.push(action);
  }
  const units = get(snapshot, 'units', {});

  // 11e 03.03: out-of-coherency model removal is a MANDATORY gate.
  if (actionTypesMap.has('REMOVE_MODEL_FOR_COHERENCY')) {
    const rm = actionTypesMap.get('REMOVE_MODEL_FOR_COHERENCY')![0];
    const rmUnit = get(units, str(get(rm, 'unit_id', '')), {});
    const rmName = dn(rmUnit, get(rm, 'unit_id', ''));
    addThinkingStep(c.mem, gdFormat('%s is out of coherency — removing %s to satisfy 03.03 (mandatory)', [rmName, get(rm, 'model_id', '?')]));
    return {
      type: 'REMOVE_MODEL_FOR_COHERENCY',
      unit_id: get(rm, 'unit_id', ''),
      model_id: get(rm, 'model_id', ''),
      _ai_description: gdFormat('Remove %s from %s (out of coherency, 03.03)', [get(rm, 'model_id', '?'), rmName]),
    };
  }

  if (actionTypesMap.has('ACROBATIC_ESCAPE_VANISH')) {
    const aeAction = actionTypesMap.get('ACROBATIC_ESCAPE_VANISH')![0];
    const aeUnitId = get(aeAction, 'unit_id', '');
    c.log(gdFormat('AIDecisionMaker: [SCORING] Acrobatic Escape — vanishing %s', [aeUnitId]));
    return {
      type: 'ACROBATIC_ESCAPE_VANISH',
      unit_id: aeUnitId,
      player: get(aeAction, 'player', player),
      _ai_description: 'Acrobatic Escape: vanish from battlefield',
    };
  }

  if (actionTypesMap.has('END_TURN_REDEPLOY')) {
    // From Golden Light / Guerrilla Tactics: keep board presence unless the unit is out of position or about to die.
    const rdAction = actionTypesMap.get('END_TURN_REDEPLOY')![0];
    const rdUnitId = get(rdAction, 'unit_id', '');
    const rdUnit = get(units, str(rdUnitId), {}) as Dict;
    const rdName = dn(rdUnit, rdUnitId);
    const rdVerdict = evaluateEndTurnRedeploy(c, snapshot, rdUnit, str(rdUnitId), gdInt(get(rdAction, 'player', player)));
    addThinkingStep(c.mem, `${rdName}: ${rdVerdict.reason}`);
    if (rdVerdict.use) {
      c.log(gdFormat('AIDecisionMaker: [SCORING] End-of-turn redeploy — moving %s to reserves (%s)', [rdUnitId, rdVerdict.reason]));
      return {
        type: 'END_TURN_REDEPLOY',
        unit_id: rdUnitId,
        player: get(rdAction, 'player', player),
        _ai_description: `${rdName} redeploys to Strategic Reserves (${rdVerdict.reason})`,
      };
    }
    c.log(gdFormat('AIDecisionMaker: [SCORING] Declining end-of-turn redeploy for %s (%s)', [rdUnitId, rdVerdict.reason]));
    return {
      type: 'DECLINE_END_TURN_REDEPLOY',
      unit_id: rdUnitId,
      player: get(rdAction, 'player', player),
      _ai_description: `${rdName} stays on the battlefield (${rdVerdict.reason})`,
    };
  }

  // 11e score-or-hold: met Tactical cards sit as pending offers until End Turn.
  let pendingScores: Dict[] = [];
  const pendingById = new Map<string, Dict>();
  const scoreMgr = c.secondaries;
  if (typeof scoreMgr.getPendingSecondaryScores === 'function' && scoreMgr.isInitialized(player)) {
    pendingScores = scoreMgr.getPendingSecondaryScores(player);
  }
  const scoreMissions = (pendingScores.length > 0 ? scoreMgr.getActiveMissions(player) : []) as Dict[];
  for (const pending of pendingScores) {
    pendingById.set(str(get(pending, 'mission_id', '')), pending);
    const pId = str(get(pending, 'mission_id', ''));
    const pName = str(get(pending, 'mission_name', '?'));
    const pVp = gdInt(get(pending, 'vp', 0));
    const pHeld = truthy(get(pending, 'held', false));
    // Holding pays only when the card scores again at the end of the OPPONENT's turn for more.
    let laterVp = 0;
    for (const m of scoreMissions) {
      if (str(get(m, 'id', '')) !== pId) continue;
      const mScoring = get(m, 'scoring', {});
      if (str(get(mScoring, 'when', '')) === TIMING_END_OF_EITHER_TURN) {
        for (const cond of get(mScoring, 'conditions', []) as Dict[]) {
          if (str(get(cond, 'timing', '')) === 'opponent_turn') laterVp = Math.max(laterVp, gdInt(get(cond, 'vp', 0)));
        }
      }
    }
    const holdValue = laterVp * 0.7;
    const wantHold = holdValue > pVp;
    const holdScored: Dict[] = [
      { description: gdFormat("Score '%s' now (%d VP)", [pName, pVp]), score: pVp, key: 'score',
        score_breakdown: { vp_now: pVp } },
      { description: gdFormat("Hold '%s' (0 VP now, card stays active)", [pName]), score: holdValue, key: 'hold',
        score_breakdown: { vp_at_opponent_turn_end: laterVp, risk_discount: 0.7 } },
    ];
    recordChoice(c.mem, 'secondary_score', '', pName, holdScored, wantHold ? 'hold' : 'score',
      { phase: 'scoring', mission_id: pId, vp: pVp, currently_held: pHeld });
    if (wantHold) {
      addThinkingStep(c.mem, gdFormat("Secondary '%s' is MET for %d VP now, but holding it pays %d VP at the end of the opponent's turn — hold", [pName, pVp, laterVp]));
      c.log(gdFormat("AIDecisionMaker: [SCORING] Pending '%s' %d VP now vs %d later — recommending HOLD", [pName, pVp, laterVp]));
      if (!pHeld) {
        return {
          type: 'HOLD_SECONDARY',
          mission_id: pId,
          hold: true,
          player,
          _ai_description: gdFormat("Hold %s (worth %d VP at the end of the opponent's turn)", [pName, laterVp]),
        };
      }
      continue;
    }
    if (pHeld) {
      addThinkingStep(c.mem, gdFormat("Secondary '%s' is MET (%d VP) but currently held — score it now", [pName, pVp]));
      c.log(gdFormat("AIDecisionMaker: [SCORING] Pending '%s' (%d VP) is held — recommending SCORE", [pName, pVp]));
      return {
        type: 'HOLD_SECONDARY',
        mission_id: pId,
        hold: false,
        player,
        _ai_description: gdFormat('Score %s (%d VP)', [pName, pVp]),
      };
    }
    addThinkingStep(c.mem, gdFormat("Secondary '%s' is MET — End Turn scores it for %d VP", [pName, pVp]));
    c.log(gdFormat("AIDecisionMaker: [SCORING] Pending '%s' met for %d VP — will score at End Turn", [pName, pVp]));
  }
  let endTurnDesc = 'End Turn';
  if (pendingScores.length > 0) {
    const scoreBits: string[] = [];
    for (const pending of pendingScores) {
      if (truthy(get(pending, 'held', false))) continue;
      scoreBits.push(gdFormat('%s %d VP', [get(pending, 'mission_name', '?'), gdInt(get(pending, 'vp', 0))]));
    }
    if (scoreBits.length > 0) endTurnDesc = `End Turn — scores ${scoreBits.join(', ')}`;
  }

  // T7-47: discard an unachievable active secondary for +1 CP.
  const discardActions: Dict[] = [];
  for (const action of available) {
    if (get(action, 'type', null) === 'DISCARD_SECONDARY') discardActions.push(action);
  }
  if (discardActions.length === 0) {
    c.log('AIDecisionMaker: [SCORING] No secondary missions to evaluate, ending turn');
    return { type: 'END_SCORING', _ai_description: endTurnDesc };
  }

  const secondaryMgr = c.secondaries;
  if (!secondaryMgr.isInitialized(player)) {
    c.log('AIDecisionMaker: [SCORING] SecondaryMissionManager not available, ending turn');
    return { type: 'END_SCORING', _ai_description: endTurnDesc };
  }

  const activeMissions = secondaryMgr.getActiveMissions(player) as Dict[];
  const battleRound = get(get(snapshot, 'meta', {}), 'battle_round', 1) as number;
  const deckSize = secondaryMgr.getDeckSize(player);

  c.log(gdFormat('AIDecisionMaker: [SCORING] Evaluating %d active secondary missions (round %d, deck: %d cards)', [
    activeMissions.length, battleRound, deckSize]));

  let worstMissionIndex = -1;
  let worstMissionScore = Infinity;
  let worstMissionName: unknown = '';
  const secScored: Dict[] = [];

  for (let i = 0; i < activeMissions.length; i++) {
    const mission = activeMissions[i];
    const missionName = get(mission, 'name', 'Unknown');
    let score: number;
    if (pendingById.has(str(get(mission, 'id', '')))) {
      // Conditions met right now (manager's real check) — never a discard candidate.
      score = 1.0;
      c.log(gdFormat("AIDecisionMaker: [SCORING]   Mission '%s': MET this turn — achievability 1.0", [missionName]));
    } else {
      score = evaluateMissionAchievability(c, snapshot, mission, player, gdInt(battleRound)) // battle_round: int param;
      c.log(gdFormat("AIDecisionMaker: [SCORING]   Mission '%s': achievability score = %.1f", [missionName, score]));
      addThinkingStep(c.mem, gdFormat("Secondary '%s': achievability %.2f %s", [
        missionName, score,
        score >= 0.5 ? '— looks scoreable, keeping' : (score >= 0.2 ? '— difficult' : '— close to impossible')]));
    }
    // A6: record the discard candidate negated, so the record's best row is the option taken.
    secScored.push({ description: gdFormat("Discard '%s'", [missionName]),
      score: -score, key: String(i),
      score_breakdown: { achievability: score, discard_value: -score } });
    if (score < worstMissionScore) {
      worstMissionScore = score;
      worstMissionIndex = i;
      worstMissionName = missionName;
    }
  }

  let discardThreshold = 0.2;
  // Late game: be slightly more willing to keep missions.
  if (battleRound >= 4 && deckSize === 0) {
    discardThreshold = 0.1;
    c.log(gdFormat('AIDecisionMaker: [SCORING]   Late game with empty deck, lowering discard threshold to %.1f', [discardThreshold]));
  }

  const bonusCpGained = get(get(get(snapshot, 'players', {}), String(player), {}), 'bonus_cp_gained_this_round', 0) as number;
  const canGainCp = bonusCpGained < 1;
  if (!canGainCp) c.log('AIDecisionMaker: [SCORING]   Bonus CP cap reached — discard won\'t grant CP this round');

  if (secScored.length > 0) {
    secScored.push({ description: 'Keep every secondary', score: -discardThreshold,
      key: 'keep', score_breakdown: { discard_threshold: discardThreshold } });
    const secChoice = worstMissionIndex >= 0 && worstMissionScore < discardThreshold ? String(worstMissionIndex) : 'keep';
    recordChoice(c.mem, 'secondary_discard', '', 'secondaries', secScored, secChoice,
      { phase: 'scoring', round: battleRound, deck_size: deckSize, can_gain_cp: canGainCp });
  }
  if (worstMissionIndex >= 0 && worstMissionScore < discardThreshold) {
    for (const action of discardActions) {
      if (gdEq(get(action, 'mission_index', null), worstMissionIndex)) {
        const cpNote = canGainCp ? '+1 CP' : '+0 CP (cap reached)';
        addThinkingStep(c.mem, gdFormat("Discarding '%s': achievability %.2f < %.2f threshold — trading it for %s", [
          worstMissionName, worstMissionScore, discardThreshold, cpNote]));
        c.log(gdFormat("AIDecisionMaker: [SCORING] Discarding unachievable mission '%s' (score=%.1f) for %s", [
          worstMissionName, worstMissionScore, cpNote]));
        return {
          type: 'DISCARD_SECONDARY',
          mission_index: worstMissionIndex,
          _ai_description: gdFormat("Discard unachievable '%s' (%s)", [worstMissionName, cpNote]),
        };
      }
    }
  }

  if (worstMissionName !== '') {
    addThinkingStep(c.mem, gdFormat("Keeping all secondaries: worst '%s' at %.2f is still above the %.2f discard bar", [
      worstMissionName, worstMissionScore, discardThreshold]));
  }
  c.log(gdFormat("AIDecisionMaker: [SCORING] All missions are potentially achievable (worst: '%s' score=%.1f), ending turn", [
    worstMissionName !== '' ? worstMissionName : 'none', worstMissionScore]));
  return { type: 'END_SCORING', _ai_description: endTurnDesc };
}

export const scoringPlugin: PhasePlugin = {
  phase: Phase.SCORING,
  owner: 'AI4',
  decide: decideScoring,
};
