// phases/ScoringPhase.gd (checklist 2.16, non-codex): the end-of-turn phase.
//
//   enter    objective recheck, secondary scoring for the active player
//            (11e score-or-hold offer for a HUMAN tactical player, immediate
//            scoring for AI) and end-of-opponent-turn scoring for the other.
//   END_SCORING / END_TURN gates, in Godot's order:
//            03.03 coherency removal (human-owned units) → Acrobatic Escape
//            vanish → end-of-turn redeploy → 11e card-action prompt (human)
//            → score-or-hold resolution → End of Turn hooks → 11e EOT primary
//            → VP snapshot → game end, or flag resets + player switch (+ the
//            round advance and the Round-3 reserves destruction).
//
// Godot members live in state.phase_state.scoring (ScoringLocal, generated
// from the Godot fields), so a mid-scoring save keeps an open prompt (Godot
// loses it, port-inventory §5.2). Human-vs-AI branches read
// meta.game_config.player<p>_type (ScoringPhase._is_human_player_11e) and
// ctx.seats.isAi (AIPlayer.is_ai_player), never live autoload state.
// Scoring writes (VP, mission state) are diffs applied mid-action, where Godot
// mutated its managers; the turn switch is the action's result changes.

import type { Change } from '../../core/diff.ts';
import type { Action, EngineContext, PhaseHandler, ProcessResult, State, Validation } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { runTurnEndingHooks } from '../../core/hooks.ts';
import { firstTurnPlayer } from '../../core/queries.ts';
import { MAX_BATTLE_ROUNDS, Phase, UnitStatus } from '../../state/schema.ts';
import { checkAttachedUnitCoherency, oneGroup } from '../../rules/coherency.ts';
import { freeLeaders } from '../../rules/free-leaders.ts';
import { modelDistanceInches } from '../../rules/transports.ts';
import { attachedUnitComponentIds, attachedUnitTargetId } from '../../rules/attached.ts';
import { inEngagementRange } from '../../rules/movetypes/common.ts';
import { isOncePerBattleUsed, markOncePerBattleUsed } from '../../abilities/unit.ts';
import { applyObjectiveCheck } from '../../missions/hooks.ts';
import { countDestroyedUnitsThisRound } from '../../missions/kills.ts';
import * as sec from '../../missions/secondary/index.ts';
import * as pri from '../../missions/primary/index.ts';
import { withStratagemWindows } from '../../engine/windows/handler.ts';
import { SCORING_DEFAULT } from '../state.ts';
import type { ScoringLocal } from '../state.ts';
import { currentPlayer, local, setLocal, setupPhaseHandler } from '../base.ts';
import {
  destroyRemainingReserves,
  determineVpWinner,
  disembarkMarkerResetChanges,
  endedTurnFlagResetChanges,
  flagResetChanges,
} from './turn-end.ts';
import { owned } from '../../core/diff.ts';
import { cloneForState, cloneStructured } from '../../core/structured-clone.ts';
import { godotDefect, godotDefectOn } from '../../engine/defects.ts';
import { endOfGameBurnBonus } from '../../missions/primary/burn.ts';

type Dict = { [key: string]: any };
const SECTION = 'scoring';

export const SCORING_ACTIONS: readonly string[] = [
  'END_SCORING',
  'END_TURN',
  'REMOVE_MODEL_FOR_COHERENCY',
  'END_FIGHT',
  'DISCARD_SECONDARY',
  'HOLD_SECONDARY',
  'ACROBATIC_ESCAPE_VANISH',
  'DECLINE_ACROBATIC_ESCAPE_VANISH',
  'END_TURN_REDEPLOY',
  'DECLINE_END_TURN_REDEPLOY',
  'RESOLVE_CARD_ACTION',
  'SKIP_CARD_ACTION',
];

/** ScoringPhase.END_TURN_REDEPLOY_ABILITIES */
export const END_TURN_REDEPLOY_ABILITIES: ReadonlyArray<{ ability_name: string; distance_check: number; once_per_battle: boolean }> = [
  { ability_name: 'From Golden Light', distance_check: 1.0, once_per_battle: true },
  { ability_name: 'Guerrilla Tactics', distance_check: 1.0, once_per_battle: true },
  { ability_name: 'Webway Shunt Generator', distance_check: 1.0, once_per_battle: true },
  { ability_name: 'Teleportation Matrix', distance_check: 1.0, once_per_battle: true },
];

const sl = (state: State): ScoringLocal => ({ ...SCORING_DEFAULT, ...local<Partial<ScoringLocal>>(state, SECTION) });
const set = (tx: Tx, field: keyof ScoringLocal, value: unknown): void => tx.apply('mid_action', [setLocal(SECTION, field, owned(cloneForState(value)))]);
const opponentOf = (p: number): number => (p === 1 ? 2 : 1);
const battleRound = (state: State): number => Number(state.meta?.battle_round ?? 1);

/** GameState.is_last_turn_of_round(player). */
export function isLastTurnOfRound(state: State, player: number): boolean {
  return player !== firstTurnPlayer(state);
}

/** ScoringPhase._is_human_player_11e: meta.game_config.player<p>_type, HUMAN by default. */
export function isHumanPlayer11e(state: State, player: number): boolean {
  const gc = (state.meta?.game_config ?? {}) as Dict;
  return String(gc[`player${player}_type`] ?? 'HUMAN').toUpperCase() === 'HUMAN';
}

