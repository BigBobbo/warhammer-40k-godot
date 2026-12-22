// An AI seat of an in-page game (vs AI): AI4's AiDriver over a lockstep Replica of the
// room (the same code as the net e2e's browser AI seat, packages/net/e2e/ai-game/seat.ts).
// The room and the replica run lockstepContext: same tables, seeds and in-action AI deciders.
import { startPhase } from '@w40k/engine/core';
import type { EngineContext, State } from '@w40k/engine/core';
import { SeedSource } from '@w40k/engine/rng';
import { createEngineContext } from '@w40k/engine/engine-context';
import type { AiData } from '@w40k/ai';
import type { AbilityEffectsTable } from '@w40k/ai/eval/abilities';
import type { LoadoutContext } from '@w40k/engine/data';
import { createAiMemory, loadConfigOverrides, configLayers, setAiSeed } from '@w40k/ai';
import { AiDriver } from '@w40k/ai/driver/loop';
import { AiWindowDecider } from '@w40k/ai/reactive/window-decider';
import { AiDecider } from '@w40k/ai/reactive/decider';
import type { NetClient, RngShare, ServerMessage } from '@w40k/net';
import { Replica } from '@w40k/net';

type Dict = { [key: string]: unknown };
export type EngineTables = Parameters<typeof createEngineContext>[0];

/**
 * The AI's two engine-table inputs: UnitAbilityManager.ABILITY_EFFECTS (generated/abilities-tables.json,
 * an untyped EngineData entry, typed here as @w40k/sim reads it) and the loadout context.
 */
export function aiTableInputs(tables: EngineTables): { abilityEffects: AbilityEffectsTable; loadout: LoadoutContext } {
  const loadout = tables.loadout;
  if (loadout === undefined) throw new Error('ai-seat: engine tables without the loadout context (generated/loadout-*.json)');
  return { abilityEffects: (tables.abilityTables as { ABILITY_EFFECTS: AbilityEffectsTable }).ABILITY_EFFECTS, loadout };
}

/** AI seats: the engine asks its deciders inside actions (stratagem windows, when-drawn cards, saves). */
export const AI_SEATS = { isAi: (): boolean => true, networked: false };

export function seedsOf(rng: RngShare | null): SeedSource {
  return rng === null ? new SeedSource() : new SeedSource({ testModeSeed: rng.testModeSeed === null ? null : BigInt(rng.testModeSeed), counter: rng.counter });
}

export interface InActionAi {
  aiData: AiData;
  /** Seed of the in-action deciders' AI memory: the same in the room and every replica. */
  seed: number;
}

/**
 * The engine context the room AND every replica run: the tables, AI seats, the
 * room's seed source, and the in-action AI deciders (AiWindowDecider /
 * AiDecider) over their own AI memory with the same seed everywhere. Fed the
 * same actions in the same order (lockstep), they decide the same; after a
 * page reload or a room restart their memory restarts and the room's answer
 * wins (the replica resyncs).
 */
export function lockstepContext(tables: EngineTables, state: State, rng: RngShare | null, ai: InActionAi, humanSeats: readonly number[] = []): EngineContext {
  const seats = humanSeats.length === 0 ? AI_SEATS : { isAi: (p: number): boolean => !humanSeats.includes(p), networked: false };
  const ctx = createEngineContext(tables, { initialState: state }, { seeds: seedsOf(rng), seats, windowDecider: null });
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(ai.aiData));
  setAiSeed(mem, ai.seed);
  const deps = { mem, data: ai.aiData, ...aiTableInputs(tables), engine: ctx };
  ctx.windowDecider = new AiWindowDecider(deps);
  ctx.decider = new AiDecider(deps);
  return ctx;
}

export interface AiSeatOptions {
  seat: number;
  client: NetClient;
  tables: EngineTables;
  aiData: AiData;
  aiSeed: number;
  /** The room's in-action deciders' seed (lockstepContext). */
  inActionSeed: number;
  /** Seats a human plays (the engine pauses for their choices; lockstepContext must match the room's). */
  humanSeats?: number[];
  /** The room's seq-0 state is already a game in progress (no START_GAME to wait for). */
  started?: boolean;
  localEffect: (s: State) => void;
  log?: (line: string) => void;
  debug?: boolean;
}

/** How long a seat waits on another seat before trying itself (deadlock guard; counted in `fallbacks`). */
export const FALLBACK_MS = 2000;

