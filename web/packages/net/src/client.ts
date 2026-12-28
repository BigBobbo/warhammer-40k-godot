// A player's side of the protocol (Godot client: _broadcast_result ->
// GameManager.apply_result -> compute_state_hash vs _state_hash ->
// desync_detected). Holds a local copy of the game state, applies the room's
// results in sequence order, and checks both hashes after every one. A gap
// in the sequence or a hash mismatch is a desync: the client drops its copy
// and asks the room for a snapshot (Godot only reported it).
// No engine context is needed: clients never run rules (the UI may still
// run engine queries over `state` for previews).

import { applyBatches } from './apply.ts';
import { sameHashes, stateHashes, syncHashes } from './hash.ts';
import { PROTOCOL_VERSION, sanitizeNote } from './protocol.ts';
import { FIXED_DEFECT_IDS } from '@w40k/engine/engine';
import type { ClientMessage, Dict, GameOver, ResultMessage, RngShare, ServerMessage, StateHashes } from './protocol.ts';
import type { Decision } from './decisions.ts';

export interface ClientOptions {
  room: string;
  player: number;
  token: string;
  /** Transport: deliver a message to the room. */
  send: (msg: ClientMessage) => void;
  /** Connect as a read-only spectator (a `watch` hello; `player` and `token` are ignored). */
  spectator?: { id: string; token?: string };
  /** The same peer-local effect the room runs before each action (Room option `localEffect`). */
  localEffect?: (state: Dict) => void;
  /** Called for every message after it was handled (UI hook). */
  onMessage?: (msg: ServerMessage, client: NetClient) => void;
  /**
   * Checked before an action (submit / decide) leaves this client: a string refuses it here — the room never sees it,
   * and the client receives an ordinary `rejected` message with that reason (a tutorial's "not that one" gate).
   */
  gate?: (action: Dict) => string | null;
  /**
   * An action (submit / decide) this client sent that the room never applied nor refused — sent while the link was down,
   * or just before the connection (or the host) dropped — is found after the reconnect's catch-up / snapshot (its `ref`
   * is not among the room's results) and, instead of being lost silently:
   *   'resend': sent again when nothing another seat did was applied since (the game is where the player left it),
   *             else reported as below;
   *   'report': a local `rejected` with LOST_ACTION_REASON (the board shows it as a refused action: the player redoes it).
   *             For a link that reconnects THIS client (WsClientLink.reconnect, RelayClientLink.join again).
   *   'report': nothing is resent. An action sent while the link is down is refused at once (NOT_CONNECTED_REASON);
   *             one still unconfirmed when the link goes down is reported then (UNCONFIRMED_REASON: the host may or may
   *             not have applied it); one found unapplied after a catch-up / snapshot is reported (LOST_ACTION_REASON).
   *             For an app that rejoins with a NEW client (the game app's guest: Join again builds a new PlayScreen).
   * Default (unset): untracked (an AI seat's Replica resyncs and decides again instead).
   */
  lostActions?: 'resend' | 'report';
  /** The transport can deliver now (the links pass it): `lostActions` acts on an action sent while it cannot. */
  connected?: () => boolean;
}

/** The reason of the local `rejected` for an action lost around a reconnect (NetClient `lostActions`). */
export const LOST_ACTION_REASON = 'Not delivered: the connection dropped before the host received it, and the game has moved on since. Please do it again.';
/** lostActions 'report': an action sent while the link was down (refused at once, never sent). */
export const NOT_CONNECTED_REASON = 'Not sent: you are not connected to the host. Please do it again once the game is back.';
/** lostActions 'report': the link went down before the host confirmed this action (it may or may not have been applied). */
export const UNCONFIRMED_REASON = 'The connection dropped before the host confirmed your last action. Check the board once you are back in the game.';
/** Every lostActions reason (an app shows these to the player). */
export const LOST_ACTION_REASONS: readonly string[] = [LOST_ACTION_REASON, NOT_CONNECTED_REASON, UNCONFIRMED_REASON];

interface Outgoing {
  ref: string;
  msg: ClientMessage;
  actionType: string;
  /** Another seat's (or the room's) result was applied after it was sent: resending it could act on a changed game. */
  stale: boolean;
}

