// Tactical deck, fixed set-up, drawing with when-drawn effects, New Orders,
// the 1CP replace, voluntary discard (SecondaryMissionManager.gd:101-652, 3197-3203).
// Every function works on an SmmWork (state.ts); the `*Tx` wrappers are the
// public one-call entry points (open, run, commit).

import { publishedMissions } from '../primary/published.ts';
import type { EngineContext, State } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { godotDefect, godotDefectOn } from '../../engine/defects.ts';
import { godotHash } from '../../rng/godot-hash.ts';
import { dictOf, gdIntOf, get, isDict } from '../util.ts';
import type { Dict } from '../util.ts';
import {
  countPlayerUnitsOnBattlefield,
  hasEnemyInfantry13Plus,
  hasEnemyModelWithWounds,
  hasEnemyMonsterOrVehicle,
  hasEnemyUnitWithModels,
  noMansLandObjectives,
  opponentUnitsOnBattlefield,
} from '../zones.ts';
import { EFFECT_MANDATORY_SHUFFLE_BACK, EFFECT_SHUFFLE_BACK, missionById, secondaryCards } from './cards.ts';
import { SecondaryMissions } from '../../data/missions/missions.ts';
import { CARDS_DRAWN_PER_TURN_11E, MAX_ACTIVE_MISSIONS, SmmWork, withSmm } from './state.ts';
import type { ActiveMission } from './state.ts';
import { autoAssignGuards, beaconEligibleUnits, clearWhenDrawnVisuals, resolveBeaconUnit, resolveMarkedForDeath, resolveTemptingTarget } from './interactions.ts';

/** GameState.get_battle_round() */
export function battleRound(state: Dict): number {
  return gdIntOf(get(dictOf(get(state, 'meta', {})), 'battle_round', 1));
}

/** GameState.get_active_player() */
export function activePlayer(state: Dict): number {
  return gdIntOf(get(dictOf(get(state, 'meta', {})), 'active_player', 1));
}

/** SMM._shuffle_array: Fisher-Yates over `_rng.randi_range(0, i)` (SMM:3197-3203). */
export function shuffleArray(w: SmmWork, arr: unknown[]): void {
  const rng = w.rng();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = rng.randiRange(0, i);
    const t = arr[i];
    arr[i] = arr[j];
    arr[j] = t;
  }
}

/**
 * GODOT DEFECT MISSION-CARDS fixed: Forward Position reads "You control your opponent's home objective and/or each expansion
 * objective" (Event Companion v1.4); Godot takes any one expansion objective.
 */
function publishedSecondary(state: unknown, missionData: Dict): Dict {
  if (missionData.id !== 'forward_position' || !publishedMissions(state)) return missionData;
  return { ...missionData, scoring: { when: 'end_of_your_turn', conditions: [{ check: 'holds_enemy_home_or_each_expansion', params: {}, vp: 5 }] } };
}

/** SMM._create_active_mission (SMM:422-445): scoring is the edition-resolved block. */
export function createActiveMission(missionData: Dict): ActiveMission {
  return {
    id: missionData.id,
    name: missionData.name,
    number: missionData.number,
    category: missionData.category,
    scoring: structuredClone(SecondaryMissions.getScoring(missionData)),
    requires_action: missionData.requires_action,
    action: structuredClone(missionData.action),
    vp_scored: 0,
    vp_scored_this_turn: 0,
    achieved: false,
    pending_interaction: false,
    interaction_type: '',
    interaction_details: {},
    mission_data: {},
  };
}

/**
 * SMM.setup_tactical_deck (SMM:101-147). Reseeds only with meta.game_seed
 * (hash([game_seed, player, "secondary_deck"])); otherwise the shared stream
 * continues (missions §4.2). The AI unachievable-mission filter is a no-op
 * (SMM:196-209) and is not ported.
 */