export class AiSeat {
  readonly o: AiSeatOptions;
  readonly replica: Replica;
  readonly driver: AiDriver;
  #waiters: Array<() => void> = [];
  stopped = false;
  steps = 0;
  lastOutcome = '';
  /** Times the seat acted although the room was not waiting on it (no room progress for FALLBACK_MS). */
  fallbacks = 0;
  #lastProgress = Date.now();
  #lastSeq = -1;
  readonly ring: string[] = [];

  constructor(o: AiSeatOptions) {
    this.o = o;
    this.replica = new Replica(o.client, { seat: o.seat, ctxFor: (s, rng) => lockstepContext(o.tables, s, rng, { aiData: o.aiData, seed: o.inActionSeed }, o.humanSeats ?? []), localEffect: o.localEffect, debug: o.debug });
    const mem = createAiMemory();
    loadConfigOverrides(mem, configLayers(o.aiData));
    setAiSeed(mem, o.aiSeed);
    const inputs = aiTableInputs(o.tables);
    this.driver = new AiDriver({
      engine: this.replica.ctx,
      state: this.replica.state,
      mem,
      data: o.aiData,
      abilityEffects: inputs.abilityEffects,
      loadout: inputs.loadout,
      isAi: (p) => p === o.seat,
      // every seat of this game is an AI (the other one on the other page): the roll-off gate
      // (AIPlayer._ai_suppressed_for_roll_off) must not stand aside for a "human" opponent
      aiSeats: (p) => !(o.humanSeats ?? []).includes(p),
      dispatch: (a) => this.replica.dispatch(a as Dict),
      installDecider: false,
      // GameState.create_snapshot(): the AI reads a copy (its queries resolve loadout memos in place)
      snapshotMode: 'clone',
      log: (line: string) => {
        this.ring.push(line);
        if (this.ring.length > 40) this.ring.shift();
        o.log?.(line);
      },
    });
    this.replica.hooks.replay = (a) => void this.driver.submit(a);
    this.replica.hooks.start = () => this.driver.start();
    this.replica.hooks.resynced = () => {
      // queued reactive submits were computed on the speculative state: drop them, and the
      // AI-01 "answer in flight" marker that waits for one of them
      this.driver.deferred.length = 0;
      this.driver.mem.driver.ai01Answer = {};
    };
  }

  /** Feed from NetClient.onMessage. */
  onMessage(msg: ServerMessage): void {
    this.replica.onMessage(msg);
    const w = this.#waiters;
    this.#waiters = [];
    for (const f of w) f();
  }

  gameEnded(): boolean {
    const s = this.o.client.state;
    return this.o.client.gameOver !== null || s?.meta?.game_ended === true;
  }

  #next(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      this.#waiters.push(() => {
        clearTimeout(t);
        resolve();
      });
    });
  }

  /** Play this seat until the game ends (or stop()). */
  async run(): Promise<void> {
    // the room starts the game (START_GAME result): nothing to decide before it
    while (!this.stopped && (this.o.client.state === null || (!this.o.started && this.o.client.seq < 1))) await this.#next(500);
    while (!this.stopped && !this.gameEnded()) {
      if (this.replica.inFlight > 0) {
        await this.#next(1000);
        continue;
      }
      // Turn-taking: act only when the room waits on this seat (Room.waitingOn, sent with every
      // result) — another seat's action may be in flight and this page's view one result old.
      const c = this.o.client;
      if (c.seq !== this.#lastSeq) {
        this.#lastSeq = c.seq;
        this.#lastProgress = Date.now();
      }
      if (c.waitingOn !== 0 && c.waitingOn !== this.o.seat) {
        if (Date.now() - this.#lastProgress < FALLBACK_MS) {
          await this.#next(250);
          continue;
        }
        this.fallbacks += 1;
        this.#lastProgress = Date.now();
      }
      let acted = false;
      try {
        if (this.driver.deferred.length > 0) {
          this.driver.drainDeferred();
          acted = true;
        } else {
          const out = this.driver.evaluateAndAct();
          this.lastOutcome = out;
          acted = out === 'acted' || out === 'deferred';
        }
      } catch (e) {
        const line = `AiSeat P${this.o.seat}: driver threw ${e instanceof Error ? (e.stack ?? e.message).split('\n').slice(0, 4).join(' | ') : String(e)} — resync`;
        this.ring.push(line);
        this.o.log?.(line);
        this.replica.resync();
      }
      this.steps += 1;
      if (acted) await new Promise((r) => setTimeout(r, 0));
      else await this.#next(500);
    }
  }

  stop(): void {
    this.stopped = true;
    for (const f of this.#waiters) f();
  }
}

export { startPhase };
