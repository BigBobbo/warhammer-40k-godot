// The AI SUGGESTION path (the board's K card): what the AI would do for the player who owes the
// current decision, as a pure preview, and carrying it out when the player accepts it.
//
//   AIDecisionMaker.suggest_action (:3491)            suggestAction
//   AIDecisionMaker._suggest_in_progress_move (:3547) suggestInProgressMove
//   AIDecisionMaker._attach_rule_based_record (:3608) attachRuleBasedRecord (+ _action_key, _describe_available_action)
//   AIDecisionMaker.suggest_pending_window (:3648)    suggestPendingWindow
//   AIPlayer.request_suggestion (:822)                requestSuggestion (+ last_suggestion_meta)
//   AIPlayer.can_accept_suggestion / accept_suggestion / _run_accepted_suggestion (:936-1040)
//                                                     canAcceptSuggestion / acceptSuggestion
//
// A suggestion changes nothing the game or the live AI relies on: the planning caches are saved
// and restored (_snapshot_planning_state / _restore_planning_state), the AI's random stream is
// replaced by a preview generator for the duration (withSuggestRng: a copy of the seeded live
// one, or one seeded from the board), and the state is only read (the engine queries an AI
// decision makes are write-free; test/suggest.test.ts checks hash, RNG and memory).

import type { EngineContext, State } from '@w40k/engine/core';
import { stringifyGodotJson } from '@w40k/engine/state';
import { Phase } from '@w40k/engine/state';
import { getPendingStratagemWindow, hasPendingStratagemWindow } from '@w40k/engine/engine/windows';
import { ledger } from '@w40k/engine/rules';
import { shootingFor } from '@w40k/engine/phases/shooting';
import type { AiContext } from './context.ts';
import { decide } from './decide.ts';
import { get, gdInt, isEmpty, truthy, type Dict } from './gd.ts';
import { str } from '@w40k/engine/compat';
import { cloneValue } from '@w40k/engine/core';
import { AI_CONSTS } from './params.defaults.ts';
import { restorePlanningState, snapshotPlanningState } from './memory.ts';
import { godotDefect } from '@w40k/engine/engine';
import { withSuggestRng } from './rng.ts';
import type { BoardSeedFn } from './rng.ts';
import { dn } from './util.ts';
import { decideWindowStratagem } from './reactive/window.ts';
import { evaluateReactiveStratagem } from './reactive/evaluators.ts';
import { executeAiMovement, recomputeDestinationsForCap, tryStageAndConfirm } from './driver/movement.ts';
import type { AiDriver } from './driver/loop.ts';
import { executeAiScoutMovement } from './driver/scout.ts';
import { availableActions } from './driver/available.ts';
import { fightSelectingPlayer } from './driver/gates.ts';

import { ACCEPT_FLAG } from './driver/movement.ts';
/** AIPlayer.ACCEPT_FLAG ("_accepted_suggestion", AIPlayer.gd:934): marks an action the player accepted from the K card. */
export { ACCEPT_FLAG };

const PHASE_DISPLAY_NAMES: Readonly<Record<number, string>> = {
  [Phase.FORMATIONS]: 'Formations', [Phase.DEPLOYMENT]: 'Deployment', [Phase.SCOUT]: 'Scout Moves', [Phase.ROLL_OFF]: 'Roll-Off',
  [Phase.FIRST_TURN_ROLLOFF]: 'First-Turn Roll-Off', [Phase.COMMAND]: 'Command', [Phase.MOVEMENT]: 'Movement', [Phase.SHOOTING]: 'Shooting',
  [Phase.CHARGE]: 'Charge', [Phase.FIGHT]: 'Fight', [Phase.SCORING]: 'Scoring', [Phase.MORALE]: 'Morale',
};

// ── suggest_action ──────────────────────────────────────────────────────

