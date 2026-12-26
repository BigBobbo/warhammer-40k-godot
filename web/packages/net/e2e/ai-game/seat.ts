// One seat of an online game played by AI4's AiDriver (browser-safe; the
// page and the Node run share it). The driver runs over a lockstep Replica
// (src/replica.ts): its own actions are dispatched locally (the driver needs
// synchronous results for its move chains) and sent to the room; the other
// seat's actions arrive as room results and are replayed through the driver
// (so its listeners — re-roll / window prompts for this seat — run as in a
// local game). The room is the authority (human seats there: every choice
// is an action), the NetClient keeps checking the room's hashes.
import { startPhase } from '@w40k/engine/core';
import type { DispatchResult, EngineContext, State } from '@w40k/engine/core';
import { SeedSource } from '@w40k/engine/rng';
import { createEngineContext } from '@w40k/engine/engine-context';
import type { AiData } from '@w40k/ai';
import { createAiMemory, loadConfigOverrides, configLayers, setAiSeed } from '@w40k/ai';
import { AiDriver } from '@w40k/ai/driver/loop';
import * as aiInstall from '@w40k/ai/driver/install';
import { AiWindowDecider } from '@w40k/ai/reactive/window-decider';
import { AiDecider } from '@w40k/ai/reactive/decider';
import type { NetClient } from '../../src/client.ts';
import { Replica } from '../../src/replica.ts';
import { kindSpec } from '../../src/decisions.ts';
import type { RngShare, ServerMessage } from '../../src/protocol.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
type Dict = { [key: string]: any };
export type EngineTables = Parameters<typeof createEngineContext>[0];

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
  const t = tables as Dict;
  const deps = { mem, data: ai.aiData, abilityEffects: t.abilityTables.ABILITY_EFFECTS, loadout: t.loadout, engine: ctx };
  ctx.windowDecider = new AiWindowDecider(deps);
  ctx.decider = new AiDecider(deps);
  // AI4's installAiServices (5b51f851f): the engine's own AI services (AIDecisionMaker.computeDisembarkPositions for
  // READIED BRAWLERS) on the room's / replica's context; looked up by name until that export reaches this branch
  (aiInstall as unknown as { installAiServices?: (e: EngineContext, o: Dict) => void }).installAiServices?.(ctx, { data: ai.aiData, abilityEffects: t.abilityTables.ABILITY_EFFECTS, loadout: t.loadout });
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

/**
 * How long a seat waits on another seat before trying itself (deadlock guard; counted in `fallbacks`). Never while a
 * HUMAN seat the room waits on has an open decision (the room's `waiting` notice: Rapid Ingress, a stratagem window,
 * saves, ...): the human answers at their own pace (Godot: the dialog is modal on their screen and AIPlayer does not
 * act meanwhile). Acting then sent e.g. END_MOVEMENT while the human's Rapid Ingress offer was open, which the room
 * refused ("waiting for P2 (rapid_ingress)") and the replica resynced (wave 12, Y5's human-game).
 * Same rule as apps/game's AiSeat (test: apps/game/test/ai-seat-waits-human-decision.test.ts).
 */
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
    const tables = o.tables as Dict;
    this.driver = new AiDriver({
      engine: this.replica.ctx,
      state: this.replica.state,
      mem,
      data: o.aiData,
      abilityEffects: tables.abilityTables.ABILITY_EFFECTS,
      loadout: tables.loadout,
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
      // ... but the room may still wait on one of them: re-raise this seat's open room decisions on the
      // authoritative state before the next step (AI4, Z4-4's x250 BEGIN_ADVANCE loop)
      this.pendingRederive = true;
    };
  }

  /** Set by a replica resync: reraiseOpenDecisions() runs before the seat's next step. */
  pendingRederive = false;

  /**
   * A resync drops the answers queued on the speculative state (driver.deferred). The room still holds
   * the decisions they answered (NetClient.decisions: this seat's open ones, re-sent after a snapshot),
   * so each is raised again to the driver as the decision_required event it opened from, through the
   * same listeners (AiDriver.observe): the answer is recomputed on the authoritative state, as Godot's
   * stall recovery re-emits a missed one-shot signal. Returns how many were raised.
   */
  reraiseOpenDecisions(): number {
    this.pendingRederive = false;
    const events = [...this.o.client.decisions.values()]
      .filter((d) => d.player === this.o.seat)
      .map((d) => ({ type: 'decision_required' as const, kind: d.kind, player: d.player, data: d.data }));
    if (events.length === 0) return 0;
    const line = `AiSeat P${this.o.seat}: resync — re-raising ${events.length} open decision(s): ${events.map((e) => e.kind).join(', ')}`;
    this.ring.push(line);
    this.o.log?.(line);
    this.driver.observe({ success: true, events, changes: [] } as unknown as DispatchResult);
    return events.length;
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
        if (this.#humanDeciding(c.waitingOn) || Date.now() - this.#lastProgress < FALLBACK_MS) {
          await this.#next(250);
          continue;
        }
        this.fallbacks += 1;
        this.#lastProgress = Date.now();
      }
      let acted = false;
      try {
        if (this.pendingRederive) this.reraiseOpenDecisions();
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

  /** A human seat the room waits on has an open modal decision (its `waiting` notice): the seat waits for the answer, no fallback. */
  #humanDeciding(waitingOn: number): boolean {
    if (!(this.o.humanSeats ?? []).includes(waitingOn)) return false;
    // exactly the room's refusal rule (Room.submit: "waiting for P<n> (<kind>)"): an open decision of that seat whose kind
    // has an `open` predicate holds every other seat; anything else the room would take (the old fallback stays for it)
    for (const w of this.o.client.waiting.values()) if (w.player === waitingOn && kindSpec(w.kind).open !== undefined) return true;
    return false;
  }

  stop(): void {
    this.stopped = true;
    for (const f of this.#waiters) f();
  }
}

export { startPhase };
