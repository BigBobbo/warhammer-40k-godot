// Human mid-action decisions (stratagem windows, re-roll prompts, secondary
// when-drawn choices, scoring prompts, ...). The engine pauses and emits a
// `decision_required` event (Godot: the phase's *_opportunity / *_required
// signal that opens a dialog); the answer is an ordinary action. The Room
// turns those events into DECISIONS: each one is sent to the seat that must
// answer (others get `waiting`), stays open until the state says it is
// resolved, is re-sent on (re)join, survives a restart, and can be answered
// by that seat with `decide` even when the action belongs to the other
// player (A Tempting Target / Marked for Death: the OPPONENT picks, the
// RESOLVE_* action is the drawer's — Godot's dialog runs on one screen; in
// Godot multiplayer the drawer's client would have had to submit it).
//
// Per kind: the response action types, the seat whose action it is, when it
// is still open (a state predicate; kinds without one close on the deciding
// seat's next answer or a phase change), and the answer a turn timeout
// gives (null: none — the timer falls back to its phase rules).

import { getPendingStratagemWindow, hasPendingStratagemWindow } from '@w40k/engine/engine/windows';
import { getActiveMissions, inDrawersCommand } from '@w40k/engine/missions/secondary';
import type { Dict } from './protocol.ts';

export interface Decision {
  /** Room-unique id ("d<seq>.<n>"). */
  id: string;
  kind: string;
  /** The seat that must answer. */
  player: number;
  /** The `player` the answering action carries (the drawer for secondary interactions). */
  actingPlayer: number;
  /** meta.phase when it opened. */
  phase: number;
  /** The engine event's payload (window offers, roll context, eligible units, ...). */
  data: Dict;
  /** Action types that answer it ([] = any). */
  responses: string[];
  /** The result that opened it. */
  openedSeq: number;
}

interface KindSpec {
  responses: (data: Dict) => string[];
  /** The seat that answers, from the event's player and data. */
  decider?: (eventPlayer: number, data: Dict) => number;
  /** The action's `player`. */
  acting?: (eventPlayer: number, data: Dict) => number;
  /** Still open? (undefined: no state predicate — see header). */
  open?: (state: Dict, d: Decision) => boolean;
  /** With `open`: also closed by the deciding seat's answer (a prompt the state keeps describing after it was answered). */
  closesOnAnswer?: boolean;
  /** A key that identifies the same decision re-emitted (dedupe). */
  key?: (data: Dict) => string;
  /** The timeout answer (null: none); `state` is the room's (a decision past its offer answers differently). */
  timeout?: (d: Decision, state?: Dict) => Dict | null;
  /**
   * An AI seat's open decision holds the turn (Room.waitingOn) only while this is true (undefined: always).
   * A HUMAN seat's always holds it (the dialog is modal on its screen).
   */
  aiHolds?: (state: Dict) => boolean;
}

/** Any phase_state section (base, command, movement, charge, ...) with one of these flags set. */
const flagged = (...flags: string[]) => (state: Dict): boolean => {
  for (const sec of Object.values((state.phase_state ?? {}) as Dict)) {
    if (sec === null || typeof sec !== 'object') continue;
    for (const f of flags) if ((sec as Dict)[f] === true) return true;
  }
  return false;
};

/** Any phase_state section satisfying `pred`. */
const anySection = (state: Dict, pred: (sec: Dict) => boolean): boolean =>
  Object.values((state.phase_state ?? {}) as Dict).some((sec) => sec !== null && typeof sec === 'object' && pred(sec as Dict));

const fixed = (...types: string[]) => (): string[] => types;
const decline = (type: string, ...keys: string[]) => (d: Decision): Dict => {
  const a: Dict = { type, player: d.actingPlayer, auto_timeout: true };
  for (const k of keys) if (d.data[k] !== undefined) a[k] = d.data[k];
  return a;
};

/** CommandController._on_when_drawn_requires_interaction: the opponent picks units / an objective, the drawer a Beacon unit. */
const INTERACTION_ACTION: { [interactionType: string]: string } = {
  opponent_selects_units: 'RESOLVE_MARKED_FOR_DEATH',
  opponent_selects_objective: 'RESOLVE_TEMPTING_TARGET',
  drawer_selects_unit: 'RESOLVE_BEACON_UNIT',
};
const drawerOf = (eventPlayer: number, data: Dict): number => Math.trunc(Number(data.drawer ?? eventPlayer));
const other = (p: number): number => (p === 1 ? 2 : 1);