/**
 * AIDecisionMaker.suggest_action(phase, snapshot, available_actions, player, focus_unit_id): the
 * decision decide() would return (with _ai_thinking_steps / _ai_decision_records /
 * _ai_thinking_context), the UNIT-ORDER note (_ai_unit_order) and the rule-based record, without
 * changing the live AI's planning caches or random stream. `focus` (K card per-unit cycling): what
 * the plan has THAT unit do.
 *
 * GODOT DEFECT AI4-SUGGEST-ALTS (copied): `_shooting_alternatives` is not in
 * _snapshot_planning_state, and _emit_shooting_records consumes it (erase), so a preview in
 * the SHOOTING phase eats the stash the live AI's next decision (or the next preview) would
 * have used: the decision is the same, its alternative-target records are not.
 */
export function suggestAction(c: AiContext, phase: number, snapshot: Dict, available: readonly Dict[], player: number, focus = '', boardSeed?: BoardSeedFn): Dict {
  const m = c.mem;
  const saved = snapshotPlanningState(m);
  // GODOT DEFECT AI4-SUGGEST-ALTS: fixed behind the switch, the preview also saves and restores the alternatives stash
  // (a deep copy of the Map), so a SHOOTING preview leaves the live AI's next records (and the next preview's) intact.
  const savedAlts = godotDefect(c.engine, 'AI4-SUGGEST-ALTS') ? null : structuredClone(m.persist.shootingAlternatives);
  let decision: Dict = {};
  withSuggestRng(m, phase, player, () => stringifyGodotJson(get(snapshot, 'units', {})), () => {
    const g = m.rng.gen!;
    c.log(`AIDecisionMaker: suggest_action preview RNG ${m.rng.seeded ? 'copied from the seeded live AI' : 'seeded from the board'} (seed ${String(g.seed)}, state ${String(g.state)})`);
    m.persist.suggestFocusUnitId = focus;
    m.persist.lastUnitOrder = {};
    if (phase === Phase.MOVEMENT) decision = suggestInProgressMove(c, snapshot, available, player);
    if (isEmpty(decision)) decision = decide(c, phase, snapshot, available, player);
    m.persist.suggestFocusUnitId = '';
  }, undefined, boardSeed);
  restorePlanningState(m, saved);
  if (savedAlts !== null) m.persist.shootingAlternatives = savedAlts;
  // UNIT-ORDER: say which unit acts and why it goes first (K card), only when the decision really
  // is about one of the ordered units.
  const actor = str(get(decision, 'actor_unit_id', get(decision, 'unit_id', '')));
  const order = m.persist.lastUnitOrder;
  if (!isEmpty(order) && actor !== '') {
    const inOrder = ((get(order, 'order', []) ?? []) as Dict[]).some((e) => str(get(e, 'unit_id', '')) === actor);
    if (inOrder) {
      const uo = structuredClone(order) as Dict;
      uo.acting_unit_id = actor;
      if (focus !== '' && actor === focus) uo.focused = true;
      decision._ai_unit_order = uo;
    }
  }
  m.persist.lastUnitOrder = {};
  attachRuleBasedRecord(c, decision, snapshot, available);
  return decision;
}

/**
 * _suggest_in_progress_move: a move the player began themselves leaves only Confirm / Reset for
 * that unit; plan THAT unit as if its move were just starting and say where the AI would take it.
 * `activeMoves` is MovementPhase.active_moves (the engine's phase_state.movement.active_moves).
 *
 * GODOT DEFECT AI4-SUGGEST-DISEMBARK (copied): after a disembark the phase offers
 * CONFIRM_UNIT_MOVE for the disembarked unit with no active move behind it; this still answers
 * an "in-progress" plan, and Accept's RESET_UNIT_MOVE and every STAGE_MODEL_MOVE are refused
 * ("No active move for unit") — "The AI's planned positions could not be placed". In the TS port the disembark opens a
 * NORMAL active move (nothing staged): it is Accept's RESET_UNIT_MOVE that removes it; fixed there (runAcceptedSuggestion).
 */