function alive(m: Dict): boolean {
  const a = m.alive ?? true;
  return !(a === false || a === 0 || a === null);
}

function hasAbility(unit: Dict, name: string): boolean {
  for (const a of (unit.meta?.abilities ?? []) as unknown[]) {
    if (a !== null && typeof a === 'object' && !Array.isArray(a) && (a as Dict).name === name) return true;
    if (typeof a === 'string' && a === name) return true;
  }
  return false;
}

// ── enter ───────────────────────────────────────────────────────────────

function onEnter(ctx: EngineContext, state: State, tx: Tx): void {
  const player = currentPlayer(state);
  ctx.logger.info(`ScoringPhase: Entering scoring phase for player ${player}`);
  ctx.logger.info(`ScoringPhase: Current battle round ${battleRound(state)}`);
  applyObjectiveCheck(ctx, state, tx, 'phase_enter');
  // T7-57 AIPlayer.record_ai_objectives: AI performance stats only (no game state) — not engine.
  const results: Dict[] = [];
  if (sec.isInitialized(state, player)) {
    const isFinalTurn = isLastTurnOfRound(state, player) && battleRound(state) >= MAX_BATTLE_ROUNDS;
    if (sec.getMode(state, player) === 'tactical' && isHumanPlayer11e(state, player)) {
      const offers = sec.offerSecondaryScoringChoicesTx(ctx, state, tx, player, isFinalTurn);
      for (const o of offers) ctx.logger.info(`ScoringPhase: P${player} may score ${o.mission_name} for ${o.vp} VP — Score or Hold (decided at End Turn)`);
    } else {
      results.push(...sec.scoreSecondaryMissionsForPlayerTx(ctx, state, tx, player, isFinalTurn));
    }
    for (const r of results) ctx.logger.info(`  - ${r.mission_name}: ${r.vp_earned} VP`);
    const opponent = opponentOf(player);
    if (sec.isInitialized(state, opponent)) {
      for (const r of sec.scoreSecondaryMissionsForPlayerTx(ctx, state, tx, opponent)) ctx.logger.info(`  - P${opponent} ${r.mission_name}: ${r.vp_earned} VP (end of opponent turn)`);
    }
  }
  if (results.length > 0) set(tx, '_secondary_results', results);
}

// ── available actions (AI / UI) ─────────────────────────────────────────

/** ScoringPhase.get_available_actions. */
export function scoringAvailableActions(ctx: EngineContext, state: State): Dict[] {
  const s = sl(state);
  const player = currentPlayer(state);
  const out: Dict[] = [];
  if (s._awaiting_coherency_removal && s._coherency_removal_pending.length > 0) {
    for (const e of s._coherency_removal_pending as Dict[]) {
      if (!ctx.seats.isAi(Math.trunc(Number(e.player)))) continue;
      for (const mid of e.offenders) out.push({ type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: e.unit_id, model_id: mid, description: `Remove ${mid} (${e.unit_name}) — unit out of coherency (03.03)`, player: e.player });
    }
    return out;
  }
  if (s._awaiting_acrobatic_escape_vanish && s._acrobatic_escape_vanish_pending.length > 0) {
    const u = s._acrobatic_escape_vanish_pending[0] as Dict;
    if (ctx.seats.isAi(u.player)) {
      out.push({ type: 'ACROBATIC_ESCAPE_VANISH', unit_id: u.unit_id, description: `Acrobatic Escape: Remove ${u.unit_name} from battlefield`, player: u.player });
      out.push({ type: 'DECLINE_ACROBATIC_ESCAPE_VANISH', unit_id: u.unit_id, description: `Keep ${u.unit_name} on the battlefield`, player: u.player });
    }
    return out;
  }
  if (s._awaiting_card_action) return out;
  if (s._awaiting_end_turn_redeploy && s._end_turn_redeploy_pending.length > 0) {
    const u = s._end_turn_redeploy_pending[0] as Dict;
    if (ctx.seats.isAi(u.player)) {
      out.push({ type: 'END_TURN_REDEPLOY', unit_id: u.unit_id, description: `${u.ability_name}: Remove ${u.unit_name} to Strategic Reserves`, player: u.player });
      out.push({ type: 'DECLINE_END_TURN_REDEPLOY', unit_id: u.unit_id, description: `Keep ${u.unit_name} on the battlefield`, player: u.player });
    }
    return out;
  }
  if (sec.isInitialized(state, player)) {
    for (const p of sec.getPendingSecondaryScores(state, player)) {
      out.push({ type: 'HOLD_SECONDARY', mission_id: p.mission_id, hold: !p.held, description: p.held ? `Score ${p.mission_name} (${p.vp} VP)` : `Hold ${p.mission_name} — don't score its ${p.vp} VP this turn`, player });
    }
    const active = sec.getActiveMissions(state, player);
    const canGain = Number(state.players?.[String(player)]?.bonus_cp_gained_this_round ?? 0) < 1;
    for (let i = 0; i < active.length; i++) {
      if (!sec.canVoluntarilyDiscard(state, player, i).allowed) continue;
      out.push({ type: 'DISCARD_SECONDARY', mission_index: i, description: `Discard ${active[i].name} (${canGain ? 'gain 1 CP' : 'no CP — bonus cap reached'})`, player });
    }
  }
  out.push({ type: 'END_SCORING', description: 'End Turn', player });
  return out;
}