export const DECISION_KINDS: { readonly [kind: string]: KindSpec } = {
  stratagem_window: {
    responses: fixed('USE_WINDOW_STRATAGEM', 'DECLINE_WINDOW_STRATAGEM'),
    // the same window id AND the same decider: both players can be offered a window at the same timing (Y4's repro:
    // P1's movement_phase_end, declined, then P2's queued movement_phase_end) — P1's must close when P2's opens, or
    // the room keeps waiting on P1 (a human decision goes first) and the game deadlocks
    open: (state, d) => {
      if (!hasPendingStratagemWindow(state)) return false;
      const w = getPendingStratagemWindow(state);
      if (String(w?.window_id ?? '') !== String(d.data.window_id ?? '')) return false;
      const decider = Math.trunc(Number(w?.player ?? 0));
      return decider === 0 || decider === d.player;
    },
    key: (data) => String(data.window_id ?? ''),
    timeout: decline('DECLINE_WINDOW_STRATAGEM', 'window_id'),
  },
  command_reroll: {
    responses: fixed('USE_COMMAND_REROLL', 'DECLINE_COMMAND_REROLL'),
    open: flagged('_awaiting_reroll_decision', 'awaiting_reroll_decision'),
    timeout: decline('DECLINE_COMMAND_REROLL'),
  },
  ability_reroll: {
    responses: fixed('USE_ABILITY_REROLL', 'DECLINE_ABILITY_REROLL'),
    open: flagged('awaiting_ability_reroll'),
    timeout: decline('DECLINE_ABILITY_REROLL'),
  },
  fire_overwatch: {
    responses: fixed('USE_FIRE_OVERWATCH', 'DECLINE_FIRE_OVERWATCH'),
    open: flagged('_awaiting_fire_overwatch', '_awaiting_overwatch_decision'),
    timeout: decline('DECLINE_FIRE_OVERWATCH'),
  },
  // MovementPhase.scatter_opportunity (Grot Tanks' Scatter!, OA-42): the DEFENDER picks a unit (USE_SCATTER) or declines;
  // a picked unit's reactive 6" Normal move keeps the decision open (_scatter_unit_id) until its CONFIRM_UNIT_MOVE
  // (or a RESET_UNIT_MOVE / STAGE_MODEL_MOVE on it — the defender's own moves of the unit)
  scatter: {
    responses: fixed('USE_SCATTER', 'DECLINE_SCATTER', 'STAGE_MODEL_MOVE', 'CONFIRM_UNIT_MOVE', 'RESET_UNIT_MOVE'),
    open: (state) => flagged('_awaiting_scatter')(state) || anySection(state, (sec) => typeof sec._scatter_unit_id === 'string' && sec._scatter_unit_id !== ''),
    // once a unit is picked (USE_SCATTER: _awaiting_scatter false, _scatter_unit_id set) the engine refuses DECLINE
    // ("Not awaiting Scatter! decision"): a timeout mid-move confirms the unit's move as staged (none staged: it stays),
    // the way out MovementPhase offers then — as the Heroic Intervention move's ABORT (Z1 / Y1 review of dd9f74dc5)
    timeout: (d, state) => {
      const mvs = (state?.phase_state?.movement ?? {}) as Dict;
      const sid = typeof mvs._scatter_unit_id === 'string' ? mvs._scatter_unit_id : '';
      return sid !== '' && mvs._awaiting_scatter !== true ? { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: sid, player: d.actingPlayer, auto_timeout: true } : decline('DECLINE_SCATTER')(d);
    },
    aiHolds: flagged('_awaiting_scatter'),
  },
  rapid_ingress: {
    // USE_RAPID_INGRESS picks the unit (_awaiting_rapid_ingress -> false, _rapid_ingress_unit_id set);
    // the decision stays open until PLACE_RAPID_INGRESS_REINFORCEMENT places it (or a decline)
    responses: fixed('USE_RAPID_INGRESS', 'DECLINE_RAPID_INGRESS', 'PLACE_RAPID_INGRESS_REINFORCEMENT'),
    open: (state) => flagged('_awaiting_rapid_ingress')(state) || anySection(state, (sec) => typeof sec._rapid_ingress_unit_id === 'string' && sec._rapid_ingress_unit_id !== ''),
    timeout: decline('DECLINE_RAPID_INGRESS'),
    // An AI seat routes its precomputed placement once, right after USE_RAPID_INGRESS; one the engine refuses
    // is only logged (AIPlayer._execute_rapid_ingress_sequence: no retry, no decline — the CP is spent, the
    // unit stays in reserves) and the active player's END_MOVEMENT completes the phase (Godot cf_g08 #272/#465).
    // So after the pick the AI seat's placement stage does not hold the turn; the use/decline choice does.
    aiHolds: flagged('_awaiting_rapid_ingress'),
  },
  // The engine keeps these offers in its phase locals; the decision closes with them (an offer the
  // engine drops without an answer — e.g. the fight sequence moving on — must not keep the room waiting).
  // USE_HEROIC_INTERVENTION rolls the 2D6; a success leaves the move pending (heroic_intervention_pending_charge,
  // ChargePhase offers its player APPLY_ / ABORT_HEROIC_INTERVENTION_MOVE): the decision stays open, and the game
  // waits on that player, until the move is applied or aborted.
  heroic_intervention: {
    responses: fixed('USE_HEROIC_INTERVENTION', 'DECLINE_HEROIC_INTERVENTION', 'APPLY_HEROIC_INTERVENTION_MOVE', 'ABORT_HEROIC_INTERVENTION_MOVE'),
    open: (state) => flagged('awaiting_heroic_intervention')(state) || anySection(state, (sec) => sec.heroic_intervention_pending_charge !== null && typeof sec.heroic_intervention_pending_charge === 'object' && Object.keys(sec.heroic_intervention_pending_charge as Dict).length > 0),
    // past the offer (USE_HEROIC_INTERVENTION rolled, the move pending: awaiting_heroic_intervention false) the engine
    // refuses DECLINE ("Not awaiting Heroic Intervention decision"), so a timeout mid-move would leave the room waiting on
    // the AFK defender: it gives the move up instead, the unit's "Heroic Intervention fails"
    // (ABORT_HEROIC_INTERVENTION_MOVE, ChargePhase offers it while the move is pending)
    timeout: (d, state) => {
      const hi = pendingHeroicInterventionMove(state);
      return hi !== null ? { type: 'ABORT_HEROIC_INTERVENTION_MOVE', actor_unit_id: hi.unitId, player: hi.player > 0 ? hi.player : d.actingPlayer, auto_timeout: true } : decline('DECLINE_HEROIC_INTERVENTION')(d);
    },
  },
  tank_shock: { responses: fixed('USE_TANK_SHOCK', 'DECLINE_TANK_SHOCK'), open: flagged('awaiting_tank_shock'), timeout: decline('DECLINE_TANK_SHOCK') },
  epic_challenge: {
    responses: fixed('USE_EPIC_CHALLENGE', 'DECLINE_EPIC_CHALLENGE'),
    open: (state) => anySection(state, (sec) => sec._epic_challenge_pending !== null && typeof sec._epic_challenge_pending === 'object' && Object.keys(sec._epic_challenge_pending as Dict).length > 0),
    timeout: decline('DECLINE_EPIC_CHALLENGE'),
  },
  counter_offensive: { responses: fixed('USE_COUNTER_OFFENSIVE', 'DECLINE_COUNTER_OFFENSIVE'), open: flagged('awaiting_counter_offensive'), timeout: decline('DECLINE_COUNTER_OFFENSIVE') },
  // Shooting: the defender's reactive stratagem (Smokescreen, Go to Ground, ...) after the attacker
  // picked targets — ShootingPhase reactive_stratagem_opportunity (a phase signal, see asDecisionEvent).
  reactive_stratagem: {
    responses: fixed('USE_REACTIVE_STRATAGEM', 'DECLINE_REACTIVE_STRATAGEM'),
    decider: (p, data) => (data.defending_player === undefined ? p : Math.trunc(Number(data.defending_player))),
    acting: (p, data) => (data.defending_player === undefined ? p : Math.trunc(Number(data.defending_player))),
    open: flagged('awaiting_reactive_stratagem'),
    timeout: decline('DECLINE_REACTIVE_STRATAGEM'),
  },
  // 03.03: networked, one decision per OWNER of an out-of-coherency unit (Godot ScoringController._on_coherency_removal_required
  // shows each seat only its own entries when networked; the engine raises one event for the active player with every
  // entry, split by decisionEvents below). Hot-seat / vs AI (not networked): ONE decision for the active player listing
  // every entry (Godot: one CoherencyRemovalDialog with both players' rows). Open while an owner it lists still has a
  // unit pending.
  coherency_removal: {
    responses: fixed('REMOVE_MODEL_FOR_COHERENCY'),
    open: (state, d) => {
      if (!flagged('_awaiting_coherency_removal')(state)) return false;
      const listed = new Set((Array.isArray(d.data.pending) ? (d.data.pending as Dict[]) : []).map((e) => Math.trunc(Number(e?.player ?? 0))).filter((p) => p > 0));
      if (listed.size === 0) listed.add(d.player);
      return coherencyPending(state).some((e) => listed.has(Math.trunc(Number(e?.player ?? 0))));
    },
    timeout: () => null, // 03.03 removals have no generic answer
  },
  acrobatic_escape: {
    responses: fixed('ACROBATIC_ESCAPE_VANISH', 'DECLINE_ACROBATIC_ESCAPE_VANISH'),
    key: (data) => String(data.unit_id ?? ''),
    timeout: decline('DECLINE_ACROBATIC_ESCAPE_VANISH', 'unit_id'),
  },
  end_turn_redeploy: {
    responses: fixed('END_TURN_REDEPLOY', 'DECLINE_END_TURN_REDEPLOY'),
    key: (data) => String(data.unit_id ?? ''),
    timeout: decline('DECLINE_END_TURN_REDEPLOY', 'unit_id'),
  },
  card_action: {
    responses: fixed('RESOLVE_CARD_ACTION', 'SKIP_CARD_ACTION'),
    open: flagged('_awaiting_card_action'),
    timeout: decline('SKIP_CARD_ACTION'),
  },
  // Fight sequence prompts (engine fight/flow.ts): closed by the fight locals as well as by an answer.
  fight_selection: {
    responses: () => [],
    closesOnAnswer: true,
    open: (state, d) => {
      const f = ((state.phase_state ?? {}) as Dict).fight as Dict | undefined;
      const sel = (f?._pending_fight_selection_data ?? {}) as Dict;
      if (Number(state.meta?.phase) !== d.phase || Object.keys(sel).length === 0 || Number(sel.selecting_player) !== d.player) return false;
      // the units it lists can die in the very step that asks (a destroyed neighbour's mortal wounds, seed 15460015): with none of them
      // left there is nobody to pick and the room must wait on the seat the Fight step goes on with (12.04)
      const listed = Object.keys((d.data.eligible_units ?? {}) as Dict); // the question's own list: the fight may still keep an older one
      return listed.length === 0 || listed.some((id) => (((state.units as Dict | undefined)?.[id]?.models ?? []) as Dict[]).some((m) => m.alive !== false));
    },
  },
  attack_assignment: {
    responses: () => [],
    closesOnAnswer: true,
    open: (state, d) => Number(state.meta?.phase) === d.phase && String((((state.phase_state ?? {}) as Dict).fight as Dict | undefined)?.active_fighter_id ?? '') === String(d.data.unit_id ?? '') && String(d.data.unit_id ?? '') !== '',
    key: (data) => String(data.unit_id ?? ''),
  },
  saves: {
    // The defender rolls saves for an attack (shooting / Fire Overwatch snap shot:
    // ShootingPhase / MovementPhase saves_required; melee: FightPhase). ALLOCATE_SAVES
    // is the engine-side allocation form of APPLY_SAVES / APPLY_MELEE_SAVES (the board's
    // "Roll saves"). Open while the phase holds unresolved save batches — one decision
    // spans every batch of the attack (each re-emits saves_required).
    responses: fixed('ALLOCATE_SAVES', 'APPLY_SAVES', 'APPLY_MELEE_SAVES'),
    decider: (p, data) => (data.decider === undefined ? p : Math.trunc(Number(data.decider))),
    acting: (p, data) => (data.decider === undefined ? p : Math.trunc(Number(data.decider))),
    open: (state, d) =>
      Number((state.meta as Dict | undefined)?.phase) === d.phase &&
      (flagged('awaiting_melee_saves')(state) || anySection(state, (sec) => Array.isArray(sec.pending_save_data) && sec.pending_save_data.length > 0)),
    timeout: (d) => ({ type: 'ALLOCATE_SAVES', player: d.actingPlayer, payload: {}, auto_timeout: true }),
  },
  secondary_interaction: {
    responses: (data) => (INTERACTION_ACTION[String(data.interaction_type ?? '')] === undefined ? [] : [INTERACTION_ACTION[String(data.interaction_type)]]),
    decider: (p, data) => (String(data.interaction_type ?? '') === 'drawer_selects_unit' ? drawerOf(p, data) : other(drawerOf(p, data))),
    acting: drawerOf,
    // Open while the card is pending AND it is the drawer's Command phase: Godot answers it only there (the
    // CommandController dialogs; RESOLVE_* is a CommandPhase action). A card left pending at END_COMMAND (Beacon:
    // _auto_resolve_pending_interaction has no branch for it, a turn-timer END_COMMAND) closes with the phase and
    // reopens at the drawer's next Command phase (carriedInteractionEvents: CommandController._check_pending_interactions).
    open: (state, d) =>
      inDrawersCommand(state, d.actingPlayer) &&
      getActiveMissions(state, d.actingPlayer).some((m) => String((m as Dict).id ?? '') === String(d.data.mission_id ?? '') && (m as Dict).pending_interaction === true),
    key: (data) => String(data.mission_id ?? ''),
    timeout: () => null, // END_COMMAND auto-resolves Marked for Death / A Tempting Target (CommandPhase._auto_resolve_pending_interaction); a Beacon stays pending
  },
};