export function suggestInProgressMove(c: AiContext, snapshot: Dict, available: readonly Dict[], player: number): Dict {
  let uid = '';
  for (const a of available) {
    if (str(get(a, 'type', '')) === 'CONFIRM_UNIT_MOVE') {
      uid = str(get(a, 'actor_unit_id', get(a, 'unit_id', '')));
      break;
    }
  }
  if (uid === '') return {};
  const live = c.gameState.state as Dict;
  const move = (get(get(get(get(live, 'phase_state', {}), 'movement', {}), 'active_moves', {}), uid, {}) ?? {}) as Dict;
  const mode = str(get(move, 'mode', 'NORMAL'));
  const beginType = ({ NORMAL: 'BEGIN_NORMAL_MOVE', ADVANCE: 'BEGIN_ADVANCE', FALL_BACK: 'BEGIN_FALL_BACK' } as Record<string, string>)[mode] ?? 'BEGIN_NORMAL_MOVE';
  const unitName = dn(get(get(snapshot, 'units', {}), uid, {}), uid);
  const staged = ((get(move, 'staged_moves', []) ?? []) as unknown[]).length;
  const offerTypes = [beginType];
  if (beginType === 'BEGIN_ADVANCE') offerTypes.push('BEGIN_NORMAL_MOVE');
  const offered = offerTypes.map((t) => ({ type: t, actor_unit_id: uid }));
  const plan = decide(c, Phase.MOVEMENT, snapshot, offered, player);
  if (!offerTypes.includes(str(get(plan, 'type', ''))) || str(get(plan, 'actor_unit_id', '')) !== uid) {
    c.log(`AIDecisionMaker: suggestion for in-progress move of ${uid} found no plan (got ${str(get(plan, 'type', ''))}) — suggesting confirm`);
    return {};
  }
  const cap = Number(get(move, 'move_cap_inches', 0.0));
  let rollNote = '';
  if (mode === 'ADVANCE' && cap > 0.0 && str(get(plan, 'type', '')) === 'BEGIN_ADVANCE') {
    const unit = get(get(snapshot, 'units', {}), uid, {}) as Dict;
    const dests = recomputeDestinationsForCap(c, player, uid, unit, plan, cap, snapshot);
    if (!isEmpty(dests)) {
      plan._ai_model_destinations = dests;
      rollNote = ` (planned for your Advance roll of ${gdInt(get(move, 'advance_roll', 0))} — ${cap.toFixed(0)}" total)`;
      c.log(`AIDecisionMaker: suggestion re-planned in-progress advance of ${uid} for actual cap ${cap.toFixed(1)}"`);
    }
  }
  if (mode === 'ADVANCE' && rollNote === '') rollNote = ` (within your Advance roll of ${gdInt(get(move, 'advance_roll', 0))} — ${cap.toFixed(0)}" total)`;
  const desc = str(get(plan, '_ai_description', `${unitName} moves`)) + rollNote;
  const nextStep = staged === 0 ? 'Move its models that way, then Confirm Move.' : `${staged} model(s) already placed — adjust them (or Reset Unit Move), then Confirm Move.`;
  plan._ai_description = `${unitName}'s move is in progress — AI plan: ${desc}. ${nextStep}`;
  plan._ai_in_progress_move = true;
  c.log(`AIDecisionMaker: suggestion for in-progress ${mode} move of ${uid} -> ${desc}`);
  return plan;
}

/** _action_key(a) */
export function actionKey(a: Dict): string {
  const who = str(get(a, 'actor_unit_id', get(a, 'unit_id', get(a, 'target_unit_id', ''))));
  return `${str(get(a, 'type', ''))}|${who}|${str(get(a, 'stratagem_id', get(a, 'mission_index', '')))}`;
}

/** _describe_available_action(a, snapshot) */
export function describeAvailableAction(c: AiContext, a: Dict, snapshot: Dict): string {
  const t = str(get(a, 'type', '')).replaceAll('_', ' ').toLowerCase();
  const sid = str(get(a, 'stratagem_id', ''));
  if (sid !== '') return `Use stratagem ${str(get(c.stratagems.getStratagem(sid), 'name', sid))}`;
  const uid = str(get(a, 'actor_unit_id', get(a, 'unit_id', '')));
  if (uid !== '') return `${ledger.gdCapitalize(t)} — ${dn(get(get(snapshot, 'units', {}), uid, {}), uid)}`;
  return ledger.gdCapitalize(t);
}