export function setupTacticalDeck(w: SmmWork, player: number): void {
  const st = w.ps(player);
  const sharedSeed = get<unknown>(dictOf(get(w.state, 'meta', {})), 'game_seed', null);
  if (sharedSeed !== null && sharedSeed !== undefined) {
    w.reseedRng(godotHash([BigInt(Math.trunc(Number(sharedSeed))), BigInt(player), 'secondary_deck']));
    w.log(`deterministic deck RNG for Player ${player} (game_seed ${Math.trunc(Number(sharedSeed))})`);
  }
  const deckIds = secondaryCards(w.ctx).getMissionIdsForDeck11e();
  shuffleArray(w, deckIds);
  st.deck = deckIds;
  st.mode = 'tactical';
  st.active = [];
  st.discard = [];
  st.secondary_vp = 0;
  st.initialized = true;
  w.log(`Built tactical deck for Player ${player} (${deckIds.length} cards)`);
}

export function setupTacticalDeckTx(ctx: EngineContext, state: State, tx: Tx, player: number): void {
  withSmm(ctx, state, tx, (w) => setupTacticalDeck(w, player));
}

/** SMM.setup_fixed_missions (SMM:149-194). */
export function setupFixedMissions(w: SmmWork, player: number, missionIds: string[]): { success: boolean; error?: string } {
  const eligible = secondaryCards(w.ctx).getFixedEligible11e();
  for (const mid of missionIds) {
    if (!eligible.includes(String(mid))) return { success: false, error: `${String(mid)} is not fixed-eligible in 11e (choose from [${eligible.map((e) => `"${e}"`).join(", ")}])` };
  }
  if (missionIds.length !== 2) return { success: false, error: `Must select exactly 2 fixed missions (got ${missionIds.length})` };
  for (const mid of missionIds) if (Object.keys(missionById(w.ctx, mid)).length === 0) return { success: false, error: `Unknown mission ID: ${mid}` };
  if (missionIds[0] === missionIds[1]) return { success: false, error: 'Cannot select the same mission twice' };
  const st = w.ps(player);
  st.active = [];
  for (const mid of missionIds) {
    st.active.push(createActiveMission(publishedSecondary(w.state, missionById(w.ctx, mid))));
    w.emit({ type: 'secondary_mission', player, change: 'drawn', missionId: mid });
  }
  st.deck = [];
  st.discard = [];
  st.mode = 'fixed';
  st.secondary_vp = 0;
  st.initialized = true;
  return { success: true };
}

/** SMM.is_fixed_mode / get_mode / is_initialized / get_deck_size over a working copy. */
export const isFixedModeW = (w: SmmWork, player: number): boolean => (w.ps(player).mode ?? 'tactical') === 'fixed';

type WhenDrawn = { action: 'add_to_active' | 'shuffle_back' | 'discard_and_draw' | 'requires_interaction'; interaction_type?: string; details?: Dict };