/** inDrawersCommand (the Command phase of the card's drawer: where a when-drawn card is answered) is the engine's
 * (missions/secondary/interactions.ts), shared with the AI's gates and the HUD. */

/**
 * The when-drawn cards still pending for the active player in their Command phase, as the `decision_required`
 * events their draw raised (deck.ts): a card left pending at an earlier END_COMMAND (Beacon) is asked again —
 * Godot CommandController._check_pending_interactions re-shows its dialog on Command phase entry. The room opens
 * the ones it has not open already (same key).
 */
export function carriedInteractionEvents(state: Dict): Dict[] {
  const meta = (state.meta ?? {}) as Dict;
  const player = Math.trunc(Number(meta.active_player ?? 0));
  if (!inDrawersCommand(state, player)) return [];
  return (getActiveMissions(state, player) as Dict[])
    .filter((m) => m.pending_interaction === true)
    .map((m) => ({ type: 'decision_required', kind: 'secondary_interaction', player, data: { mission_id: String(m.id ?? ''), interaction_type: m.interaction_type, details: m.interaction_details ?? {} } }));
}

const GENERIC: KindSpec = { responses: () => [] };

/**
 * A kind the state cannot describe (no `open`) and any action of its seat answers (no fixed responses: GENERIC — the
 * 11e Pile In / Consolidate step halves pile_in / consolidate, sweeping_advance, codex_reactive_move). The room
 * re-evaluates it against the engine's offers when the game moves on without that seat's own action
 * (Room.updateDecisions). Not a state predicate: an `open` kind is modal (Room.submit refuses the other seats while it
 * is pending), and a 12.06 OVERRUN pile_in nobody is offered (GODOT DEFECT Y6-7) must not block the opponent's
 * END_CONSOLIDATION (net human-game cf_g01 R3 #162).
 */