/**
 * _attach_rule_based_record: a decision taken by a fixed chain of checks (no scored record) gets a
 * "rule_based" record of what was picked and what else was available (suggestion only).
 */
export function attachRuleBasedRecord(c: AiContext, decision: Dict, snapshot: Dict, available: readonly Dict[]): void {
  if (isEmpty(decision)) return;
  const sideTypes = AI_CONSTS._SIDE_RECORD_TYPES.value as readonly string[];
  for (const r of (get(decision, '_ai_decision_records', []) ?? []) as Dict[]) {
    if (!sideTypes.includes(str(get(r, 'decision_type', '')))) return; // a real scored record exists
  }
  const chosenKey = actionKey(decision);
  const cands: Dict[] = [{ description: str(get(decision, '_ai_description', get(decision, 'type', ''))), score: 1.0, key: chosenKey }];
  const seen = new Set<string>([chosenKey]);
  for (const a of available) {
    const k = actionKey(a);
    if (seen.has(k)) continue;
    seen.add(k);
    cands.push({ description: describeAvailableAction(c, a, snapshot), score: 0.0, key: k });
  }
  if (cands.length < 2) return; // nothing else was possible: the card says so from the meta
  const recs = [...((get(decision, '_ai_decision_records', []) ?? []) as Dict[])];
  recs.unshift({ decision_type: 'rule_based', unit_id: '', unit_name: '', candidates: cands.slice(0, 16), chosen_index: 0, parameters_used: {}, context: { options_considered: cands.length } });
  decision._ai_decision_records = recs;
}

// ── suggest_pending_window ──────────────────────────────────────────────

const section = (state: Dict, key: string): Dict => (get(get(state, 'phase_state', {}), key, {}) ?? {}) as Dict;

/**
 * AIDecisionMaker.suggest_pending_window(phase): answer the pending stratagem window / shooting
 * reactive window for the player who owes it. {decider, decision} or {} (nothing pending).
 */
export function suggestPendingWindow(c: AiContext, engine: EngineContext, state: State): { decider: number; decision: Dict } | Record<string, never> {
  const m = c.mem;
  let decider = 0;
  let result: Dict = {};
  const saved = snapshotPlanningState(m);
  m.caches.thinkingSteps.length = 0;
  m.caches.decisionRecords.length = 0;
  m.persist.thinkingContext = {};
  const s = state as Dict;
  if (get(s, 'phase_state', null) !== null && hasPendingStratagemWindow(state)) {
    const w = getPendingStratagemWindow(state) as Dict;
    decider = gdInt(get(w, 'player', 0));
    const wid = str(get(w, 'window_id', ''));
    const d = decideWindowStratagem(c, decider, wid, (get(w, 'offers', []) ?? []) as Dict[], (get(w, 'ctx', {}) ?? {}) as Dict);
    if (truthy(get(d, 'use', false))) {
      if (!Object.hasOwn(d, 'name')) {
        for (const o of (get(w, 'offers', []) ?? []) as Dict[]) if (str(get(o, 'stratagem_id', '')) === str(get(d, 'stratagem_id', ''))) d.name = str(get(o, 'name', ''));
      }
      const tid = str(get(d, 'target_unit_id', ''));
      const tu = get(get(c.gameState.state, 'units', {}), tid, {});
      result = {
        type: 'USE_WINDOW_STRATAGEM', player: decider, window_id: wid, stratagem_id: str(get(d, 'stratagem_id', '')), target_unit_id: tid,
        context: get(d, 'context', {}),
        _ai_description: `Use ${str(get(d, 'name', get(d, 'stratagem_id', '')))} on ${dn(tu, tid)} (${wid.replaceAll('_', ' ')} window)`,
      };
    } else {
      result = { type: 'DECLINE_WINDOW_STRATAGEM', player: decider, window_id: wid, _ai_description: `Decline the ${wid.replaceAll('_', ' ')} stratagem window` };
    }
  } else if (Number(get(get(s, 'meta', {}), 'phase', -1)) === Phase.SHOOTING && truthy(get(section(s, 'shooting'), 'awaiting_reactive_stratagem', false))) {
    const active = gdInt(get(get(s, 'meta', {}), 'active_player', 1));
    decider = active === 1 ? 2 : 1;
    const opp = shootingFor(engine, state, null).checkReactiveStratagems() as Dict;
    result = evaluateReactiveStratagem(c, decider, (get(opp, 'available_stratagems', []) ?? []) as Dict[], (get(opp, 'target_unit_ids', []) ?? []) as unknown[], c.gameState.state as Dict);
  }
  if (!isEmpty(result)) {
    if (m.caches.thinkingSteps.length > 0) result._ai_thinking_steps = m.caches.thinkingSteps.slice();
    if (m.caches.decisionRecords.length > 0) result._ai_decision_records = structuredClone(m.caches.decisionRecords);
  }
  restorePlanningState(m, saved);
  if (isEmpty(result)) return {};
  return { decider, decision: result };
}