// ── validate ────────────────────────────────────────────────────────────

function validate(_ctx: EngineContext, state: State, action: Action): Validation {
  const s = sl(state);
  const errors: string[] = [];
  const type = String(action.type ?? '');
  switch (type) {
    case 'END_SCORING':
    case 'END_TURN':
      if (s._awaiting_coherency_removal) errors.push('Out-of-coherency removals must be resolved first (03.03)');
      if (s._awaiting_card_action) errors.push('The primary mission card action must be resolved or skipped first');
      break;
    case 'RESOLVE_CARD_ACTION':
      if (!s._awaiting_card_action) errors.push('No card action choice is pending');
      else if (!Array.isArray(action.targets)) errors.push('RESOLVE_CARD_ACTION requires a targets array');
      else {
        const problem = pri.cardActionProblem(state, currentPlayer(state), action.targets);
        if (problem !== '') errors.push(problem);
      }
      break;
    case 'SKIP_CARD_ACTION':
      if (!s._awaiting_card_action) errors.push('No card action choice is pending');
      break;
    case 'REMOVE_MODEL_FOR_COHERENCY': {
      if (!s._awaiting_coherency_removal) {
        errors.push('No coherency removal is pending');
        break;
      }
      const uid = String(action.unit_id ?? '');
      const mid = String(action.model_id ?? '');
      const found = (s._coherency_removal_pending as Dict[]).some((e) => e.unit_id === uid && (e.offenders as unknown[]).map(String).includes(mid));
      if (!found) errors.push(`Model ${mid} of ${uid} is not an out-of-coherency offender`);
      break;
    }
    case 'END_FIGHT':
      break;
    case 'DISCARD_SECONDARY':
      if (Number(action.mission_index ?? -1) < 0) errors.push('Invalid mission index');
      // GODOT DEFECT DISCARD-BEFORE-SCORE: every index is accepted here. Fixed: a card that may not be discarded is refused with the reason
      else if (!godotDefectOn(state, 'DISCARD-BEFORE-SCORE')) {
        const gate = sec.canVoluntarilyDiscard(state, currentPlayer(state), Math.trunc(Number(action.mission_index)));
        if (!gate.allowed) errors.push(gate.reason);
      }
      break;
    case 'HOLD_SECONDARY': {
      const id = String(action.mission_id ?? '');
      if (!sec.getPendingSecondaryScores(state, currentPlayer(state)).some((p) => p.mission_id === id)) errors.push(`${id} has no score pending to hold`);
      break;
    }
    case 'ACROBATIC_ESCAPE_VANISH':
    case 'DECLINE_ACROBATIC_ESCAPE_VANISH':
      if (!s._awaiting_acrobatic_escape_vanish) errors.push('No Acrobatic Escape vanish is pending');
      break;
    case 'END_TURN_REDEPLOY':
    case 'DECLINE_END_TURN_REDEPLOY':
      if (!s._awaiting_end_turn_redeploy) errors.push('No end-of-turn redeploy is pending');
      break;
    default:
      errors.push(`Unknown action type: ${type}`);
  }
  return { valid: errors.length === 0, errors };
}

// ── process ─────────────────────────────────────────────────────────────

function process(ctx: EngineContext, state: State, action: Action, tx: Tx): ProcessResult {
  switch (String(action.type ?? '')) {
    case 'END_SCORING':
    case 'END_TURN':
      return handleEndTurn(ctx, state, tx);
    case 'REMOVE_MODEL_FOR_COHERENCY':
      return handleRemoveModelForCoherency(ctx, state, action, tx);
    case 'END_FIGHT':
      return { success: true, changes: [] };
    case 'DISCARD_SECONDARY': {
      const player = currentPlayer(state);
      const r = sec.voluntaryDiscardTx(ctx, state, tx, player, Math.trunc(Number(action.mission_index ?? -1)));
      if (r.success) ctx.logger.info(`ScoringPhase: Player ${player} discarded ${r.discarded} (gained ${r.cp_gained} CP)`);
      return { ...r, success: r.success } as ProcessResult;
    }
    case 'HOLD_SECONDARY': {
      const player = currentPlayer(state);
      const r = sec.setSecondaryScoreHeldTx(ctx, state, tx, player, String(action.mission_id ?? ''), action.hold === undefined ? true : !!action.hold);
      return { ...r, changes: [] } as ProcessResult;
    }
    case 'ACROBATIC_ESCAPE_VANISH':
      return handleAcrobaticEscapeVanish(ctx, state, action, tx, true);
    case 'DECLINE_ACROBATIC_ESCAPE_VANISH':
      return handleAcrobaticEscapeVanish(ctx, state, action, tx, false);
    case 'END_TURN_REDEPLOY':
      return handleEndTurnRedeploy(ctx, state, action, tx, true);
    case 'DECLINE_END_TURN_REDEPLOY':
      return handleEndTurnRedeploy(ctx, state, action, tx, false);
    case 'RESOLVE_CARD_ACTION': {
      const res = pri.resolveCardAction11e(ctx, state, tx, currentPlayer(state), action.targets as unknown[]) as Dict;
      if (!res.success) return { success: false, error: String(res.error ?? 'Card action failed') };
      set(tx, '_awaiting_card_action', false);
      set(tx, '_card_action_pending', {});
      return { success: true, changes: [], message: `${res.action_name ?? 'Card action'} resolved`, card_action_applied: res.applied ?? [], awaiting_card_action: false };
    }
    case 'SKIP_CARD_ACTION': {
      const res = pri.declineCardAction11e(ctx, state, tx, currentPlayer(state)) as Dict;
      if (!res.success) return { success: false, error: String(res.error ?? 'Card action decline failed') };
      set(tx, '_awaiting_card_action', false);
      set(tx, '_card_action_pending', {});
      return { success: true, changes: [], message: 'Card action skipped', awaiting_card_action: false };
    }
  }
  return { success: false, error: 'Unknown action type' };
}