export function reevaluatedByOffers(kind: string): boolean {
  const spec = kindSpec(kind);
  return spec.open === undefined && spec.responses({}).length === 0;
}

export function kindSpec(kind: string): KindSpec {
  return DECISION_KINDS[kind] ?? GENERIC;
}

/**
 * The engine event as a `decision_required` one, or null. Shooting and the
 * Fire Overwatch snap shot announce saves with the phase signal
 * `saves_required` (decider in data) where the fight phase emits a
 * decision_required of kind `saves`; both open the same decision. Shooting's
 * `reactive_stratagem_opportunity` (defending_player in data) opens a
 * `reactive_stratagem` decision.
 */
/** ScoringPhase._coherency_removal_pending (the phase locals' list of {unit_id, player, offenders, ...}). */
function coherencyPending(state: Dict): Dict[] {
  for (const sec of Object.values((state.phase_state ?? {}) as Dict)) {
    if (sec !== null && typeof sec === 'object' && Array.isArray((sec as Dict)._coherency_removal_pending)) return (sec as Dict)._coherency_removal_pending as Dict[];
  }
  return [];
}

/**
 * The decision events an engine event stands for (asDecisionEvent, then — networked — a coherency_removal split per
 * owner: each seat answers for its own units; Godot ScoringController filters the pending list by entry.player only
 * when networked. Hot-seat / vs AI keep the one event: the active player's single dialog with every row).
 * `apart`: networked, or a game in which a seat decides only for itself (ctx.seats.apart: the new AI).
 */