// ── AIPlayer.request_suggestion ─────────────────────────────────────────

export interface SuggestionOptions {
  /** AIPlayer._processing_turn: the AI is taking its own turn (a suggestion is refused). */
  processingTurn?: boolean;
  /** Fight phase: the alternating-activation selecting player (AIPlayer._get_fight_phase_selecting_player), 0 = none. */
  fightSelectingPlayer?: number;
  /** PhaseManager.get_available_actions() (default: the engine's for the current phase). */
  available?: Dict[];
  /** GameState.create_snapshot(false) (default: the live state). */
  snapshot?: Dict;
  /** The board seed of an unseeded suggestion (rng.ts BoardSeedFn; default: Godot's formula over stringifyGodotJson(units)). */
  boardSeed?: BoardSeedFn;
  /** _log_ai_thinking_block / _log_ai_thinking (the game log's thinking card). */
  logThinking?: (player: number, header: string, steps: readonly unknown[], context: Dict) => void;
}

export interface Suggestion {
  decision: Dict;
  /** AIPlayer.last_suggestion_meta */
  meta: Dict;
}

/**
 * AIPlayer.request_suggestion(focus_unit_id): what the AI would do for the player who owes the
 * current decision (the active player; the Fight phase's selecting player; the owner of a pending
 * stratagem / reactive window; a Charge-phase defender window's owner). Pure preview: dispatches
 * nothing. `c` is the AI context over the live state.
 */