/** SMM._handle_when_drawn (SMM:291-420). */
export function handleWhenDrawn(w: SmmWork, player: number, missionData: Dict): WhenDrawn {
  const whenDrawn = SecondaryMissions.getWhenDrawn(missionData);
  if (!isDict(whenDrawn) || Object.keys(whenDrawn).length === 0) return { action: 'add_to_active' };
  const condition = String(get(whenDrawn, 'condition', ''));
  const effect = String(get(whenDrawn, 'effect', ''));
  const details = dictOf(get(whenDrawn, 'details', {}));
  const br = battleRound(w.state);
  const state = w.state;
  switch (condition) {
    case 'first_battle_round':
      if (br === 1 && (effect === EFFECT_MANDATORY_SHUFFLE_BACK || effect === EFFECT_SHUFFLE_BACK)) return { action: 'shuffle_back' };
      return { action: 'add_to_active' };
    case 'no_enemy_infantry_starting_strength_13_plus':
      return hasEnemyInfantry13Plus(state, player) ? { action: 'add_to_active' } : { action: 'discard_and_draw' };
    case 'no_enemy_monster_or_vehicle':
      return hasEnemyMonsterOrVehicle(state, player) ? { action: 'add_to_active' } : { action: 'discard_and_draw' };
    case 'fewer_than_3_units_or_incursion':
      return countPlayerUnitsOnBattlefield(state, player) < 3 ? { action: 'discard_and_draw' } : { action: 'add_to_active' };
    case 'opponent_selects_units':
      if (opponentUnitsOnBattlefield(state, player).length === 0) return { action: 'discard_and_draw' };
      return { action: 'requires_interaction', interaction_type: 'opponent_selects_units', details: get(whenDrawn, 'details', {}) };
    case 'opponent_selects_objective':
      if (noMansLandObjectives(state).length === 0) {
        w.log('No NML objectives for A Tempting Target — discarding and drawing again');
        return { action: 'discard_and_draw' };
      }
      return { action: 'requires_interaction', interaction_type: 'opponent_selects_objective', details: get(whenDrawn, 'details', {}) };
    case 'drawer_selects_unit':
      if (beaconEligibleUnits(state, player).length === 0) {
        w.log(`No eligible Beacon units for Player ${player} — card added without designation`);
        return { action: 'add_to_active' };
      }
      return { action: 'requires_interaction', interaction_type: 'drawer_selects_unit', details: get(whenDrawn, 'details', {}) };
    case 'no_enemy_model_wounds_10_plus':
      return hasEnemyModelWithWounds(state, player, gdIntOf(get(details, 'min_wounds', 10))) ? { action: 'add_to_active' } : { action: 'discard_and_draw' };
    case 'no_enemy_unit_13_plus_models':
      return hasEnemyUnitWithModels(state, player, gdIntOf(get(details, 'min_models', 13))) ? { action: 'add_to_active' } : { action: 'discard_and_draw' };
    case 'other_mission_active': {
      const otherId = String(get(details, 'mission_id', ''));
      if (otherId !== '') {
        for (const m of w.ps(player).active) {
          if (get(m, 'id', '') === otherId) {
            w.log(`Player ${player} has ${otherId} active — shuffling ${String(get(missionData, 'id', '?'))} back (mutual redraw)`);
            return { action: 'shuffle_back' };
          }
        }
      }
      return { action: 'add_to_active' };
    }
  }
  return { action: 'add_to_active' };
}

/**
 * The decider's answer to a when-drawn interaction (AIPlayer._on_secondary_requires_interaction,
 * AIPlayer.gd:3434), applied at once: {kind: 'marked_for_death', alpha_targets, gamma_target},
 * {kind: 'tempting_target', objective_id}, {kind: 'beacon', unit_id}; {kind: 'none'} (or no
 * decider) leaves the card pending for a human. `player` is the DRAWER; the decider picks the responder.
 */
function answerInteraction(w: SmmWork, player: number, missionId: string, am: ActiveMission): void {
  const decider = w.ctx.decider;
  if (decider === null) return;
  const ans = decider.decide(w.state, { kind: 'secondary_interaction', player, data: { mission_id: missionId, interaction_type: am.interaction_type, details: am.interaction_details } });
  if (!isDict(ans)) return;
  switch (String(ans.kind ?? 'none')) {
    case 'marked_for_death':
      resolveMarkedForDeath(w, player, Array.isArray(ans.alpha_targets) ? ans.alpha_targets : [], String(ans.gamma_target ?? ''));
      break;
    case 'tempting_target':
      resolveTemptingTarget(w, player, String(ans.objective_id ?? ''));
      break;
    case 'beacon':
      resolveBeaconUnit(w, player, String(ans.unit_id ?? ''));
      break;
  }
}

/** SMM._deck_is_all_shuffle_back (SMM:281-289). */
function deckIsAllShuffleBack(w: SmmWork, player: number, deck: readonly string[]): boolean {
  for (const mid of deck) {
    const md = missionById(w.ctx, mid);
    if (Object.keys(md).length === 0) return false;
    if (handleWhenDrawn(w, player, md).action !== 'shuffle_back') return false;
  }
  return true;
}

/**
 * SMM.draw_missions_to_hand (SMM:214-279). drawCount 0 = the 11e turn draw (two
 * cards, no hand limit); > 0 = exactly that many (1-for-1 swaps). Returns the
 * newly drawn active cards (live references into the working copy).
 */