/** ScoringPhase._handle_end_turn. */
export function handleEndTurn(ctx: EngineContext, state: State, tx: Tx): ProcessResult {
  const player = currentPlayer(state);
  const next = opponentOf(player);
  let s = sl(state);

  if (!s._awaiting_coherency_removal) {
    const incoherent = incoherentHumanUnits(ctx, state);
    if (incoherent.length > 0) {
      set(tx, '_awaiting_coherency_removal', true);
      set(tx, '_coherency_removal_pending', incoherent);
      const names = incoherent.map((e) => e.unit_name);
      ctx.logger.info(`ScoringPhase: 03.03 coherency removal required for ${JSON.stringify(names)} — offering model choice`);
      tx.emit({ type: 'decision_required', kind: 'coherency_removal', player, data: { pending: incoherent } });
      return { success: true, changes: [], message: `Out of coherency: choose models to remove (03.03): ${names.join(', ')}`, trigger_coherency_removal: true, coherency_removal_pending: incoherent };
    }
  }

  s = sl(state);
  const ae = acrobaticEscapeVanishEligible(ctx, state, player);
  if (ae.length > 0 && !s._awaiting_acrobatic_escape_vanish && !s._acrobatic_escape_vanish_offered) {
    set(tx, '_awaiting_acrobatic_escape_vanish', true);
    set(tx, '_acrobatic_escape_vanish_offered', true);
    set(tx, '_acrobatic_escape_vanish_pending', ae);
    const first = ae[0];
    ctx.logger.info(`ScoringPhase: ACROBATIC ESCAPE VANISH: ${first.unit_name} (player ${first.player}) eligible — offering choice`);
    tx.emit({ type: 'decision_required', kind: 'acrobatic_escape', player: first.player, data: { unit_id: first.unit_id, unit_name: first.unit_name } });
    return { success: true, changes: [], message: `Acrobatic Escape: ${first.unit_name} can vanish from the battlefield`, trigger_acrobatic_escape_vanish: true, acrobatic_escape_vanish_unit_id: first.unit_id, acrobatic_escape_vanish_player: first.player };
  }

  s = sl(state);
  const rd = endTurnRedeployEligible(ctx, state, player);
  if (rd.length > 0 && !s._awaiting_end_turn_redeploy && !s._end_turn_redeploy_offered) {
    set(tx, '_awaiting_end_turn_redeploy', true);
    set(tx, '_end_turn_redeploy_offered', true);
    set(tx, '_end_turn_redeploy_pending', rd);
    const first = rd[0];
    ctx.logger.info(`ScoringPhase: END-TURN REDEPLOY: ${first.unit_name} (player ${first.player}) eligible via ${first.ability_name} — offering choice`);
    tx.emit({ type: 'decision_required', kind: 'end_turn_redeploy', player: first.player, data: { ...first } });
    return { success: true, changes: [], message: `${first.ability_name}: ${first.unit_name} can redeploy to Strategic Reserves`, trigger_end_turn_redeploy: true, end_turn_redeploy_unit_id: first.unit_id, end_turn_redeploy_player: first.player, end_turn_redeploy_ability: first.ability_name };
  }

  s = sl(state);
  if (!s._card_action_offered) {
    set(tx, '_card_action_offered', true);
    if (isHumanPlayer11e(state, player)) {
      tx.apply('mid_action', countDestroyedUnitsThisRound(state));
      const pending = pri.getPendingCardAction11e(ctx, state, player) as Dict;
      if (Object.keys(pending).length > 0) {
        set(tx, '_awaiting_card_action', true);
        set(tx, '_card_action_pending', pending);
        ctx.logger.info(`ScoringPhase: 11e card action choice for P${player} — ${pending.action_name ?? '?'} (${(pending.targets ?? []).length} eligible targets)`);
        tx.emit({ type: 'decision_required', kind: 'card_action', player, data: pending });
        return { success: true, changes: [], message: `${pending.action_name ?? 'Card action'}: choose your card action target(s)`, trigger_card_action_prompt: true, card_action_pending: pending };
      }
    }
  }

  // 11e score-or-hold: award every met Tactical card the player did not hold.
  if (sec.isInitialized(state, player)) {
    const results = sec.resolvePendingSecondaryScoresTx(ctx, state, tx, player);
    for (const r of results) ctx.logger.info(`ScoringPhase: Player ${player} scored ${r.mission_name}: ${r.vp_earned} VP`);
    if (results.length > 0) set(tx, '_secondary_results', [...(sl(state)._secondary_results as Dict[]), ...results]);
  }

  set(tx, '_turn_ended', true);
  ctx.logger.info(`ScoringPhase: Player ${player} ending turn, switching to player ${next}`);

  // ISS-038 End of Turn step (07.02-07.03).
  runTurnEndingHooks(ctx, state, tx, player);

  tx.apply('mid_action', countDestroyedUnitsThisRound(state));
  pri.scorePrimaryEot11e(ctx, state, tx, player);
  pri.recordVpSnapshot(ctx, state, tx, battleRound(state));

  if (isLastTurnOfRound(state, player) && battleRound(state) >= MAX_BATTLE_ROUNDS) return handleGameEndTurn(ctx, state, tx);

  const changes: Change[] = [
    ...flagResetChanges(ctx, state, next),
    ...endedTurnFlagResetChanges(ctx, state, player),
    ...disembarkMarkerResetChanges(ctx, state),
    { op: 'set', path: 'meta.active_player', value: next },
  ];
  if (isLastTurnOfRound(state, player)) {
    const round = battleRound(state);
    tx.emit({ type: 'battle_round_ending', battleRound: round });
    ctx.logger.info(`ScoringPhase: Completing battle round, advancing to battle round ${round + 1}`);
    changes.push({ op: 'set', path: 'meta.battle_round', value: round + 1 });
    if (round === 3) changes.push(...destroyRemainingReserves(ctx, state, tx));
  }
  return { success: true, changes, message: `Turn ended, control switched to player ${next}` };
}

