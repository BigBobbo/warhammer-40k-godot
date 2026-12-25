// Pure models behind the game screen's overlays (rendered by src/ui):
//   turn-timer HUD  — Godot Main turn timer label from NetworkManager's turn_timer_started /
//                     _update_timer warnings: who is waited on, seconds left, warning colour.
//   disconnect      — DisconnectDialog.gd (P2-41): opponent gone -> 60 s reconnection grace,
//                     then the choices Save / Continue vs AI / Claim victory (auto-claim at 0).
//   hot-seat handoff — one device, two humans: when the seat the game waits on changes,
//                     the board is covered until the next player taps "I'm Player N".

/** DisconnectDialog.RECONNECT_GRACE_SECONDS */
import { Phase } from '@w40k/engine/state';
export const RECONNECT_GRACE_S = 60;

export interface TimerMsg {
  player: number;
  /** Epoch ms. */
  deadline: number;
  warning?: number;
  autoEnded?: string;
}

export interface TimerView {
  visible: boolean;
  /** "Your turn" / "Player 2" */
  who: string;
  secondsLeft: number;
  /** "1:05" */
  text: string;
  level: 'ok' | 'warn' | 'danger';
  mine: boolean;
}

export function timerView(t: TimerMsg | null, seat: number, now: number): TimerView {
  if (t === null || !(t.deadline > 0)) return { visible: false, who: '', secondsLeft: 0, text: '', level: 'ok', mine: false };
  const s = Math.max(0, Math.ceil((t.deadline - now) / 1000));
  const mine = t.player === seat;
  return {
    visible: true,
    who: mine ? 'Your turn' : `Player ${t.player}`,
    secondsLeft: s,
    text: `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`,
    level: s <= 10 ? 'danger' : s <= 30 ? 'warn' : 'ok',
    mine,
  };
}

export type DisconnectChoice = 'save' | 'continue_ai' | 'claim_victory';

export interface DisconnectState {
  /** The opponent seat that dropped (0: none). */
  player: number;
  since: number;
  /** The local player chose (or the grace ran out: claim_victory). */
  resolved: DisconnectChoice | 'reconnected' | null;
}

export const NO_DISCONNECT: DisconnectState = { player: 0, since: 0, resolved: null };

/** A presence message: the opponent left -> the grace starts; back -> it closes. */
export function onPresence(d: DisconnectState, mySeat: number, player: number, connected: boolean, now: number): DisconnectState {
  if (player === mySeat || player <= 0) return d;
  if (!connected) return d.player === player && d.resolved === null ? d : { player, since: now, resolved: null };
  return d.player === player && d.resolved === null ? { ...d, resolved: 'reconnected' } : d;
}

export interface DisconnectView {
  open: boolean;
  header: string;
  status: string;
  countdown: string;
  secondsLeft: number;
  expired: boolean;
}

export function disconnectView(d: DisconnectState, now: number): DisconnectView {
  if (d.player === 0 || d.resolved !== null) return { open: false, header: '', status: '', countdown: '', secondsLeft: 0, expired: false };
  const left = Math.max(0, Math.ceil(RECONNECT_GRACE_S - (now - d.since) / 1000));
  return {
    open: true,
    header: 'CONNECTION LOST',
    status: `Player ${d.player} has disconnected.`,
    countdown: left > 0 ? `Waiting for reconnection... ${left}s remaining` : 'Reconnection window expired.',
    secondsLeft: left,
    expired: left === 0,
  };
}

/** The grace ran out with no choice: DisconnectDialog auto-claims victory. */
export function graceExpired(d: DisconnectState, now: number): boolean {
  return d.player !== 0 && d.resolved === null && now - d.since >= RECONNECT_GRACE_S * 1000;
}

/**
 * P2-41 "Continue in single-player" (Main.gd _on_disconnect_continue_single_player): the AI takes the departed
 * player's seat (AIPlayer.ai_players[disconnected] = true, the other false) and the game goes on offline.
 * `gone` 0 or unknown: the seat that is not mine. Throws if it names my own seat.
 */
export function continueAloneSeat(mySeat: number, gone: number): 1 | 2 {
  const ai = gone === 1 || gone === 2 ? gone : mySeat === 1 ? 2 : 1;
  if (ai === mySeat) throw new Error(`continue in single-player: the departed seat ${gone} is this player's own (P${mySeat})`);
  return ai;
}

/** Main.gd's toast after the switch. */
export function continueAloneNote(aiSeat: number): string {
  return `Continuing in single-player — Player ${aiSeat} is now AI`;
}

/** The other seat's reactive decisions Godot covers the board for (MA-42 show_reactive_stratagem_waiting), by room decision kind. */
export const REACTIVE_WAIT_LABELS: { readonly [kind: string]: string } = {
  stratagem_window: 'stratagem',
  reactive_stratagem: 'Reactive Stratagem',
  fire_overwatch: 'Fire Overwatch',
  rapid_ingress: 'Rapid Ingress',
  heroic_intervention: 'Heroic Intervention',
  counter_offensive: 'Counter-Offensive',
};

