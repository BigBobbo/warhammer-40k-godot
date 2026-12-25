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
    this.o.send(ref === undefined ? { t: 'action', action } : { t: 'action', action, ref });
  }

  /** Answer an open decision (Room.decide): the room fills in action.player. */
  decide(id: string, action: Dict, ref?: string): void {
    if (this.gated(action, ref)) return;
    this.o.send(ref === undefined ? { t: 'decide', id, action } : { t: 'decide', id, action, ref });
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
        break;
      case 'catch_up':
        this.decisions.clear();
        this.waiting.clear();
        for (const r of msg.results) this.applyResult(r);
        break;
      case 'result':
        this.applyResult(msg);
        break;
      case 'rejected':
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
    if (r.rng !== undefined) this.rng = r.rng;
    if (r.waitingOn !== undefined) this.waitingOn = r.waitingOn;
    const local = syncHashes(this.state);
    if (!sameHashes(local, r.hashes)) {
      this.desyncs.push({ seq: r.seq, kind: 'hash', expected: r.hashes, actual: local });
      this.requestResync(`hash mismatch after ${String(r.action?.type ?? '?')} (seq ${r.seq})`);
    }
  }

  private requestResync(reason: string): void {
    this.awaitingSnapshot = true;
    this.o.send({ t: 'resync', reason });
  }
}