export function drawMissionsToHand(w: SmmWork, player: number, drawCount = 0): ActiveMission[] {
  const st = w.ps(player);
  if (!st.initialized) {
    w.ctx.logger.warn(`SecondaryMissionManager: Player ${player} deck not initialized`);
    return [];
  }
  const drawn: ActiveMission[] = [];
  let remaining = drawCount <= 0 ? CARDS_DRAWN_PER_TURN_11E : drawCount;
  let consecutiveShuffleBacks = 0;
  while (remaining > 0 && st.deck.length > 0) {
    const missionId = st.deck.shift() as string;
    const missionData = missionById(w.ctx, missionId);
    if (Object.keys(missionData).length === 0) {
      w.ctx.logger.warn(`SecondaryMissionManager: Unknown mission ID in deck: ${missionId}`);
      continue;
    }
    const r = handleWhenDrawn(w, player, missionData);
    if (r.action !== 'shuffle_back') consecutiveShuffleBacks = 0;
    if (r.action === 'shuffle_back') {
      st.deck.push(missionId);
      shuffleArray(w, st.deck);
      w.log(`Player ${player} shuffled ${missionData.name} back into deck`);
      consecutiveShuffleBacks += 1;
      if (consecutiveShuffleBacks >= st.deck.length && deckIsAllShuffleBack(w, player, st.deck)) {
        w.log(`Player ${player} — every card left in the deck (${st.deck.length}) must be shuffled back this round; no other card can be drawn, draw ends`);
        break;
      }
      continue;
    }
    if (r.action === 'discard_and_draw') {
      st.discard.push(missionId);
      w.log(`Player ${player} discarded ${missionData.name} (when drawn condition)`);
      w.emit({ type: 'secondary_mission', player, change: 'discarded', missionId, reason: 'when_drawn_condition' });
      continue;
    }
    if (r.action === 'requires_interaction') {
      const am = createActiveMission(publishedSecondary(w.state, missionData));
      am.pending_interaction = true;
      am.interaction_type = r.interaction_type ?? '';
      am.interaction_details = structuredClone(r.details ?? {});
      st.active.push(am);
      drawn.push(am);
      w.emit({ type: 'secondary_mission', player, change: 'drawn', missionId });
      w.emit({ type: 'decision_required', kind: 'secondary_interaction', player, data: { mission_id: missionId, interaction_type: am.interaction_type, details: am.interaction_details } });
      // AIPlayer._on_secondary_requires_interaction is connected to this signal and
      // resolves AI responders synchronously, before the next card is drawn.
      answerInteraction(w, player, missionId, am);
      w.log(`Player ${player} drew ${missionData.name} (requires interaction)`);
      remaining -= 1;
      continue;
    }
    const am = createActiveMission(publishedSecondary(w.state, missionData));
    st.active.push(am);
    drawn.push(am);
    remaining -= 1;
    w.emit({ type: 'secondary_mission', player, change: 'drawn', missionId });
    w.log(`Player ${player} drew ${missionData.name}`);
    if (missionId === 'burden_of_trust') autoAssignGuards(w, player, am);
  }
  if (st.deck.length === 0 && st.active.length < MAX_ACTIVE_MISSIONS) {
    w.emit({ type: 'secondary_mission', player, change: 'deck_depleted' });
    w.log(`Player ${player} deck is depleted!`);
  }
  return drawn;
}

/** draw_missions_to_hand as one call; returns deep copies of the drawn cards. */
export function drawMissionsToHandTx(ctx: EngineContext, state: State, tx: Tx, player: number, drawCount = 0): ActiveMission[] {
  return withSmm(ctx, state, tx, (w) => structuredClone(drawMissionsToHand(w, player, drawCount)));
}

export interface SwapResult {
  success: boolean;
  error?: string;
  discarded?: string;
  replaced?: string;
  replaced_id?: string;
  drawn?: string;
  drawn_mission?: Dict;
}

