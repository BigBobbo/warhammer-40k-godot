// The authoritative game of a local match (AI4): the main thread's engine
// context and state, every action — the human's UI clicks, an AI seat's
// worker, the game start — goes through submit()/start(), and listeners hear
// each applied one in order (seq). The context is the lockstep one
// (lockstep.ts), so a worker replica fed the same actions stays identical.
//
// Lockstep needs reproducible dice: the game runs on the engine's test-mode
// seed source (one seed + a counter, SeedSource) — a game without one gets a
// random seed here.

import { bumpStateEpoch, cloneValue, dispatch, startPhase } from '@w40k/engine/core';
import type { Action, DispatchResult, State } from '@w40k/engine/core';
import type { EngineContext } from '@w40k/engine/engine';
import { installAi } from '../driver/install.ts';
import { decisionOwner } from '../driver/gates.ts';
import { lockstepContext, rngOf, seededAiMemory, syncHash } from './lockstep.ts';
import type { SeatEnv } from './lockstep.ts';
import { SeatFloor } from './floor.ts';
import { START_MARKER } from './protocol.ts';
import type { Dict, RngShare } from './protocol.ts';

export interface LocalGameOptions {
  state: State;
  /** The game is already in play (a loaded save: no start()). Default false. */
  started?: boolean;
  /** The seed source (default: a random test-mode seed, counter 0). */
  rng?: RngShare | null;
  /** The AI seats (their windows / in-action choices go to the AI deciders). */
  aiSeats: (player: number) => boolean;
  /** Seed of the in-action AI deciders (the same in every worker of this game). */
  inActionSeed: number;
  /** setTimeout for the floor's pacing (default: the global one). */
  schedule?: (fn: () => void, ms: number) => void;
}

export type GameEvent =
  /** An action was applied (the start included: action.type === START_MARKER). */
  | { t: 'applied'; seq: number; action: Dict; origin: string; result: DispatchResult }
  /** The state changed outside the action stream (a failed action's mid-process writes, a reset): replicas need a snapshot. */
  | { t: 'reset'; seq: number; reason: string };

const REFUSED = new Set(['invalid', 'no_handler', 'unported_action']);

export function randomRng(): RngShare {
  return { testModeSeed: String(Math.floor(Math.random() * 0x7fffffff)), counter: 0 };
}

export class LocalGame {
  readonly env: SeatEnv;
  readonly state: State;
  readonly ctx: EngineContext;
  readonly aiSeats: (player: number) => boolean;
  readonly inActionSeed: number;
  seq = 0;
  /** start() ran (or the game was loaded in play): seats may act. */
  started: boolean;
  /** Which AI seat may think next; `floor.quiescent`: the AI seats have nothing to do, the human may act. */
  readonly floor: SeatFloor;
  #listeners = new Set<(ev: GameEvent) => void>();

  constructor(env: SeatEnv, o: LocalGameOptions) {
    this.env = env;
    this.state = o.state;
    this.aiSeats = o.aiSeats;
    this.inActionSeed = o.inActionSeed;
    this.started = o.started ?? false;
    const rng = o.rng === undefined || o.rng === null || o.rng.testModeSeed === null ? randomRng() : o.rng;
    this.ctx = lockstepContext(env, this.state, rng, o.aiSeats, o.inActionSeed);
    this.floor = new SeatFloor(this, o.schedule);
  }

  get rng(): RngShare | null {
    return rngOf(this.ctx);
  }

  /** Listen to every applied action / reset, in order. Returns the unsubscribe. */
  on(fn: (ev: GameEvent) => void): () => void {
    this.#listeners.add(fn);
    return () => void this.#listeners.delete(fn);
  }

  #emit(ev: GameEvent): void {
    for (const fn of [...this.#listeners]) fn(ev);
  }

  /** Start play in meta.phase (a new game; a loaded save at its phase). */
  start(): DispatchResult {
    const r = startPhase(this.ctx, this.state);
    this.started = true;
    this.seq += 1;
    this.#emit({ t: 'applied', seq: this.seq, action: { type: START_MARKER }, origin: 'start', result: r });
    return r;
  }

  /**
   * Apply an action (origin: 'human', 'seat:2', ...). A refusal (validation)
   * changes nothing; a failure inside the phase's process can keep mid-action
   * writes (as Godot) and is reported as a reset.
   */
  submit(action: Dict, origin = 'local'): DispatchResult {
    this.env.beforeAction?.(this.state);
    const sent = cloneValue(action) as Dict;
    const r = dispatch(this.ctx, this.state, cloneValue(action) as Action);
    if (r.success) {
      this.seq += 1;
      this.#emit({ t: 'applied', seq: this.seq, action: sent, origin, result: r });
    } else if (!REFUSED.has(String(r.failure))) {
      this.resync(`${String(action.type ?? '?')} failed in process: ${String(r.error ?? '')}`);
    }
    return r;
  }

  /** The seat the game waits on (driver/gates decisionOwner): a UI lets the human act only when it is them. */
  waitingOn(): number {
    return decisionOwner(this.ctx, this.state, this.aiSeats);
  }

  /** The hash replicas compare (lockstep.syncHash). */
  hash(): string {
    return syncHash(this.state);
  }

  /** A copy of the state for a replica. */
  snapshot(): { seq: number; state: Dict; rng: RngShare | null } {
    return { seq: this.seq, state: cloneValue(this.state) as Dict, rng: this.rng };
  }

  /**
   * Restart the in-action AI deciders from inActionSeed (a replica that takes a
   * snapshot restarts its own: both continue identical from here).
   */
  resetInActionAi(): void {
    const mem = seededAiMemory(this.env.aiData, this.inActionSeed);
    installAi(this.ctx, { mem, data: this.env.aiData, abilityEffects: this.env.abilityEffects, loadout: this.env.loadout, isAi: this.aiSeats, log: this.env.log, force: true });
  }

  /**
   * Replicas asked for a snapshot: restart the in-action AI (resetInActionAi)
   * and tell every listener (each seat host sends its worker a snapshot), so
   * all sides continue identical from this point.
   */
  resync(reason: string): void {
    this.resetInActionAi();
    this.seq += 1;
    this.#emit({ t: 'reset', seq: this.seq, reason });
  }

  /** Load another state in place (undo, load game): listeners get a reset. */
  load(state: Dict, rng: RngShare | null, reason = 'load'): void {
    replaceState(this.state, state);
    if (rng !== null) this.ctx.seeds.counter = rng.counter;
    this.ctx.memo.clear();
    this.resync(reason);
  }
}

/** Replace a state's contents in place (objects holding it keep working) and bump its epoch (derived caches). */
export function replaceState(target: Dict, src: Dict): void {
  for (const k of Object.keys(target)) delete target[k];
  Object.assign(target, cloneValue(src));
  bumpStateEpoch(target);
}
