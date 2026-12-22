// The main-thread side of an AI seat (AI4; protocol.ts): connects a worker
// (anything with postMessage) to a LocalGame. Echoes every applied action to
// it, applies its actions at the seq they were taken at, answers its snapshot
// requests, takes part in the game's floor (one AI step at a time), and tracks
// what the seat is doing for a think-time indicator (info / onStatus).
//
// cancel() pauses the seat: the step in progress (a worker step is one
// synchronous driver step) ends, its actions are dropped and the worker
// resyncs. For a step that runs too long, terminate the worker and restart()
// the seat on a new one. resume() continues.

import type { FloorSeat } from './floor.ts';
import type { GameEvent, LocalGame } from './local-game.ts';
import type { HostMessage, PortLike, SeatOptions, SeatStatus, WorkerMessage } from './protocol.ts';

export interface AiSeatHostOptions {
  game: LocalGame;
  /** The worker (main-thread Worker object, MessagePort, ...). Feed its messages to receive(). */
  port: PortLike<HostMessage>;
  seat: number;
  /** Seed of the seat's own AI memory (its noise / tie-breaks). */
  aiSeed: number;
  options?: SeatOptions;
  /** Called on every status change. */
  onStatus?: (s: SeatInfo) => void;
  /** Host clock (ms) for the think timer. */
  now?: () => number;
  log?: (line: string) => void;
}

export interface SeatInfo {
  seat: number;
  status: SeatStatus;
  /** Host clock when the current thought started (null unless thinking). */
  thinkingSince: number | null;
  /** The last finished thought: duration (host clock, pacing included) and actions taken. */
  lastThinkMs: number;
  lastActions: number;
  /** Steps granted / AI actions applied / dropped (diagnostics). */
  steps: number;
  applied: number;
  dropped: number;
  snapshots: number;
  error: string | null;
}

export class AiSeatHost implements FloorSeat {
  readonly o: AiSeatHostOptions;
  readonly seat: number;
  readonly origin: string;
  readonly info: SeatInfo;
  /** Why snapshots were sent (diagnostics; empty = pure lockstep). */
  readonly resyncReasons: string[] = [];
  #port: PortLike<HostMessage>;
  #off: () => void;
  #paused = false;
  #disposed = false;
  #holding = false;
  #droppedInStep = 0;
  #streakActions = 0;
  /** Actions taken before the last snapshot (baseSeq below it) are dropped quietly. */
  #resyncedAt = 0;

  constructor(o: AiSeatHostOptions) {
    this.o = o;
    this.seat = o.seat;
    this.origin = `seat:${o.seat}`;
    this.#port = o.port;
    this.info = { seat: o.seat, status: 'starting', thinkingSince: null, lastThinkMs: 0, lastActions: 0, steps: 0, applied: 0, dropped: 0, snapshots: 0, error: null };
    this.#off = o.game.on((ev) => this.#onGame(ev));
    o.game.floor.add(this);
    this.#init();
  }

  get status(): SeatStatus {
    return this.info.status;
  }

  get paused(): boolean {
    return this.#paused;
  }