export function requestSuggestion(c: AiContext, engine: EngineContext, state: State, availableActions: (engine: EngineContext, state: State) => Dict[], focus = '', o: SuggestionOptions = {}): Suggestion {
  const s = state as Dict;
  const meta0 = get(s, 'meta', {}) as Dict;
  const say = (player: number, text: string): void => (o.logThinking ? o.logThinking(player, text, [], {}) : c.log(`AIPlayer: [P${player} thinking] ${text}`));
  if (o.processingTurn === true) {
    const meta = { empty_reason: 'Suggestion unavailable — the AI is currently taking its turn.' };
    say(gdInt(get(meta0, 'active_player', 1)), meta.empty_reason);
    return { decision: {}, meta };
  }
  let player = gdInt(get(meta0, 'active_player', 1));
  const phase = Number(get(meta0, 'phase', -1));
  if (phase === Phase.FIGHT && (o.fightSelectingPlayer ?? 0) > 0) player = o.fightSelectingPlayer!;
  // A pending stratagem window / shooting reactive window is the decision the game waits on.
  let windowOwner = 0;
  if (get(s, 'phase_state', null) !== null && hasPendingStratagemWindow(state)) windowOwner = gdInt(get(getPendingStratagemWindow(state) as Dict, 'player', 0));
  else if (phase === Phase.SHOOTING && truthy(get(section(s, 'shooting'), 'awaiting_reactive_stratagem', false))) windowOwner = gdInt(get(meta0, 'active_player', 1)) === 1 ? 2 : 1;
  // Charge-phase defender windows: ask as their owner.
  let chargeOwner = 0;
  if (windowOwner <= 0 && phase === Phase.CHARGE) {
    const cp = section(s, 'charge');
    const hiPending = get(cp, 'heroic_intervention_pending_charge', {});
    if (truthy(get(cp, 'awaiting_fire_overwatch', false))) chargeOwner = gdInt(get(cp, 'fire_overwatch_player', 0));
    else if (truthy(get(cp, 'awaiting_heroic_intervention', false))) chargeOwner = gdInt(get(cp, 'heroic_intervention_player', 0));
    else if (str(get(cp, 'heroic_intervention_unit_id', '')) !== '' && hiPending !== null && typeof hiPending === 'object' && Object.keys(hiPending as Dict).length > 0) chargeOwner = gdInt(get(cp, 'heroic_intervention_player', 0));
  }
  if (windowOwner > 0) player = windowOwner;
  else if (chargeOwner > 0) player = chargeOwner;
  const snapshot = o.snapshot ?? (s as Dict);
  const available = o.available ?? availableActions(engine, state);
  const phaseName = PHASE_DISPLAY_NAMES[phase] ?? 'Unknown';
  const round = get(meta0, 'battle_round', 1);
  if (available.length === 0 && windowOwner <= 0) {
    const meta = { player, phase_name: phaseName, round, empty_reason: 'No actions available to suggest right now.' };
    say(player, meta.empty_reason);
    return { decision: {}, meta };
  }
  const types: string[] = [];
  for (const a of available) {
    const t = str(get(a, 'type', ''));
    if (!types.includes(t)) types.push(t);
  }
  const meta: Dict = { player, phase_name: phaseName, round, available_count: available.length, available_types: types, focus_unit_id: focus };
  let decision: Dict = {};
  if (windowOwner > 0) {
    const win = suggestPendingWindow(c, engine, state);
    if (!isEmpty(win)) {
      decision = (win as { decision: Dict }).decision;
      meta.window = true;
      meta.available_count = -1;
      meta.available_types = [];
    }
  }
  if (isEmpty(decision)) decision = suggestAction(c, phase, snapshot, available, player, focus, o.boardSeed);
  if (isEmpty(decision)) {
    meta.empty_reason = 'The AI could not find a recommended action here.';
    say(player, meta.empty_reason as string);
    return { decision: {}, meta };
  }
  const description = str(get(decision, '_ai_description', str(get(decision, 'type', 'unknown'))));
  const header = `Suggestion (${phaseName}): ${description}`;
  if (o.logThinking) o.logThinking(player, header, (get(decision, '_ai_thinking_steps', []) ?? []) as unknown[], (get(decision, '_ai_thinking_context', {}) ?? {}) as Dict);
  c.log(`AIPlayer: Suggestion for P${player} in ${phaseName} phase -> ${description}`);
  return { decision, meta };
}

// ── accept_suggestion ───────────────────────────────────────────────────

/** What acceptSuggestion runs the action through: the AI driver's own execution path. */
export interface AcceptDriver {
  readonly c: AiContext;
  isAi(player: number): boolean;
  /** NetworkIntegration.route_action */
  submit(action: Dict): { success: boolean; error?: string; errors?: unknown; result?: Dict };
  /** _try_stage_and_confirm / _execute_ai_movement / _execute_ai_scout_movement and the pending-advance hand-off. */
  stageAndConfirm(player: number, unitId: string, destinations: Dict, description: string, waypoints: Dict): string;
  executeMovement(player: number, action: Dict): boolean;
  executeScoutMovement(player: number, action: Dict): void;
  deferMoveUntilBegun(unitId: string, action: Dict, player: number): void;
  unitName(unitId: string): string;
  /** AIPlayer._processing_turn */
  processingTurn?: boolean;
  /** NetworkManager.is_networked() */
  networked?: boolean;
}

/** AIPlayer._suggestion_decider(decision) */
function suggestionDecider(decision: Dict, meta: Dict, activePlayer: number): number {
  if (Object.hasOwn(decision, '_ai_player_override')) return gdInt(decision._ai_player_override);
  let p = gdInt(get(meta, 'player', 0));
  if (p <= 0) p = gdInt(get(decision, 'player', activePlayer));
  return p;
}

