// The worker side of an AI seat (AI4; protocol.ts): a lockstep replica of the
// host's game and an AiDriver over it. Transport-agnostic (messages in through
// receive(), out through `post`) and timer-free: it takes a driver step only
// when the host grants one (floor.ts).

import { dispatch } from '@w40k/engine/core';
import type { Action, DispatchResult, State } from '@w40k/engine/core';
import type { EngineContext } from '@w40k/engine/engine';
import { AiDriver } from '../driver/loop.ts';
import { installAi } from '../driver/install.ts';
import { lockstepContext, seededAiMemory, syncHash } from './lockstep.ts';
import type { SeatEnv } from './lockstep.ts';
import { replaceState } from './local-game.ts';
import { START_MARKER } from './protocol.ts';
import type { HostMessage, SeatOptions, StepEnd, WorkerMessage } from './protocol.ts';

const REFUSED = new Set(['invalid', 'no_handler', 'unported_action']);

export interface AiSeatWorkerOptions {
  env: SeatEnv;
  post: (msg: WorkerMessage) => void;
  /** A clock in ms (performance.now / Date.now) for the step timing. */
  now?: () => number;
}

export class AiSeatWorker {
  readonly o: AiSeatWorkerOptions;
  seat = 0;
  state: State | null = null;
  ctx: EngineContext | null = null;
  driver: AiDriver | null = null;
  opts: Required<SeatOptions> = { paceMs: 0, verify: true, log: false };
  /** The host seq the replica reflects (own actions in flight excluded). */
  hostSeq = 0;
  /** Hashes after our own actions sent and not yet echoed. */
  readonly sent: string[] = [];
  /** The game is in play (the host's start seen). */
  started = false;
  needSnapshot = false;
  /** Diagnostics. */
  steps = 0;
  snapshots = 0;
  readonly mismatches: string[] = [];
  #inActionSeed = 0;
  #gameAiSeats: (p: number) => boolean = () => false;
  #replaying = false;

  constructor(o: AiSeatWorkerOptions) {
    this.o = o;
  }

  /** The seq the replica is at, own actions included. */
  get seq(): number {
    return this.hostSeq + this.sent.length;
  }