/** ScoringPhase._handle_game_end_turn. */
function handleGameEndTurn(ctx: EngineContext, state: State, tx: Tx): ProcessResult {
  // score_end_of_game_burn_bonus: 10e Scorched Earth only. GODOT DEFECT R1-5: Godot's MissionManager lost the burn
  // functions, so nothing ever burns. Fixed: 5085ea6ed's end-of-battle burn bonus (missions/primary/burn.ts).
  if (!godotDefect(ctx, 'R1-5')) {
    const bonus = endOfGameBurnBonus(state);
    tx.apply('mid_action', bonus.changes);
    for (const e of bonus.events) tx.emit(e);
  }
  pri.scorePrimaryEog11e(ctx, state, tx);
  const winner = determineVpWinner(state);
  ctx.logger.info(`ScoringPhase: Final battle round complete — game ended. Winner: ${winner === 0 ? 'Draw' : `Player ${winner}`}`);
  return {
    success: true,
    changes: [
      { op: 'set', path: 'meta.game_ended', value: true },
      { op: 'set', path: 'meta.winner', value: winner },
    ],
    message: `Game ended after ${MAX_BATTLE_ROUNDS} battle rounds`,
    game_ended: true,
    winner,
  };
}

// ── 03.03 coherency (human owners) ──────────────────────────────────────

/** ScoringPhase._get_incoherent_human_units. */
export function incoherentHumanUnits(ctx: EngineContext, state: State): Dict[] {
  const out: Dict[] = [];
  const gc = (state.meta?.game_config ?? {}) as Dict;
  const units = (state.units ?? {}) as Dict;
  for (const unitId of Object.keys(units)) {
    const unit = units[unitId];
    if (unit.attached_to !== null && unit.attached_to !== undefined) continue;
    if (unit.embarked_in !== null && unit.embarked_in !== undefined) continue;
    const owner = Math.trunc(Number(unit.owner ?? 0));
    if (String(gc[`player${owner}_type`] ?? 'HUMAN').toUpperCase() !== 'HUMAN') continue;
    if (ctx.seats.isAi(owner)) continue;
    const coh = checkAttachedUnitCoherency(String(unitId), units, oneGroup(state));
    if (coh.merged_offenders.length !== coh.solo_offenders.length) {
      ctx.logger.info(`ScoringPhase: 03.03 readings differ for ${unitId} — attached-unit(19.03) flags ${JSON.stringify(coh.merged_offenders)}, standalone flags ${JSON.stringify(coh.solo_offenders)}; only the intersection is treated as out of coherency`);
    }
    if (coh.coherent) continue;
    const details = describeCoherencyOffenders(coh as unknown as Dict, units);
    const byUnit = new Map<string, Dict[]>();
    for (const d of details) {
      const oid = String(d.unit_id);
      if (!byUnit.has(oid)) byUnit.set(oid, []);
      byUnit.get(oid)!.push(d);
    }
    for (const [oid, dets] of byUnit) {
      const ounit = (units[oid] ?? {}) as Dict;
      out.push({
        unit_id: oid,
        unit_name: ounit.meta?.name ?? oid,
        player: Math.trunc(Number(ounit.owner ?? owner)),
        offenders: dets.map((d) => String(d.model_id)),
        offender_details: dets,
        group_ids: [...coh.group_ids],
      });
    }
  }
  return out;
}