export interface DesyncRecord {
  seq: number;
  kind: 'hash' | 'gap';
  expected?: StateHashes;
  actual?: StateHashes;
}

export class NetClient {
  readonly o: ClientOptions;
  /** The local game state (null until the first snapshot). */
  state: Dict | null = null;
  /** The last result applied (the state is the room's state at this seq). */
  seq = -1;
  readonly desyncs: DesyncRecord[] = [];
  readonly rejections: Array<{ actionType: string; reason: string; ref?: string }> = [];
  /** The Game Log notes the room sent (each `n` once, in order; a legacy `log_note` has n 0 and this client's seq). */
  readonly notes: Array<{ player: number; text: string; seq: number; n: number }> = [];
  /** Seats the room reported (dis)connected. */
  readonly presence = new Map<number, boolean>();
  errors: string[] = [];
  /** The latest turn-timer notice (who is being waited on, until when). */
  timer: Extract<ServerMessage, { t: 'timer' }> | null = null;
  /** Set when the room ended the game (timeouts); the engine's own game end is in state.meta. */
  gameOver: GameOver | null = null;
  /** The room's seed source at `seq` (rooms with shareRng). */
  rng: RngShare | null = null;
  /** The seat the room waits on at `seq` (0: unknown). */
  waitingOn = 0;
  /** Decisions this seat must answer (by id). */
  readonly decisions = new Map<string, Decision>();
  /** Decisions another seat is making (by id). */
  readonly waiting = new Map<string, { kind: string; player: number }>();
  private awaitingSnapshot = false;
  /** lostActions: what this client sent and the room has not answered yet (by ref, in send order). */
  readonly outbox: Outgoing[] = [];
  /** lostActions: what was resent after a reconnect / reported lost (diagnostics). */
  readonly lost: Array<{ ref: string; actionType: string; outcome: 'resent' | 'reported' }> = [];
  private refN = 0;

  constructor(o: ClientOptions) {
    this.o = o;
  }

  /** The hello for a (re)connection: with lastSeq when the client has a state to continue from. */
  hello(): ClientMessage {
    const sp = this.o.spectator;
    if (sp !== undefined) {
      const w: Extract<ClientMessage, { t: 'watch' }> = { t: 'watch', v: PROTOCOL_VERSION, room: this.o.room, id: sp.id };
      if (sp.token !== undefined) w.token = sp.token;
      if (this.state !== null && this.seq >= 0) w.lastSeq = this.seq;
      if (FIXED_DEFECT_IDS.length > 0) w.fixes = [...FIXED_DEFECT_IDS];
      return w;
    }
    const base: Extract<ClientMessage, { t: 'hello' }> = { t: 'hello' as const, v: PROTOCOL_VERSION, room: this.o.room, player: this.o.player, token: this.o.token };
    if (FIXED_DEFECT_IDS.length > 0) base.fixes = [...FIXED_DEFECT_IDS];
    return this.state === null || this.seq < 0 ? base : { ...base, lastSeq: this.seq };
  }

  /** Godot submit_action: send an action to the room (the result comes back as a broadcast). */
  submit(action: Dict, ref?: string): void {
    if (this.gated(action, ref)) return;
    if (this.refusedOffline(action, ref)) return;
    const r = this.track(ref);
    const msg: ClientMessage = r === undefined ? { t: 'action', action } : { t: 'action', action, ref: r };
    if (r !== undefined) this.outbox.push({ ref: r, msg, actionType: String(action.type ?? ''), stale: false });
    this.o.send(msg);
  }

  /** Answer an open decision (Room.decide): the room fills in action.player. */
  decide(id: string, action: Dict, ref?: string): void {
    if (this.gated(action, ref)) return;
    if (this.refusedOffline(action, ref)) return;
    const r = this.track(ref);
    const msg: ClientMessage = r === undefined ? { t: 'decide', id, action } : { t: 'decide', id, action, ref: r };
    if (r !== undefined) this.outbox.push({ ref: r, msg, actionType: String(action.type ?? ''), stale: false });
    this.o.send(msg);
  }