export function decisionEvents(raw: Dict | null | undefined, apart = true): Dict[] {
  const ev = asDecisionEvent(raw);
  if (ev === null) return [];
  if (ev.kind !== 'coherency_removal') return [ev];
  const pending = (((ev.data ?? {}) as Dict).pending ?? []) as Dict[];
  const owners = [...new Set(pending.map((e) => Math.trunc(Number(e?.player ?? 0))).filter((p) => p > 0))];
  if (owners.length === 0) return [ev];
  // not networked: one decision — the only owner's (vs AI: the human's units at the end of the AI's turn), else the
  // active player's with both players' rows (hot-seat: one dialog on the shared screen)
  if (!apart) return [owners.length === 1 ? { ...ev, player: owners[0] } : ev];
  return owners.map((p) => ({ ...ev, player: p, data: { ...((ev.data ?? {}) as Dict), pending: pending.filter((e) => Math.trunc(Number(e?.player ?? 0)) === p) } }));
}

export function asDecisionEvent(ev: Dict | null | undefined): Dict | null {
  if (ev === null || typeof ev !== 'object') return null;
  if (ev.type === 'decision_required') return ev;
  if (ev.type === 'phase_signal' && ev.name === 'saves_required') {
    const data = (ev.data ?? {}) as Dict;
    return { type: 'decision_required', kind: 'saves', player: Math.trunc(Number(data.decider ?? 0)), data };
  }
  if (ev.type === 'phase_signal' && ev.name === 'reactive_stratagem_opportunity') {
    const data = (ev.data ?? {}) as Dict;
    return { type: 'decision_required', kind: 'reactive_stratagem', player: Math.trunc(Number(data.defending_player ?? 0)), data };
  }
  return null;
}