/** ScoringPhase._describe_coherency_offenders: offenders with their nearest-model distance, most isolated first (total order). */
function describeCoherencyOffenders(coh: Dict, units: Dict): Dict[] {
  const all: Array<{ unit_id: string; model_id: string; model: Dict }> = [];
  for (const gid of (coh.group_ids ?? []) as string[]) {
    for (const m of (units[gid]?.models ?? []) as Dict[]) if (alive(m) && m.position !== null && m.position !== undefined) all.push({ unit_id: String(gid), model_id: String(m.id ?? ''), model: m });
  }
  const details: Dict[] = [];
  for (const off of (coh.offenders ?? []) as Dict[]) {
    const oid = String(off.unit_id ?? '');
    const mid = String(off.model_id ?? '');
    const om = all.find((e) => e.unit_id === oid && e.model_id === mid)?.model ?? null;
    let nearest = -1.0;
    if (om !== null) {
      for (const e of all) {
        if (e.unit_id === oid && e.model_id === mid) continue;
        const d = modelDistanceInches(om, e.model);
        if (nearest < 0.0 || d < nearest) nearest = d;
      }
    }
    details.push({ unit_id: oid, model_id: mid, nearest_inches: nearest });
  }
  details.sort((a, b) => (a.nearest_inches !== b.nearest_inches ? (a.nearest_inches > b.nearest_inches ? -1 : 1) : a.unit_id !== b.unit_id ? (a.unit_id < b.unit_id ? -1 : 1) : a.model_id < b.model_id ? -1 : a.model_id > b.model_id ? 1 : 0));
  return details;
}

/** ScoringPhase._handle_remove_model_for_coherency. */
function handleRemoveModelForCoherency(ctx: EngineContext, state: State, action: Action, tx: Tx): ProcessResult {
  const unitId = String(action.unit_id ?? '');
  const modelId = String(action.model_id ?? '');
  const unit = (state.units?.[unitId] ?? {}) as Dict;
  const changes: Change[] = [];
  const models = (unit.models ?? []) as Dict[];
  for (let mi = 0; mi < models.length; mi++) {
    if (String(models[mi].id ?? mi) === modelId) {
      changes.push({ op: 'set', path: `units.${unitId}.models.${mi}.alive`, value: false });
      changes.push({ op: 'set', path: `units.${unitId}.models.${mi}.current_wounds`, value: 0 });
      break;
    }
  }
  if (changes.length === 0) return { success: false, errors: [`Model not found: ${modelId} in ${unitId}`] };
  tx.apply('mid_action', changes);
  ctx.logger.info(`03.03: removed ${modelId} from ${unit.meta?.name ?? unitId} (player's choice, destroyed, no on-death triggers)`);
  changes.push(...freeLeaders(ctx, state, [unitId], 'mid_action', tx));
  const pending = incoherentHumanUnits(ctx, state);
  set(tx, '_coherency_removal_pending', pending);
  if (pending.length === 0) {
    set(tx, '_awaiting_coherency_removal', false);
    ctx.logger.info('ScoringPhase: 03.03 coherency restored — END_TURN unblocked');
  }
  return { success: true, changes, message: `Removed ${modelId} for coherency`, coherency_removal_pending: pending, awaiting_coherency_removal: sl(state)._awaiting_coherency_removal };
}

// ── Acrobatic Escape / end-of-turn redeploy (ability-name rules) ────────

// GODOT DEFECT REPOSITION-ATTACHED: "this unit" placed into strategic reserves is the whole attached unit (19.01: "An
// attached unit is a single unit for all rules purposes"); Godot takes only the unit that carries the ability, and counts
// an enemy that is not on the table (no position) as standing in the board's corner.

/** The units that leave together with this one: its attached unit. A leader whose unit is destroyed is its own (19.05). */
function leavingWith(ctx: EngineContext, state: State, unitId: string): string[] {
  if (godotDefect(ctx, 'REPOSITION-ATTACHED')) return [unitId];
  const all = (state.units ?? {}) as Dict;
  return (attachedUnitComponentIds(attachedUnitTargetId(unitId, state as Dict), state as Dict) as unknown[]).map(String)
    .filter((id) => (all[id]?.status ?? 0) == UnitStatus.DEPLOYED && ((all[id].models ?? []) as Dict[]).some(alive));
}

/** ScoringPhase._is_unit_within_distance_of_enemies (edge-to-edge, alive models). `near`: when two models count as close. */
function unitWithinDistanceOfEnemies(ctx: EngineContext, state: State, unitId: string, near: (m: Dict, enemy: Dict) => boolean): boolean {
  const all = (state.units ?? {}) as Dict;
  // GODOT DEFECT REPOSITION-ATTACHED: the whole attached unit (see above)
  const fixed = !godotDefect(ctx, 'REPOSITION-ATTACHED');
  const owner = Math.trunc(Number(all[unitId].owner ?? 0));
  const group = leavingWith(ctx, state, unitId);
  const mine = group.flatMap((id) => (all[id].models ?? []) as Dict[]).filter(alive);
  for (const otherId of Object.keys(all)) {
    if (group.includes(otherId)) continue;
    const other = all[otherId];
    if (Math.trunc(Number(other.owner ?? 0)) === owner) continue;
    for (const m2 of (other.models ?? []) as Dict[]) {
      if (!alive(m2) || (fixed && !m2.position)) continue;
      for (const m1 of mine) if (near(m1, m2)) return true;
    }
  }
  return false;
}