  #now(): number {
    return this.o.now?.() ?? Date.now();
  }

  #post(msg: HostMessage): void {
    if (!this.#disposed) this.#port.postMessage(msg);
  }

  #set(patch: Partial<SeatInfo>): void {
    Object.assign(this.info, patch);
    this.o.onStatus?.({ ...this.info });
  }

  #init(): void {
    const g = this.o.game;
    const snap = g.snapshot();
    this.#resyncedAt = snap.seq;
    this.#post({ t: 'init', seat: this.seat, seq: snap.seq, state: snap.state, rng: snap.rng, aiSeed: this.o.aiSeed, inActionSeed: g.inActionSeed, started: g.started, aiSeats: [1, 2].filter((p) => g.aiSeats(p)), options: this.o.options });
  }

  #onGame(ev: GameEvent): void {
    const g = this.o.game;
    if (ev.t === 'applied') {
      const verify = this.o.options?.verify ?? true;
      this.#post({ t: 'applied', seq: ev.seq, action: ev.action, own: ev.origin === this.origin, hash: verify ? g.hash() : '', rng: g.rng });
    } else {
      this.#resyncedAt = ev.seq;
      const s = g.snapshot();
      this.info.snapshots += 1;
      this.#post({ t: 'snapshot', seq: s.seq, state: s.state, rng: s.rng, started: g.started, reason: ev.reason });
    }
  }

  // ---- FloorSeat

  blocked(): boolean {
    return this.#paused || this.#disposed || this.info.error !== null || this.info.status === 'starting';
  }

  grant(seq: number): void {
    this.#holding = true;
    this.#droppedInStep = 0;
    this.info.steps += 1;
    if (this.info.status !== 'thinking') {
      this.#streakActions = 0;
      this.#set({ status: 'thinking', thinkingSince: this.#now() });
    }
    this.#post({ t: 'step', seq });
  }

  // ---- worker messages

  /** Feed every message from the worker. */
  receive(msg: WorkerMessage): void {
    if (this.#disposed) return;
    const g = this.o.game;
    switch (msg.t) {
      case 'ready':
        this.#set({ status: this.#paused ? 'paused' : 'waiting' });
        return;
      case 'synced':
        g.floor.synced(this, msg.seq, msg.deferred);
        return;
      case 'action':
        this.#action(msg);
        return;
      case 'stepped': {
        this.#holding = false;
        if (this.#paused && this.#droppedInStep > 0) this.#resync(`cancelled with ${this.#droppedInStep} action(s) dropped`);
        if (msg.end === 'error') this.#endThought('error', msg.error ?? 'error');
        else if (msg.end === 'game_over') this.#endThought('game_over');
        else if (msg.end === 'waiting') this.#endThought(this.#paused ? 'paused' : 'waiting');
        else if (this.#paused) this.#endThought('paused');
        g.floor.stepped(this, msg.seq, msg.end, msg.deferred, this.o.options?.paceMs ?? 0);
        return;
      }
      case 'need_snapshot':
        this.#resync(msg.reason);
        return;
      case 'log':
        this.o.log?.(msg.line);
        return;
      default:
        return;
    }
  }

  #action(msg: Extract<WorkerMessage, { t: 'action' }>): void {
    const g = this.o.game;
    if (this.#paused) {
      this.#droppedInStep += 1;
      this.info.dropped += 1;
      return;
    }
    if (msg.baseSeq < this.#resyncedAt) {
      // taken before the worker saw the last snapshot: it continues from that
      this.info.dropped += 1;
      return;
    }
    if (msg.baseSeq !== g.seq) {
      this.info.dropped += 1;
      this.#resync(`AI action ${String(msg.action.type)} taken at #${msg.baseSeq}, game at #${g.seq}`);
      return;
    }
    let r;
    try {
      r = g.submit(msg.action, this.origin);
    } catch (e) {
      // the engine threw applying it (a rule not ported yet): stop the seat, continue from the game as it is
      const m = e instanceof Error ? e.message : String(e);
      this.#resync(`host threw applying AI ${String(msg.action.type)}: ${m}`);
      this.#endThought('error', m);
      return;
    }
    if (r.success) {
      this.info.applied += 1;
      this.#streakActions += 1;
    } else if (r.failure === 'invalid' || r.failure === 'no_handler' || r.failure === 'unported_action') {
      // refused here but applied on the replica; a failure in process already resynced (reset)
      this.#resync(`host refused AI ${String(msg.action.type)}: ${String(r.error ?? '')}`);
    }
  }

  #endThought(status: SeatStatus, error?: string): void {
    const since = this.info.thinkingSince;
    this.#set({
      status,
      thinkingSince: null,
      lastThinkMs: since === null ? this.info.lastThinkMs : this.#now() - since,
      lastActions: since === null ? this.info.lastActions : this.#streakActions,
      ...(error === undefined ? {} : { error }),
    });
  }

  #resync(reason: string): void {
    this.resyncReasons.push(reason);
    this.o.log?.(`AiSeatHost P${this.seat}: resync — ${reason}`);
    this.o.game.resync(reason);
  }

  // ---- controls

  /** Pause the seat now: the step in progress ends, its actions are dropped (and the worker resyncs). */
  cancel(): void {
    if (this.#paused) return;
    this.#paused = true;
    if (!this.#holding) this.#endThought('paused');
  }

  /** Continue a paused / errored seat. */
  resume(): void {
    this.#paused = false;
    if (this.info.status === 'paused' || this.info.status === 'error') this.#set({ status: 'waiting', error: null });
    this.o.game.floor.retry(this);
  }

  /** Continue on a new worker (the old one terminated, e.g. a step that ran too long). */
  restart(port: PortLike<HostMessage>): void {
    this.#port = port;
    if (this.#holding) {
      this.#holding = false;
      this.o.game.floor.stepped(this, -1, 'stale', false, 0);
    }
    this.#set({ status: 'starting', thinkingSince: null, error: null });
    this.#init();
  }

  dispose(): void {
    this.#off();
    this.o.game.floor.remove(this);
    this.#disposed = true;
  }
}