/** The decision a `decision_required` engine event opens (not yet given an id). */
export function decisionFromEvent(ev: Dict, phase: number, seq: number): Omit<Decision, 'id'> {
  const spec = kindSpec(String(ev.kind));
  const p = Math.trunc(Number(ev.player ?? 0));
  const data = (ev.data ?? {}) as Dict;
  return {
    kind: String(ev.kind),
    player: spec.decider ? spec.decider(p, data) : p,
    actingPlayer: spec.acting ? spec.acting(p, data) : p,
    phase,
    data,
    responses: spec.responses(data),
    openedSeq: seq,
  };
}

export function decisionKey(d: Pick<Decision, 'kind' | 'actingPlayer' | 'data'>): string {
  const k = kindSpec(d.kind).key;
  return `${d.kind}|${d.actingPlayer}|${k ? k(d.data) : ''}`;
}

/**
 * Is `d` still open after a result? A kind with a state predicate asks the
 * state; one without closes when an answering action was applied (one of its
 * response types, or — any-response kinds — an action by the deciding seat)
 * or the phase changed.
 */
export function stillOpen(d: Decision, state: Dict, applied: { type: string; by: number } | null): boolean {
  const spec = kindSpec(d.kind);
  if (spec.open) {
    if (!spec.open(state, d)) return false;
    if (spec.closesOnAnswer && applied !== null && applied.by === d.player && (d.responses.length === 0 || d.responses.includes(applied.type))) return false;
    return true;
  }
  if (Number(state.meta?.phase) !== d.phase) return false;
  if (applied === null) return true;
  if (d.responses.length > 0) return !d.responses.includes(applied.type);
  return applied.by !== d.player;
}

/** The answer a timeout gives (null: none). */
export function timeoutAnswer(d: Decision, state?: Dict): Dict | null {
  const t = kindSpec(d.kind).timeout;
  return t ? t(d, state) : null;
}

/** ChargePhase's Heroic Intervention move pending (the unit, its player), else null. */
export function pendingHeroicInterventionMove(state: Dict | undefined): { unitId: string; player: number } | null {
  const ch = (state?.phase_state?.charge ?? null) as Dict | null;
  if (ch === null || typeof ch !== 'object' || ch.awaiting_heroic_intervention === true) return null;
  const unitId = String(ch.heroic_intervention_unit_id ?? '');
  const pc = ch.heroic_intervention_pending_charge;
  if (unitId === '' || pc === null || typeof pc !== 'object' || Object.keys(pc as Dict).length === 0) return null;
  return { unitId, player: Math.trunc(Number(ch.heroic_intervention_player ?? 0)) };
}