/** What placing these units into reserves writes, besides what the effect's own changes say of the one that has it. */
function alsoLeaving(state: State, ids: readonly string[], unitId: string, flag: string): Change[] {
  const all = (state.units ?? {}) as Dict;
  return ids.flatMap((id): Change[] => [
    ...(id === unitId ? [] : [{ op: 'set', path: `units.${id}.status`, value: UnitStatus.IN_RESERVES } as Change, { op: 'set', path: `units.${id}.flags.${flag}`, value: true } as Change]),
    { op: 'set', path: `units.${id}.reserve_type`, value: 'strategic_reserves' } as Change,
    ...((all[id].models ?? []) as Dict[]).map((_m, i) => ({ op: 'set', path: `units.${id}.models.${i}.position`, value: null }) as Change),
  ]);
}

/** Who leaves, for one end of turn: every unit that has the ability, once for each attached unit. */
const repeated = (ctx: EngineContext, state: State, taken: Set<string>, unitId: string): boolean => {
  const group = leavingWith(ctx, state, unitId);
  if (group.some((id) => taken.has(id))) return true;
  for (const id of group) taken.add(id);
  return false;
};

/** ScoringPhase._get_acrobatic_escape_vanish_eligible: the NON-active player's deployed Acrobatic Escape units ≥3" from enemies. */
export function acrobaticEscapeVanishEligible(ctx: EngineContext, state: State, player: number): Array<{ unit_id: string; unit_name: string; player: number }> {
  const out: Array<{ unit_id: string; unit_name: string; player: number }> = [];
  const taken = new Set<string>();
  const opponent = opponentOf(player);
  const all = (state.units ?? {}) as Dict;
  for (const unitId of Object.keys(all)) {
    const unit = all[unitId];
    if (Math.trunc(Number(unit.owner ?? 0)) !== opponent) continue;
    if (!hasAbility(unit, 'Acrobatic Escape')) continue;
    if (!((unit.models ?? []) as Dict[]).some(alive)) continue;
    if ((unit.status ?? 0) != UnitStatus.DEPLOYED) continue;
    const name = String(unit.meta?.name ?? unitId);
    if (unitWithinDistanceOfEnemies(ctx, state, unitId, (a, b) => modelDistanceInches(a, b) <= 3.0)) {
      ctx.logger.info(`ScoringPhase: ACROBATIC ESCAPE: ${name} is within 3" of enemies — cannot vanish`);
      continue;
    }
    if (repeated(ctx, state, taken, unitId)) continue;
    out.push({ unit_id: unitId, unit_name: name, player: opponent });
  }
  return out;
}

/** ScoringPhase._get_end_turn_redeploy_eligible. */
export function endTurnRedeployEligible(ctx: EngineContext, state: State, player: number): Array<{ unit_id: string; unit_name: string; player: number; ability_name: string }> {
  const out: Array<{ unit_id: string; unit_name: string; player: number; ability_name: string }> = [];
  const taken = new Set<string>();
  const opponent = opponentOf(player);
  const all = (state.units ?? {}) as Dict;
  for (const unitId of Object.keys(all)) {
    const unit = all[unitId];
    if (Math.trunc(Number(unit.owner ?? 0)) !== opponent) continue;
    if ((unit.status ?? 0) != UnitStatus.DEPLOYED) continue;
    if (!((unit.models ?? []) as Dict[]).some(alive)) continue;
    for (const def of END_TURN_REDEPLOY_ABILITIES) {
      if (!hasAbility(unit, def.ability_name)) continue;
      const name = String(unit.meta?.name ?? unitId);
      if (def.once_per_battle && isOncePerBattleUsed(state, unitId, def.ability_name)) {
        ctx.logger.info(`ScoringPhase: END-TURN REDEPLOY: ${name} already used ${def.ability_name} this battle`);
        continue;
      }
      // GODOT DEFECT ER-ONE-INCH (copied): "within Engagement Range" measured as 1". Fixed (03.04): 2" horizontally and 5" vertically.
      const engaged = godotDefect(ctx, 'ER-ONE-INCH') ? (a: Dict, b: Dict) => modelDistanceInches(a, b) <= def.distance_check : (a: Dict, b: Dict) => inEngagementRange(a, b);
      if (unitWithinDistanceOfEnemies(ctx, state, unitId, engaged)) {
        ctx.logger.info(`ScoringPhase: END-TURN REDEPLOY: ${name} is within Engagement Range — cannot use ${def.ability_name}`);
        continue;
      }
      if (repeated(ctx, state, taken, unitId)) continue;
      out.push({ unit_id: unitId, unit_name: name, player: opponent, ability_name: def.ability_name });
      break;
    }
  }
  return out;
}