export interface OpponentDecidingView {
  player: number;
  kind: string;
  title: string;
  detail: string;
}

/**
 * Online only (Main._on_stratagem_window_opened: a networked game whose window belongs to the other seat; the reactive
 * dialogs' MA-42 calls): the board is blocked while the seat the room waits on answers one of its reactive decisions
 * ("Waiting for opponent's <name> decision..."). null: nothing to block. `waiting` = the client's decisions another
 * seat is making (NetClient.waiting).
 */
export function opponentDeciding(mySeat: number, waitingOn: number, waiting: Iterable<{ kind: string; player: number }>, opponentOnline = true): OpponentDecidingView | null {
  // an opponent who is not connected cannot decide: no blocker — the host's lobby panel (the new relay code and invite)
  // or the guest's host-gone panel must show instead, or the opponent can never rejoin (Z3 z3-full-online SEED 24: the
  // host restarted during P2's movement_phase_start window and stayed behind "Waiting for opponent's ... decision")
  if (!opponentOnline) return null;
  if (waitingOn <= 0 || waitingOn === mySeat) return null;
  for (const w of waiting) {
    if (w.player !== waitingOn || w.player === mySeat) continue;
    const name = REACTIVE_WAIT_LABELS[w.kind];
    if (name === undefined) continue;
    return { player: w.player, kind: w.kind, title: `Waiting for opponent's ${name} decision...`, detail: 'Your opponent is deciding — the game continues when they respond.' };
  }
  return null;
}

export interface HandoffState {
  /** The seat currently shown (whose eyes are on the board). */
  showing: number;
  /** The board is covered, waiting for this seat to take the device (0: not covered). */
  pending: number;
}

/**
 * Hot-seat: after a result, the game waits on `waitingOn`. A different human seat than the
 * one showing -> cover the board for it (AI seats never get the device). With the cover off
 * (Settings: "cover the board between seats" unchecked) the screen switches to that seat at once:
 * no "pass the device" step, but the seat that must act is the one shown (Godot hot-seat).
 */
export function handoffAfter(h: HandoffState, waitingOn: number, isHuman: (p: number) => boolean, enabled: boolean, reactive = false): HandoffState {
  if (waitingOn <= 0 || !isHuman(waitingOn)) return h;
  if (waitingOn === h.showing) return h.pending === 0 ? h : { ...h, pending: 0 };
  // a reactive decision (`reactive`, see reactiveSeatChange): Godot's HandoffManager deliberately shows no handoff screen
  // (HandoffManager.gd:20-22 — saves, overwatch, heroic intervention, fight alternation): the deciding seat's dialog is
  // on the shared screen at once, and the game goes back to the active player the same way
  if (!enabled || reactive) return { showing: waitingOn, pending: 0 };
  return { showing: h.showing, pending: waitingOn };
}

/**
 * Is a hot-seat seat change reactive (no handoff screen)? Godot's HandoffManager covers the board only at the seams
 * where the other human takes the controls: a player turn's start (turn_started, COMMAND entry), the Formations
 * swap and Deployment entry. In a battle round (COMMAND..SCORING) a change of seat while the active player stays
 * the same is a reactive decision of the other player (a stratagem window, saves, Heroic Intervention, the fight's
 * alternation) or the way back from one: switched, not covered. Before the battle (Formations, roll-offs,
 * Deployment) every change is covered, as the app did (the Formations declarations are secret).
 */
export function reactiveSeatChange(phase: number, active: number, activeBefore: number): boolean {
  return phase >= Phase.COMMAND && phase <= Phase.SCORING && active === activeBefore;
}

/** The covered seat tapped "I'm Player N". */
export function handoffTaken(h: HandoffState): HandoffState {
  return h.pending === 0 ? h : { showing: h.pending, pending: 0 };
}

/** Surrender confirmation text (Main._on_surrender_button_pressed). */
export const SURRENDER_CONFIRM = 'Are you sure you want to surrender?\nYour opponent will be declared the winner.';

/** GameOverDialog's headline for the local seat. */
export function gameOverText(winner: number, reason: string, seat: number): { title: string; detail: string } {
  const why: { [r: string]: string } = { concede: 'by surrender', turn_timeout: 'on turn timeouts', disconnect: 'by disconnect', vp: 'on victory points' };
  const how = why[reason] ?? (reason ? `(${reason.replace(/_/g, ' ')})` : '');
  if (winner === 0) return { title: 'Draw', detail: `The game ended in a draw ${how}`.trim() };
  if (seat > 0) return { title: winner === seat ? 'Victory!' : 'Defeat', detail: `Player ${winner} wins ${how}`.trim() };
  return { title: `Player ${winner} wins`, detail: how };
}