/** SMM.use_new_orders (SMM:458-500). CP is charged by the caller. */
export function useNewOrders(w: SmmWork, player: number, missionIndex: number): SwapResult {
  const st = w.ps(player);
  if ((st.mode ?? 'tactical') === 'fixed') return { success: false, error: 'New Orders is not available in Fixed mission mode' };
  if (missionIndex < 0 || missionIndex >= st.active.length) return { success: false, error: 'Invalid mission index' };
  if (st.deck.length === 0) return { success: false, error: 'Deck is empty, cannot draw replacement' };
  const discarded = st.active.splice(missionIndex, 1)[0];
  st.discard.push(discarded.id);
  clearWhenDrawnVisuals(w, discarded);
  w.emit({ type: 'secondary_mission', player, change: 'discarded', missionId: discarded.id, reason: 'new_orders' });
  w.log(`Player ${player} used New Orders to discard ${discarded.name}`);
  const drawn = drawMissionsToHand(w, player, 1);
  return { success: true, discarded: discarded.name, drawn: drawn.length > 0 ? drawn[0].name : 'none (deck depleted)' };
}

export function useNewOrdersTx(ctx: EngineContext, state: State, tx: Tx, player: number, missionIndex: number): SwapResult {
  return withSmm(ctx, state, tx, (w) => useNewOrders(w, player, missionIndex));
}

/** The battle round of the one 1 CP swap a player gets (absent: not used yet; SECONDARY-SWAP). */
const SWAP_ROUND = 'swapped_in_round';

/** The battle round in which the player made their 1 CP swap, 0 when they still have it. */
export function secondarySwapRound(state: Dict, player: number): number {
  return gdIntOf(get(dictOf(dictOf(get(dictOf(get(state, 'secondary_missions', {})), 'player_state', {}))[String(player)]), SWAP_ROUND, 0));
}

/** SMM.replace_drawn_mission (SMM:506-560): shuffle, draw one, put the replaced card back, shuffle. CP by the caller. */
export function replaceDrawnMission(w: SmmWork, player: number, missionIndex: number): SwapResult {
  const st = w.ps(player);
  if ((st.mode ?? 'tactical') === 'fixed') return { success: false, error: 'Mission replacement is not available in Fixed mission mode' };
  if (missionIndex < 0 || missionIndex >= st.active.length) return { success: false, error: 'Invalid mission index' };
  if (st.deck.length === 0) return { success: false, error: 'Deck is empty, cannot draw replacement' };
  const replaced = st.active.splice(missionIndex, 1)[0];
  const replacedId = replaced.id;
  clearWhenDrawnVisuals(w, replaced);
  // GODOT DEFECT SECONDARY-SWAP: the card goes back into the deck, in every Command phase. Fixed: it is discarded, once
  // per battle ("you can spend 1CP to discard one of your active Secondary Mission cards and draw one new ...").
  if (!godotDefect(w.ctx, 'SECONDARY-SWAP')) {
    st.discard.push(replacedId);
    st[SWAP_ROUND] = battleRound(w.state);
    w.emit({ type: 'secondary_mission', player, change: 'discarded', missionId: replacedId, reason: 'swapped' });
    w.log(`Player ${player} discarded ${replaced.name} for a new card (once per battle)`);
    const fresh = drawMissionsToHand(w, player, 1);
    return {
      success: true,
      replaced: replaced.name,
      replaced_id: replacedId,
      drawn: fresh.length > 0 ? fresh[0].name : 'none (deck depleted)',
      drawn_mission: fresh.length > 0 ? structuredClone(fresh[0]) : {},
    };
  }
  w.emit({ type: 'secondary_mission', player, change: 'discarded', missionId: replacedId, reason: 'replaced_back_to_deck' });
  w.log(`Player ${player} put ${replaced.name} back into deck`);
  shuffleArray(w, st.deck);
  const drawn = drawMissionsToHand(w, player, 1);
  st.deck.push(replacedId);
  shuffleArray(w, st.deck);
  w.log(`Player ${player} — ${replaced.name} returned to deck after drawing replacement`);
  return {
    success: true,
    replaced: replaced.name,
    replaced_id: replacedId,
    drawn: drawn.length > 0 ? drawn[0].name : 'none (deck depleted)',
    drawn_mission: drawn.length > 0 ? structuredClone(drawn[0]) : {},
  };
}