/** ScoringPhase._handle_acrobatic_escape_vanish / _handle_decline_acrobatic_escape_vanish. */
function handleAcrobaticEscapeVanish(ctx: EngineContext, state: State, action: Action, tx: Tx, vanish: boolean): ProcessResult {
  const unitId = String(action.unit_id ?? '');
  const unit = (state.units?.[unitId] ?? {}) as Dict;
  const name = String(unit.meta?.name ?? unitId);
  const changes: Change[] = vanish
    ? [
        { op: 'set', path: `units.${unitId}.status`, value: UnitStatus.IN_RESERVES },
        { op: 'set', path: `units.${unitId}.flags.acrobatic_escape_reserves`, value: true },
        // GODOT DEFECT REPOSITION-ATTACHED: the whole attached unit (see above)
        ...(godotDefect(ctx, 'REPOSITION-ATTACHED') ? [] : alsoLeaving(state, leavingWith(ctx, state, unitId), unitId, 'acrobatic_escape_reserves')),
      ]
    : [];
  ctx.logger.info(vanish ? `ScoringPhase: ACROBATIC ESCAPE: ${name} vanishing from battlefield — moving to reserves` : `ScoringPhase: ACROBATIC ESCAPE: ${name} declined vanish — staying on battlefield`);
  const pending = (sl(state)._acrobatic_escape_vanish_pending as Dict[]).filter((u) => u.unit_id !== unitId);
  set(tx, '_acrobatic_escape_vanish_pending', pending);
  if (pending.length > 0) {
    const n = pending[0];
    tx.emit({ type: 'decision_required', kind: 'acrobatic_escape', player: n.player, data: { unit_id: n.unit_id, unit_name: n.unit_name } });
    return { success: true, changes, message: vanish ? `Acrobatic Escape: ${name} vanished` : `${name} stays on the battlefield`, trigger_acrobatic_escape_vanish: true, acrobatic_escape_vanish_unit_id: n.unit_id, acrobatic_escape_vanish_player: n.player };
  }
  set(tx, '_awaiting_acrobatic_escape_vanish', false);
  // Godot runs the whole end of turn now, BEFORE these changes are applied (they ride in the result first).
  const r = handleEndTurn(ctx, state, tx);
  return { ...r, changes: [...changes, ...((r.changes ?? []) as Change[])] };
}

/** ScoringPhase._handle_end_turn_redeploy / _handle_decline_end_turn_redeploy. */
function handleEndTurnRedeploy(ctx: EngineContext, state: State, action: Action, tx: Tx, redeploy: boolean): ProcessResult {
  const unitId = String(action.unit_id ?? '');
  const unit = (state.units?.[unitId] ?? {}) as Dict;
  const name = String(unit.meta?.name ?? unitId);
  const s = sl(state);
  let changes: Change[] = [];
  if (redeploy) {
    const abilityName = String((s._end_turn_redeploy_pending as Dict[]).find((p) => p.unit_id === unitId)?.ability_name ?? '');
    ctx.logger.info(`ScoringPhase: END-TURN REDEPLOY: ${name} using ${abilityName} — moving to Strategic Reserves`);
    changes = [
      { op: 'set', path: `units.${unitId}.status`, value: UnitStatus.IN_RESERVES },
      { op: 'set', path: `units.${unitId}.reserve_type`, value: 'strategic_reserves' },
      { op: 'set', path: `units.${unitId}.flags.strategic_reserves_redeploy`, value: true },
      // GODOT DEFECT REPOSITION-ATTACHED: the whole attached unit (see above)
      ...(godotDefect(ctx, 'REPOSITION-ATTACHED') ? [] : alsoLeaving(state, leavingWith(ctx, state, unitId), unitId, 'strategic_reserves_redeploy')),
    ];
    markOncePerBattleUsed(state, tx, unitId, abilityName);
  } else {
    ctx.logger.info(`ScoringPhase: END-TURN REDEPLOY: ${name} declined — staying on battlefield`);
  }
  const pending = (s._end_turn_redeploy_pending as Dict[]).filter((u) => u.unit_id !== unitId);
  set(tx, '_end_turn_redeploy_pending', pending);
  if (pending.length > 0) {
    const n = pending[0];
    tx.emit({ type: 'decision_required', kind: 'end_turn_redeploy', player: n.player, data: { ...n } });
    return { success: true, changes, message: redeploy ? `${n.ability_name}: ${name} moved to Strategic Reserves` : `${name} stays on the battlefield`, trigger_end_turn_redeploy: true, end_turn_redeploy_unit_id: n.unit_id, end_turn_redeploy_player: n.player, end_turn_redeploy_ability: n.ability_name };
  }
  set(tx, '_awaiting_end_turn_redeploy', false);
  const r = handleEndTurn(ctx, state, tx);
  return redeploy ? { ...r, changes: [...changes, ...((r.changes ?? []) as Change[])] } : r;
}

// ── handler ─────────────────────────────────────────────────────────────

const base = setupPhaseHandler({
  phase: Phase.SCORING,
  section: SECTION,
  availableActions: scoringAvailableActions,
  defaults: () => cloneStructured(SCORING_DEFAULT) as unknown as Dict,
  actionTypes: SCORING_ACTIONS,
  onEnter: (ctx, state, tx) => onEnter(ctx, state, tx),
  onExit: (ctx) => ctx.logger.info('ScoringPhase: Exiting scoring phase'),
  validate,
  process,
  shouldComplete: (_ctx, state) => !!sl(state)._turn_ended,
});

/**
 * The SCORING phase handler (BasePhase event windows included). `availableActions` is
 * ScoringPhase.get_available_actions; the AI driver (packages/ai driver/available.ts)
 * duck-types it on the registered handler.
 */
export const scoringPhase: PhaseHandler & { availableActions: typeof scoringAvailableActions } = {
  ...withStratagemWindows(base, { phaseType: Phase.SCORING }),
  availableActions: scoringAvailableActions,
};
