// End-of-turn secondary scoring and the 11e score-or-hold choice
// (SecondaryMissionManager.gd:653-837), plus evaluate_mission_progress
// (SMM:2667-2743, the panel's read-only progress data).
//
// 11e Event Companion, End of Turn: "if you met the conditions on one or more
// Secondary Missions, you CAN gain the VP specified on that card." A human
// Tactical player gets an offer (pending_score_vp / score_held on the card
// itself, so it rides the dump), resolved at End Turn; undecided cards score.

import type { EngineContext, State } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { arrOf, dictOf, gdIntOf, gdStr, get, truthy } from '../util.ts';
import type { Dict } from '../util.ts';
import { TIMING_END_OF_EITHER_TURN, TIMING_END_OF_OPPONENT_TURN, TIMING_END_OF_YOUR_TURN, TIMING_WHILE_ACTIVE } from './cards.ts';
import { evaluateConditionValue, evaluateMissionConditions } from './conditions.ts';
import type { SmmView } from './conditions.ts';
import { activePlayer, battleRound } from './deck.ts';
import { MAX_FIXED_MISSION_VP, secondaryState, withSmm } from './state.ts';
import type { ActiveMission, SmmWork } from './state.ts';
import { awardSecondaryVp, discardAchievedMissions } from './vp.ts';

/** A scored card: what score_secondary_missions_for_player / resolve_pending_secondary_scores return. */
export interface SecondaryScoreResult {
  mission_id: string;
  mission_name: string;
  vp_earned: number;
}

/** An offer of offer_secondary_scoring_choices. */
export interface SecondaryScoreOffer {
  mission_id: string;
  mission_name: string;
  vp: number;
}

/** A card awaiting a score/hold decision (get_pending_secondary_scores). */
export interface PendingSecondaryScore {
  mission_id: string;
  mission_name: string;
  vp: number;
  held: boolean;
}

/**
 * SMM._collect_scorable_missions (SMM:677-731): active cards met right now with
 * the VP each would award (live references), walking the hand from the LAST
 * card to the first as Godot does. Awards nothing.
 */
export function collectScorableMissions(w: SmmWork, player: number, finalTurn = false): Array<{ mission: ActiveMission; vp: number }> {
  const st = w.ps(player);
  const candidates: Array<{ mission: ActiveMission; vp: number }> = [];
  const active = activePlayer(w.state);
  const br = battleRound(w.state);
  for (let i = st.active.length - 1; i >= 0; i--) {
    const mission = st.active[i];
    if (truthy(get(mission, 'pending_interaction', false))) continue;
    const scoring = dictOf(mission.scoring);
    const when = get<unknown>(scoring, 'when', '');
    let shouldScore = false;
    switch (when) {
      case TIMING_END_OF_YOUR_TURN:
        shouldScore = active === player;
        break;
      case TIMING_END_OF_EITHER_TURN:
        shouldScore = true;
        break;
      case TIMING_END_OF_OPPONENT_TURN:
        shouldScore = active !== player;
        if (finalTurn && active === player && truthy(get(scoring, 'final_round_clause', false))) {
          shouldScore = true;
          w.log(`[FINAL-ROUND] P${player} '${String(get(mission, 'name', '?'))}' scores at end of the final battle round`);
        }
        break;
      case TIMING_WHILE_ACTIVE:
        shouldScore = false;
        break;
    }
    if (!shouldScore) continue;
    if (br < Number(get(scoring, 'min_round', 1))) continue;
    let vpEarned = evaluateMissionConditions(w, player, mission);
    if (vpEarned > 0) {
      if ((st.mode ?? 'tactical') === 'fixed') {
        const remaining = MAX_FIXED_MISSION_VP - gdIntOf(mission.vp_scored);
        if (remaining <= 0) {
          w.log(`Player ${player} fixed mission ${mission.name} already at ${MAX_FIXED_MISSION_VP}VP cap`);
          continue;
        }
        vpEarned = Math.min(vpEarned, remaining);
      }
      candidates.push({ mission, vp: vpEarned });
    }
  }
  return candidates;
}

/** SMM._award_mission_vp (SMM:733-752): award within the caps, mark achieved (tactical). null = Godot's {}. */
export function awardMissionVp(w: SmmWork, player: number, mission: ActiveMission, vpEarned: number): SecondaryScoreResult | null {
  const st = w.ps(player);
  const actual = awardSecondaryVp(w, player, vpEarned, mission.id);
  if (actual <= 0) return null;
  mission.vp_scored = gdIntOf(mission.vp_scored) + actual;
  mission.vp_scored_this_turn = gdIntOf(get(mission, 'vp_scored_this_turn', 0)) + actual;
  if ((st.mode ?? 'tactical') !== 'fixed') mission.achieved = true;
  w.emit({ type: 'victory_points_scored', player, points: actual, reason: 'secondary', missionId: mission.id });
  w.emit({ type: 'secondary_mission', player, change: 'achieved', missionId: mission.id, vp: actual });
  w.log(`Player ${player} scored ${actual} VP from ${mission.name}`);
  return { mission_id: mission.id, mission_name: mission.name, vp_earned: actual };
}