export function replaceDrawnMissionTx(ctx: EngineContext, state: State, tx: Tx, player: number, missionIndex: number): SwapResult {
  return withSmm(ctx, state, tx, (w) => replaceDrawnMission(w, player, missionIndex));
}

/** SMM.can_voluntarily_discard (SMM:566-602). */
export function canVoluntarilyDiscard(state: Dict, player: number, missionIndex: number): { allowed: boolean; reason: string } {
  const st = dictOf(dictOf(get(dictOf(get(state, 'secondary_missions', {})), 'player_state', {}))[String(player)]);
  if (get<unknown>(st, 'mode', 'tactical') === 'fixed') return { allowed: false, reason: 'Fixed Missions cannot be discarded' };
  const active = Array.isArray(st.active) ? st.active : [];
  if (missionIndex < 0 || missionIndex >= active.length) return { allowed: false, reason: 'Invalid mission index' };
  const scored = gdIntOf(get(active[missionIndex], 'vp_scored_this_turn', 0));
  if (scored > 0) return { allowed: false, reason: `Already scored ${scored} VP this turn — an achieved card cannot be discarded for CP` };
  // GODOT DEFECT DISCARD-BEFORE-SCORE: a card whose VP are booked as the turn ends can be thrown away first. Fixed: first
  // the met cards are scored, then others may be discarded; only a card the player holds back is still theirs to discard.
  const due = gdIntOf(get(active[missionIndex], 'pending_score_vp', 0));
  if (due > 0 && get<unknown>(active[missionIndex], 'score_held', false) !== true && !godotDefectOn(state, 'DISCARD-BEFORE-SCORE')) {
    return { allowed: false, reason: `It scores ${due} VP as this turn ends. To discard it instead, choose Hold first` };
  }
  return { allowed: true, reason: '' };
}

/** SMM.voluntary_discard (SMM:604-652): +1 CP on your own turn within the bonus-CP cap. */
export function voluntaryDiscard(w: SmmWork, player: number, missionIndex: number): { success: boolean; error?: string; discarded?: string; cp_gained?: number } {
  const st = w.ps(player);
  // the gate reads the live dump; mirror it on the working copy
  const gateState = { ...w.state, secondary_missions: w.d };
  const gate = canVoluntarilyDiscard(gateState, player, missionIndex);
  if (!gate.allowed) {
    w.log(`Player ${player} discard refused — ${gate.reason}`);
    return { success: false, error: gate.reason };
  }
  const discarded = st.active.splice(missionIndex, 1)[0];
  st.discard.push(discarded.id);
  clearWhenDrawnVisuals(w, discarded);
  let cpGained = 0;
  if (activePlayer(w.state) === player) {
    const p = dictOf(dictOf(get(w.state, 'players', {}))[String(player)]);
    if (gdIntOf(get(p, 'bonus_cp_gained_this_round', 0)) < 1) {
      const cp = get(p, 'cp', 0);
      w.applyState([{ op: 'set', path: `players.${player}.cp`, value: Number(cp) + 1 }]);
      // GameState.record_bonus_cp_gained: direct write in Godot (no diff there)
      const p2 = dictOf(dictOf(get(w.state, 'players', {}))[String(player)]);
      w.applyState([{ op: 'set', path: `players.${player}.bonus_cp_gained_this_round`, value: gdIntOf(get(p2, 'bonus_cp_gained_this_round', 0)) + 1 }]);
      cpGained = 1;
      w.log(`Player ${player} gained 1 CP for voluntary discard`);
    } else {
      w.log(`Player ${player} CP gain blocked — bonus CP cap reached this battle round`);
    }
  }
  w.emit({ type: 'secondary_mission', player, change: 'discarded', missionId: discarded.id, reason: 'voluntary' });
  w.log(`Player ${player} voluntarily discarded ${discarded.name}`);
  return { success: true, discarded: discarded.name, cp_gained: cpGained };
}

export function voluntaryDiscardTx(ctx: EngineContext, state: State, tx: Tx, player: number, missionIndex: number): ReturnType<typeof voluntaryDiscard> {
  return withSmm(ctx, state, tx, (w) => voluntaryDiscard(w, player, missionIndex));
}