  #now(): number {
    return this.o.now?.() ?? Date.now();
  }

  #log(line: string): void {
    if (this.opts.log) this.o.post({ t: 'log', line });
  }

  #synced(): void {
    if (this.needSnapshot || this.sent.length > 0 || this.driver === null) return;
    this.o.post({ t: 'synced', seq: this.hostSeq, deferred: this.driver.deferred.length > 0 });
  }

  receive(msg: HostMessage): void {
    switch (msg.t) {
      case 'init':
        this.#init(msg);
        this.#synced();
        return;
      case 'applied':
        if (this.#applied(msg)) this.#synced();
        return;
      case 'snapshot':
        this.#snapshot(msg);
        this.#synced();
        return;
      case 'step':
        this.#step(msg.seq);
        return;
      default:
        return;
    }
  }

  #init(msg: Extract<HostMessage, { t: 'init' }>): void {
    const env = this.o.env;
    this.seat = msg.seat;
    this.opts = { paceMs: msg.options?.paceMs ?? 0, verify: msg.options?.verify ?? true, log: msg.options?.log ?? false };
    this.#inActionSeed = msg.inActionSeed;
    const isAi = (p: number): boolean => p === msg.seat;
    const seats = new Set(msg.aiSeats);
    this.#gameAiSeats = (p: number): boolean => seats.has(p);
    this.state = structuredClone(msg.state) as State;
    this.ctx = lockstepContext(env, this.state, msg.rng, this.#gameAiSeats, msg.inActionSeed);
    this.driver = new AiDriver({
      engine: this.ctx,
      state: this.state,
      mem: seededAiMemory(env.aiData, msg.aiSeed),
      data: env.aiData,
      abilityEffects: env.abilityEffects,
      loadout: env.loadout,
      isAi,
      // AIPlayer's roll-off gate / per-seat fight selection ask about every seat of the game
      aiSeats: this.#gameAiSeats,
      installDecider: false,
      // GameState.create_snapshot(): the AI decides on a copy, never on the live replica
      snapshotMode: 'clone',
      beforeSubmit: env.beforeAction,
      dispatch: (a) => this.#dispatch(a),
      log: (line) => this.#log(line),
    });
    this.hostSeq = msg.seq;
    this.sent.length = 0;
    this.started = msg.started;
    this.needSnapshot = false;
    this.o.post({ t: 'ready', seat: msg.seat, seq: msg.seq });
  }

  /** The driver's dispatch: our own action (local + sent), or a host action being replayed. */
  #dispatch(action: Action): DispatchResult {
    const ctx = this.ctx!;
    const state = this.state!;
    if (this.#replaying) return dispatch(ctx, state, action);
    const baseSeq = this.seq;
    const copy = structuredClone(action);
    const r = dispatch(ctx, state, action);
    if (r.success) {
      const hash = this.opts.verify ? syncHash(state) : '';
      this.sent.push(hash);
      this.o.post({ t: 'action', baseSeq, action: copy, hash });
    } else if (!REFUSED.has(String(r.failure))) {
      // failed inside the phase's process: mid-action writes stay (as Godot) and the host never saw it
      this.#needSnapshot(`own ${String(action.type ?? '?')} failed in process: ${String(r.error ?? '')}`);
    }
    return r;
  }

  /** Returns true when a foreign action was replayed in sync. */
  #applied(msg: Extract<HostMessage, { t: 'applied' }>): boolean {
    if (this.driver === null || this.needSnapshot) return false;
    if (msg.own) {
      const h = this.sent.shift();
      this.hostSeq = msg.seq;
      if (h === undefined) this.#needSnapshot('echo of an action we did not send');
      else if (this.opts.verify && h !== msg.hash) this.#needSnapshot(`hash after own ${String(msg.action.type)} differs (replica ${h}, host ${msg.hash})`);
      return false;
    }
    if (this.sent.length > 0) {
      this.#needSnapshot(`${String(msg.action.type)} applied by the host while ${this.sent.length} own action(s) were in flight`);
      return false;
    }
    this.#replaying = true;
    try {
      if (msg.action.type === START_MARKER) {
        this.started = true;
        this.driver.start();
      } else {
        // through the driver: its listeners hear the events (reactive prompts for this seat)
        const r = this.driver.submit(msg.action);
        if (!r.success) {
          this.#needSnapshot(`host's ${String(msg.action.type)} failed on the replica: ${String(r.error ?? '')}`);
          return false;
        }
      }
    } catch (e) {
      this.#needSnapshot(`replaying ${String(msg.action.type)} threw: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    } finally {
      this.#replaying = false;
    }
    this.hostSeq = msg.seq;
    if (this.opts.verify) {
      const h = syncHash(this.state!);
      if (h !== msg.hash) {
        this.#needSnapshot(`hash after ${String(msg.action.type)} differs (replica ${h}, host ${msg.hash})`);
        return false;
      }
    }
    return true;
  }

  #snapshot(msg: Extract<HostMessage, { t: 'snapshot' }>): void {
    if (this.driver === null) return;
    const ctx = this.ctx!;
    replaceState(this.state!, msg.state);
    if (msg.rng !== null) ctx.seeds.counter = msg.rng.counter;
    ctx.memo.clear();
    // the host restarted its in-action AI at this point too (LocalGame.resync)
    const env = this.o.env;
    installAi(ctx, { mem: seededAiMemory(env.aiData, this.#inActionSeed), data: env.aiData, abilityEffects: env.abilityEffects, loadout: env.loadout, isAi: this.#gameAiSeats, log: env.log, force: true });
    // queued reactive submits were computed on the old state; the AI-01 marker waits on one of them
    this.driver.deferred.length = 0;
    this.driver.mem.driver.ai01Answer = {};
    this.sent.length = 0;
    this.hostSeq = msg.seq;
    this.started = msg.started;
    this.needSnapshot = false;
    this.snapshots += 1;
    this.#log(`AiSeat P${this.seat}: snapshot at #${msg.seq} (${msg.reason})`);
  }

  #needSnapshot(reason: string): void {
    if (this.needSnapshot) return;
    this.needSnapshot = true;
    this.mismatches.push(reason);
    this.#log(`AiSeat P${this.seat}: need snapshot — ${reason}`);
    this.o.post({ t: 'need_snapshot', seq: this.hostSeq, reason });
  }

  /** AIPlayer._process, once: flush call_deferred work, else evaluate (the driver's step()). */
  #step(seq: number): void {
    const d = this.driver;
    const t0 = this.#now();
    const done = (end: StepEnd, error?: string): void => {
      this.o.post({ t: 'stepped', seq: this.seq, end, deferred: d !== null && d.deferred.length > 0, ms: this.#now() - t0, ...(error === undefined ? {} : { error }) });
    };
    if (d === null || this.needSnapshot || !this.started || seq !== this.seq) {
      done('stale');
      return;
    }
    if (d.gameOver()) {
      done('game_over');
      return;
    }
    this.steps += 1;
    const before = this.sent.length;
    let out;
    try {
      out = d.step();
    } catch (e) {
      // What the step dispatched before the throw was sent and stays valid; a resync would
      // replay the same throw. The host stops granting this seat until it is resumed.
      const msg = e instanceof Error ? (e.stack ?? e.message).split('\n').slice(0, 4).join(' | ') : String(e);
      this.#log(`AiSeat P${this.seat}: driver threw ${msg}`);
      done('error', msg);
      return;
    }
    if (this.needSnapshot) done('stale');
    else if (out === 'game_over') done('game_over');
    else done(this.sent.length > before || out === 'acted' || out === 'deferred' ? 'acted' : 'waiting');
  }
}

/** Wire a worker global scope (self) / MessagePort to an AiSeatWorker. */
export function serveAiSeat(scope: { postMessage(m: unknown): void; addEventListener(t: 'message', f: (ev: { data: unknown }) => void): void }, env: SeatEnv, now?: () => number): AiSeatWorker {
  const w = new AiSeatWorker({ env, post: (m) => scope.postMessage(m), now });
  scope.addEventListener('message', (ev) => w.receive(ev.data as HostMessage));
  return w;
}