/** AIPlayer.can_accept_suggestion(decision) -> {ok, reason, player?} */
export function canAcceptSuggestion(drv: AcceptDriver, decision: Dict, meta: Dict): { ok: boolean; reason: string; player?: number } {
  if (isEmpty(decision)) return { ok: false, reason: 'There is no suggestion to accept.' };
  if (drv.processingTurn === true) return { ok: false, reason: 'The AI is taking its turn.' };
  if (drv.networked === true) return { ok: false, reason: 'Accepting suggestions is not available in online games.' };
  const player = suggestionDecider(decision, meta, gdInt(get(get(drv.c.gameState.state, 'meta', {}), 'active_player', 1)));
  if (player <= 0) return { ok: false, reason: 'Nobody owes this decision.' };
  if (drv.isAi(player)) return { ok: false, reason: 'This decision belongs to the AI — it will make it itself.' };
  if (str(get(decision, 'type', '')) === '') return { ok: false, reason: 'The suggestion has no action.' };
  return { ok: true, reason: '', player };
}

/**
 * AIPlayer.accept_suggestion(decision): carry a K-card suggestion out for the (human) player who
 * owes it, through the AI's own execution path. {success, error?, description}.
 */
export function acceptSuggestion(drv: AcceptDriver, decision: Dict, meta: Dict): Dict {
  const gate = canAcceptSuggestion(drv, decision, meta);
  if (!gate.ok) {
    drv.c.log(`AIPlayer: accept_suggestion refused — ${gate.reason}`);
    return { success: false, error: gate.reason };
  }
  const player = gate.player!;
  const action = structuredClone(decision) as Dict;
  action.player = player;
  action[ACCEPT_FLAG] = true;
  const description = str(get(action, '_ai_description', get(action, 'type', '')));
  const t = str(get(action, 'type', ''));
  drv.c.log(`AIPlayer: ACCEPT-SUGGESTION P${player} accepts ${t} (${description})`);
  const out = runAcceptedSuggestion(drv, player, action);
  out.description = description;
  if (!truthy(get(out, 'success', false))) drv.c.log(`AIPlayer: ACCEPT-SUGGESTION failed for ${t} — ${str(get(out, 'error', ''))}`);
  return out;
}