  /** lostActions 'report': an action while the link is down is refused here, at once (the player redoes it later). */
  private refusedOffline(action: Dict, ref?: string): boolean {
    if (this.o.lostActions !== 'report' || this.o.connected === undefined || this.o.connected()) return false;
    const actionType = String(action.type ?? '');
    this.lost.push({ ref: ref ?? '', actionType, outcome: 'reported' });
    this.receive(ref === undefined ? { t: 'rejected', actionType, reason: NOT_CONNECTED_REASON } : { t: 'rejected', actionType, reason: NOT_CONNECTED_REASON, ref });
    return true;
  }

  /**
   * The link went down (socket closed, host gone). lostActions 'report': what the host has not confirmed yet is reported
   * now — this client may never reconnect (an app rejoins with a new one). 'resend' keeps it for the reconnect.
   */
  linkDown(): void {
    if (this.o.lostActions !== 'report' || this.outbox.length === 0) return;
    for (const o of this.outbox.splice(0)) {
      this.lost.push({ ref: o.ref, actionType: o.actionType, outcome: 'reported' });
      this.receive({ t: 'rejected', actionType: o.actionType, reason: UNCONFIRMED_REASON, ref: o.ref });
    }
  }

  /** lostActions: the ref an outgoing action travels with (the caller's, else a fresh one); undefined when off. */
  private track(ref: string | undefined): string | undefined {
    if (this.o.lostActions === undefined) return ref;
    return ref ?? `${this.o.player}.${++this.refN}`;
  }

  /** lostActions: after a reconnect's catch-up / snapshot, what the room did not apply nor refuse is resent or reported. */
  private settleLost(): void {
    if (this.o.lostActions === undefined || this.outbox.length === 0) return;
    const left = this.outbox.splice(0);
    for (const o of left) {
      if (this.o.lostActions === 'resend' && !o.stale) {
        this.lost.push({ ref: o.ref, actionType: o.actionType, outcome: 'resent' });
        this.outbox.push(o);
        this.o.send(o.msg);
      } else {
        this.lost.push({ ref: o.ref, actionType: o.actionType, outcome: 'reported' });
        this.receive({ t: 'rejected', actionType: o.actionType, reason: LOST_ACTION_REASON, ref: o.ref });
      }
    }
  }

  /** lostActions: the room answered `ref` (its result or its refusal): no longer outstanding. */
  private answered(ref: string | undefined): void {
    if (ref === undefined) return;
    const i = this.outbox.findIndex((o) => o.ref === ref);
    if (i >= 0) this.outbox.splice(i, 1);
  }

  /** ClientOptions.gate refused `action`: a local `rejected` (true), else false. */
  private gated(action: Dict, ref?: string): boolean {
    const why = this.o.gate?.(action) ?? null;
    if (why === null) return false;
    const actionType = String(action.type ?? '');
    this.receive(ref === undefined ? { t: 'rejected', actionType, reason: why } : { t: 'rejected', actionType, reason: why, ref });
    return true;
  }

  /**
   * Godot NetworkManager.send_log_note: post a note to the shared Game Log (sanitized here as GameEventLog.sanitize_note;
   * the room sanitizes again). False when nothing was sent (an empty note). The note comes back as a `note` message.
   */
  sendNote(text: string): boolean {
    const clean = sanitizeNote(text);
    if (clean === '') return false;
    this.o.send({ t: 'note', text: clean });
    return true;
  }

  /** The older name of sendNote. */
  note(text: string): void {
    this.sendNote(text);
  }

  /** Surrender: the room ends the game and the other seat wins (a `game_over` with reason 'concede'). */
  concede(): void {
    this.o.send({ t: 'concede' });
  }

  /** Godot-parity hashes of the local copy (tests, recordings). */
  hashes(): StateHashes | null {
    return this.state === null ? null : stateHashes(this.state);
  }

  /** The protocol's hashes of the local copy (what the room's results carry). */
  syncHashes(): StateHashes | null {
    return this.state === null ? null : syncHashes(this.state);
  }

  /** Forget the local state (simulates a client that lost it, e.g. a fresh browser tab). */
  dropState(): void {
    this.state = null;
    this.seq = -1;
  }