/**
 * SMM.score_secondary_missions_for_player (SMM:653-675): score every met card
 * now, then (tactical) discard the achieved ones. finalTurn: the game's last
 * turn is ending, so final_round_clause cards also score for the active player.
 */
export function scoreSecondaryMissionsForPlayer(w: SmmWork, player: number, finalTurn = false): SecondaryScoreResult[] {
  const st = w.ps(player);
  const results: SecondaryScoreResult[] = [];
  for (const c of collectScorableMissions(w, player, finalTurn)) {
    const r = awardMissionVp(w, player, c.mission, gdIntOf(c.vp));
    if (r !== null) results.push(r);
  }
  if ((st.mode ?? 'tactical') !== 'fixed') discardAchievedMissions(w, player);
  return results;
}

export function scoreSecondaryMissionsForPlayerTx(ctx: EngineContext, state: State, tx: Tx, player: number, finalTurn = false): SecondaryScoreResult[] {
  return withSmm(ctx, state, tx, (w) => scoreSecondaryMissionsForPlayer(w, player, finalTurn));
}

/** SMM.offer_secondary_scoring_choices (SMM:768-781): mark the met cards pending without awarding them. */
export function offerSecondaryScoringChoices(w: SmmWork, player: number, finalTurn = false): SecondaryScoreOffer[] {
  clearPendingSecondaryScores(w, player);
  const offers: SecondaryScoreOffer[] = [];
  for (const c of collectScorableMissions(w, player, finalTurn)) {
    const mission = c.mission;
    const vp = gdIntOf(c.vp);
    mission.pending_score_vp = vp;
    mission.score_held = false;
    offers.push({ mission_id: mission.id, mission_name: mission.name, vp });
    w.log(`[SCORE-OR-HOLD] P${player} '${mission.name}' can score ${vp} VP — awaiting player choice`);
  }
  return offers;
}

export function offerSecondaryScoringChoicesTx(ctx: EngineContext, state: State, tx: Tx, player: number, finalTurn = false): SecondaryScoreOffer[] {
  return withSmm(ctx, state, tx, (w) => offerSecondaryScoringChoices(w, player, finalTurn));
}

/** SMM.get_pending_secondary_scores (SMM:783-797). */
export function getPendingSecondaryScores(state: Dict, player: number): PendingSecondaryScore[] {
  const ps = dictOf(secondaryState(state).player_state);
  const out: PendingSecondaryScore[] = [];
  if (!Object.hasOwn(ps, String(player))) return out;
  for (const m of arrOf(get(dictOf(ps[String(player)]), 'active', []))) {
    if (gdIntOf(get(m, 'pending_score_vp', 0)) > 0) {
      out.push({
        mission_id: String(get(m, 'id', '')),
        mission_name: String(get(m, 'name', '')),
        vp: gdIntOf(get(m, 'pending_score_vp', 0)),
        held: truthy(get(m, 'score_held', false)),
      });
    }
  }
  return out;
}

/** SMM.set_secondary_score_held (SMM:799-808): hold or release a pending card. */
export function setSecondaryScoreHeld(
  w: SmmWork,
  player: number,
  missionId: string,
  hold: boolean,
): { success: true; mission_name: string; vp: number; held: boolean } | { success: false; error: string } {
  for (const m of w.ps(player).active) {
    if (get<unknown>(m, 'id', '') === missionId && gdIntOf(get(m, 'pending_score_vp', 0)) > 0) {
      m.score_held = hold;
      w.log(`[SCORE-OR-HOLD] P${player} ${hold ? 'HOLDS' : 'will SCORE'} '${m.name}' (${gdIntOf(m.pending_score_vp)} VP)`);
      return { success: true, mission_name: m.name, vp: gdIntOf(m.pending_score_vp), held: hold };
    }
  }
  return { success: false, error: `${missionId} has no score pending` };
}

export function setSecondaryScoreHeldTx(ctx: EngineContext, state: State, tx: Tx, player: number, missionId: string, hold: boolean): ReturnType<typeof setSecondaryScoreHeld> {
  return withSmm(ctx, state, tx, (w) => setSecondaryScoreHeld(w, player, missionId, hold));
}