/** AIPlayer._run_accepted_suggestion(player, action) */
function runAcceptedSuggestion(drv: AcceptDriver, player: number, action: Dict): Dict {
  const t = str(get(action, 'type', ''));
  const unitId = str(get(action, 'actor_unit_id', get(action, 'unit_id', '')));
  if (truthy(get(action, '_ai_in_progress_move', false)) && Object.hasOwn(action, '_ai_model_destinations')) {
    // GODOT DEFECT AI4-SUGGEST-DISEMBARK: a disembarked unit's move (the NORMAL active move its disembark opened, nothing
    // staged) is reset first, and RESET_UNIT_MOVE removes that move, so every STAGE_MODEL_MOVE after it is refused ("No
    // active move for unit"): "The AI's planned positions could not be placed". Fixed behind the switch: with nothing
    // staged there is nothing to undo; the plan is staged onto the open move (24.11 / 11.05: a unit that disembarks
    // from a transport that has not moved can still make its Normal move).
    // (the move is open in active_moves, or still queued in _deferred_disembark_init: the disembark's call_deferred
    // set-up, which the next action's process() runs first, so a reset would create the move and remove it again)
    const live = drv.c.gameState.state as Dict;
    const movement = get(get(live, 'phase_state', {}), 'movement', {}) as Dict;
    const open = get(get(movement, 'active_moves', {}), unitId, null) as Dict | null;
    const queued = ((get(movement, '_deferred_disembark_init', []) ?? []) as unknown[]).map(String).includes(unitId);
    const nothingStaged = (open !== null && ((get(open, 'staged_moves', []) ?? []) as unknown[]).length === 0) || (open === null && queued);
    // GODOT DEFECT AI4-SUGGEST-DISEMBARK (switch): faithful resets first, as Godot
    if (godotDefect(drv.c.engine, 'AI4-SUGGEST-DISEMBARK') || !nothingStaged) drv.submit({ type: 'RESET_UNIT_MOVE', actor_unit_id: unitId, player });
    else drv.c.log(`AIPlayer: ACCEPT-SUGGESTION ${unitId}: nothing staged on its open move — no reset (AI4-SUGGEST-DISEMBARK fixed)`);
    const staged = drv.stageAndConfirm(player, unitId, get(action, '_ai_model_destinations', {}) as Dict, str(get(action, '_ai_description', '')), get(action, '_ai_model_waypoints', {}) as Dict);
    if (staged === 'success') return { success: true };
    return { success: false, error: `The AI's planned positions could not be placed — move ${drv.unitName(unitId)} by hand.` };
  }
  const r = drv.submit(action);
  if (!r.success) {
    const err = r.error ?? r.errors ?? 'Unknown error';
    return { success: false, error: Array.isArray(err) ? err.map(String).join(', ') : String(err) };
  }
  const res = (r.result ?? {}) as Dict;
  if (['BEGIN_NORMAL_MOVE', 'BEGIN_ADVANCE', 'BEGIN_FALL_BACK'].includes(t) && Object.hasOwn(action, '_ai_model_destinations')) {
    if (truthy(get(res, 'awaiting_reroll', false)) || Object.hasOwn(res, 'stratagem_window_opened')) {
      drv.deferMoveUntilBegun(unitId, action, player);
      return { success: true, deferred: true };
    }
    if (!drv.executeMovement(player, action)) return { success: false, error: `The AI's planned positions could not be placed — move ${drv.unitName(unitId)} by hand.` };
  } else if (t === 'BEGIN_SCOUT_MOVE' && Object.hasOwn(action, '_ai_scout_destinations')) {
    drv.executeScoutMovement(player, action);
  }
  return { success: true };
}

// ── the live AiDriver as the accept path ────────────────────────────────


/** acceptSuggestion's driver over an AiDriver (its route_action, movement staging and scout staging). */
export function acceptDriverFor(drv: AiDriver, o: { isAi?: (player: number) => boolean; networked?: boolean } = {}): AcceptDriver {
  return {
    c: drv.c,
    isAi: o.isAi ?? ((p) => drv.isAi(p)),
    networked: o.networked,
    submit: (a) => {
      drv.bumpActions();
      return drv.submit(a);
    },
    stageAndConfirm: (player, unitId, destinations, description, waypoints) =>
      tryStageAndConfirm(drv.c, player, unitId, destinations as never, description, new Map(), drv.unitName(unitId), waypoints, drv.moveIo),
    executeMovement: (player, action) => executeAiMovement(drv.c, player, action, drv.moveIo),
    executeScoutMovement: (player, action) => executeAiScoutMovement(drv, player, action),
    deferMoveUntilBegun: (unitId, action, player) => void drv.mem.driver.pendingAdvanceMoves.set(unitId, { decision: action, player }),
    unitName: (u) => drv.unitName(u),
  };
}

/** requestSuggestion over an AiDriver: its engine, live state and AI context; the engine's available actions. */
export function requestDriverSuggestion(drv: AiDriver, focus = '', o: Omit<SuggestionOptions, 'fightSelectingPlayer'> = {}): Suggestion {
  const sel = fightSelectingPlayer(drv.engine, drv.state);
  // GameState.create_snapshot(false): the AI reasons over a copy, so the lazy loadout stamps its
  // queries write (_loadout_checked / _loadout_version / per-model loadouts) land on the copy and
  // the preview leaves the live state untouched, whatever the driver's snapshotMode. cloneValue,
  // as Godot's duplicate(true), keeps the Godot value types (a structuredClone turns the board's
  // PackedVector2Array terrain polygons into plain {data} objects the terrain queries skip).
  const snapshot = o.snapshot ?? (cloneValue(drv.state) as Dict);
  return requestSuggestion(drv.contextFor(snapshot), drv.engine, drv.state, (e, s) => availableActions(e, s), focus, { ...o, snapshot, fightSelectingPlayer: sel });
}