  receive(msg: ServerMessage): void {
    switch (msg.t) {
      case 'snapshot':
        // the room re-sends every open decision right after a snapshot / catch-up
        this.decisions.clear();
        this.waiting.clear();
        this.state = msg.state;
        this.seq = msg.seq;
        this.awaitingSnapshot = false;
        if (msg.gameOver !== undefined) this.gameOver = msg.gameOver;
        if (msg.rng !== undefined) this.rng = msg.rng;
        if (msg.waitingOn !== undefined) this.waitingOn = msg.waitingOn;
        if (!sameHashes(syncHashes(this.state), msg.hashes)) this.errors.push(`snapshot ${msg.seq} does not hash like the room's (transport corrupted the state?)`);
        // the room lists this seat's applied refs (its kept log): those are answered; any other outstanding action was
        // not applied, but the game may have moved meanwhile (a snapshot does not say who acted): reported, not resent
        for (const r of msg.applied ?? []) this.answered(r);
        for (const o of this.outbox) o.stale = true;
        this.settleLost();
        break;
      case 'catch_up':
        this.decisions.clear();
        this.waiting.clear();
        for (const r of msg.results) this.applyResult(r);
        this.settleLost();
        break;
      case 'result':
        this.applyResult(msg);
        break;
      case 'rejected':
        this.answered(msg.ref);
        this.rejections.push(msg.ref === undefined ? { actionType: msg.actionType, reason: msg.reason } : { actionType: msg.actionType, reason: msg.reason, ref: msg.ref });
        break;
      case 'presence':
        this.presence.set(msg.player, msg.connected);
        break;
      case 'note':
        if (!this.notes.some((x) => x.n === msg.n)) {
          this.notes.push({ player: msg.player, text: msg.text, seq: msg.seq, n: msg.n });
          this.notes.sort((a, b) => a.n - b.n);
        }
        break;
      case 'log_note':
        this.notes.push({ player: msg.player, text: msg.text, seq: this.seq, n: 0 });
        break;
      case 'error':
        this.errors.push(msg.reason);
        break;
      case 'timer':
        this.timer = msg;
        break;
      case 'game_over':
        this.gameOver = { winner: msg.winner, reason: msg.reason };
        break;
      case 'decision':
        this.decisions.set(msg.decision.id, msg.decision);
        break;
      case 'waiting':
        this.waiting.set(msg.id, { kind: msg.kind, player: msg.player });
        break;
      case 'decision_closed':
        this.decisions.delete(msg.id);
        this.waiting.delete(msg.id);
        break;
    }
    this.o.onMessage?.(msg, this);
  }

  private applyResult(r: ResultMessage): void {
    if (this.awaitingSnapshot) return;
    if (this.state === null || r.seq !== this.seq + 1) {
      if (this.state !== null && r.seq <= this.seq) return; // already applied (duplicate delivery)
      this.desyncs.push({ seq: r.seq, kind: 'gap' });
      this.requestResync(`result ${r.seq} after ${this.seq}`);
      return;
    }
    this.o.localEffect?.(this.state);
    applyBatches(this.state, r.batches);
    this.seq = r.seq;
    // lostActions: our own result answers its ref; anyone else's makes what we still have outstanding stale
    if (r.by === this.o.player && r.ref !== undefined) this.answered(r.ref);
    else for (const o of this.outbox) o.stale = true;
    if (r.rng !== undefined) this.rng = r.rng;
    if (r.waitingOn !== undefined) this.waitingOn = r.waitingOn;
    const local = syncHashes(this.state);
    if (!sameHashes(local, r.hashes)) {
      this.desyncs.push({ seq: r.seq, kind: 'hash', expected: r.hashes, actual: local });
      this.requestResync(`hash mismatch after ${String(r.action?.type ?? '?')} (seq ${r.seq})`);
    }
  }

  /** Ask the room for its state over this link (it answers with a snapshot): is the link alive, and am I up to date? */
  resync(reason: string): void {
    this.o.send({ t: 'resync', reason });
  }

  private requestResync(reason: string): void {
    this.awaitingSnapshot = true;
    this.o.send({ t: 'resync', reason });
  }
}