/**
 * SMM.resolve_pending_secondary_scores (SMM:810-829): award every pending card
 * not held, clear the offer, discard the achieved cards (tactical). Held cards
 * stay active.
 */
export function resolvePendingSecondaryScores(w: SmmWork, player: number): SecondaryScoreResult[] {
  const st = w.ps(player);
  const results: SecondaryScoreResult[] = [];
  for (const m of st.active) {
    const vp = gdIntOf(get(m, 'pending_score_vp', 0));
    if (vp <= 0) continue;
    if (truthy(get(m, 'score_held', false))) {
      w.log(`[SCORE-OR-HOLD] P${player} held '${m.name}' — ${vp} VP not scored, card stays active`);
      continue;
    }
    const r = awardMissionVp(w, player, m, vp);
    if (r !== null) results.push(r);
  }
  clearPendingSecondaryScores(w, player);
  if ((st.mode ?? 'tactical') !== 'fixed') discardAchievedMissions(w, player);
  return results;
}

export function resolvePendingSecondaryScoresTx(ctx: EngineContext, state: State, tx: Tx, player: number): SecondaryScoreResult[] {
  return withSmm(ctx, state, tx, (w) => resolvePendingSecondaryScores(w, player));
}

/** SMM.clear_pending_secondary_scores (SMM:831-836). */
export function clearPendingSecondaryScores(w: SmmWork, player: number): void {
  if (!Object.hasOwn(w.d.player_state, String(player))) return;
  for (const m of w.ps(player).active) {
    delete m.pending_score_vp;
    delete m.score_held;
  }
}

export function clearPendingSecondaryScoresTx(ctx: EngineContext, state: State, tx: Tx, player: number): void {
  withSmm(ctx, state, tx, (w) => clearPendingSecondaryScores(w, player));
}

// ============================================================== progress (panel data)

/** One condition row of evaluate_mission_progress. `description` (SMM._humanize_condition, UI text) is not ported. */
export interface ConditionProgress {
  check: unknown;
  vp: unknown;
  met: boolean;
  value: number;
}

export interface MissionProgress {
  mission_id: unknown;
  mission_name: unknown;
  vp_scored: unknown;
  conditions: ConditionProgress[];
  best_vp_available: number;
  pending_interaction: boolean;
}

/**
 * SMM.evaluate_mission_progress (SMM:2667-2743): every active card's
 * conditions evaluated without scoring (mode-filtered only: no timing,
 * min_round or tactical clip, as Godot). Read-only; `log` receives the
 * checkers' debug lines (Godot prints them), dropped by default.
 */
export function evaluateMissionProgress(state: Dict, player: number, log: (message: string) => void = () => {}): MissionProgress[] {
  const d = secondaryState(state);
  const view: SmmView = {
    state,
    d,
    log: (m: string) => log(`SecondaryMissionManager: ${m}`),
    warn: (m: string) => log(`SecondaryMissionManager: WARNING ${m}`),
  };
  const st = dictOf(d.player_state[String(player)]);
  const out: MissionProgress[] = [];
  for (const raw of arrOf(get(st, 'active', []))) {
    const mission = dictOf(raw);
    if (truthy(get(mission, 'pending_interaction', false))) {
      out.push({ mission_id: mission.id, mission_name: get(mission, 'name', 'Unknown'), vp_scored: get(mission, 'vp_scored', 0), conditions: [], best_vp_available: 0, pending_interaction: true });
      continue;
    }
    const scoring = dictOf(get(mission, 'scoring', {}));
    const mode = String(get(st, 'mode', 'tactical'));
    const rows: ConditionProgress[] = [];
    let bestExclusive = 0;
    let cumulativeTotal = 0;
    for (const c of arrOf(get(scoring, 'conditions', []))) {
      const condition = dictOf(c);
      const condMode = gdStr(get(condition, 'mode', ''));
      if (condMode !== '' && condMode !== mode) continue;
      const value = evaluateConditionValue(view, player, condition, mission);
      rows.push({ check: get(condition, 'check', ''), vp: get(condition, 'vp', 0), met: value > 0, value });
      if (truthy(get(condition, 'cumulative', false))) cumulativeTotal += value;
      else if (value > bestExclusive) bestExclusive = value;
    }
    out.push({
      mission_id: mission.id,
      mission_name: get(mission, 'name', 'Unknown'),
      vp_scored: get(mission, 'vp_scored', 0),
      conditions: rows,
      best_vp_available: bestExclusive + cumulativeTotal,
      pending_interaction: false,
    });
  }
  return out;
}
