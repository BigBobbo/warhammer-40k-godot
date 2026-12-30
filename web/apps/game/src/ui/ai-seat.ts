// An AI seat of an in-page game (vs AI): AI4's AiDriver over a lockstep Replica of the
// room (the same code as the net e2e's browser AI seat, packages/net/e2e/ai-game/seat.ts).
// The room and the replica run lockstepContext: same tables, seeds and in-action AI deciders.
import { startPhase } from '@w40k/engine/core';
import { Phase } from '@w40k/engine/state';
import type { DispatchResult, EngineContext, State } from '@w40k/engine/core';
import type { EngineSettings } from '@w40k/engine/engine';
import { SeedSource } from '@w40k/engine/rng';
import { createEngineContext } from '@w40k/engine/engine-context';
import type { AiData } from '@w40k/ai';
import type { AbilityEffectsTable } from '@w40k/ai/eval/abilities';
import type { LoadoutContext } from '@w40k/engine/data';
import { createAiMemory, loadConfigOverrides, configLayers, setAiSeed } from '@w40k/ai';
import { AiDriver } from '@w40k/ai/driver/loop';
import { thinkingLogBlocks, type ThinkingLogBlock } from '@w40k/ai/driver/thinking-log';
import * as aiInstall from '@w40k/ai/driver/install';
import { AiWindowDecider } from '@w40k/ai/reactive/window-decider';
import { AiDecider } from '@w40k/ai/reactive/decider';
import { createAiContext } from '@w40k/ai/context';
import { applyConfiguredPlans } from '@w40k/ai/plans/apply';
import { getPlayerPlan } from '@w40k/ai/plans/consume';
import type { NetClient, RngShare, ServerMessage } from '@w40k/net';
import { kindSpec, Replica } from '@w40k/net';
import { setPlayerPlan } from '@w40k/ai/plans/consume';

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

const ROLL_OFFS: readonly number[] = [Phase.ROLL_OFF, Phase.FIRST_TURN_ROLLOFF];

/** AI seats: the engine asks its deciders inside actions (stratagem windows, when-drawn cards, saves). */
export const AI_SEATS = { isAi: (): boolean => true, networked: false };

export function seedsOf(rng: RngShare | null): SeedSource {
  return rng === null ? new SeedSource() : new SeedSource({ testModeSeed: rng.testModeSeed === null ? null : BigInt(rng.testModeSeed), counter: rng.counter });
}

export interface InActionAi {
  aiData: AiData;
  /** Seed of the in-action deciders' AI memory: the same in the room and every replica. */
  seed: number;
  /**
   * The AI seats' explicit plans (AIPlayer.set_player_plan per seat: GameConfig.plans): the in-action deciders
   * see them too, in the room and every replica alike. Godot's plan store is AIDecisionMaker's static data,
   * read by whatever decides for the seat (its turn, and the fight / charge / shooting answers inside actions).
   */
  plans?: { [seat: number]: Dict };
  /**
   * The rules-changing SettingsService values the room plays with (auto_allocate_wounds, disable_vehicle_collision:
   * EngineSettings); absent = the defaults. The room and every replica must agree, or the lockstep states drift.
   */
  engineSettings?: Partial<EngineSettings>;
}

/** AIPlayer.set_player_plan for each seat that has an explicit plan, on an AI context's memory. */
export function setSeatPlans(set: (seat: number, plan: Dict) => void, plans: { [seat: number]: Dict } | undefined): number[] {
  const out: number[] = [];
  for (const [k, plan] of Object.entries(plans ?? {})) {
    const seat = Math.trunc(Number(k));
    if ((seat !== 1 && seat !== 2) || plan === null || typeof plan !== 'object' || Object.keys(plan).length === 0) continue;
    set(seat, plan);
    out.push(seat);
  }
  return out;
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
  const ctx = createEngineContext(tables, { initialState: state }, { seeds: seedsOf(rng), seats, windowDecider: null, ...(ai.engineSettings !== undefined ? { settings: ai.engineSettings } : {}) });
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(ai.aiData));
  setAiSeed(mem, ai.seed);
  const deps = { mem, data: ai.aiData, ...aiTableInputs(tables), engine: ctx };
  // Main._apply_configured_plans: Godot's plan store is AIDecisionMaker's static data, so the in-action deciders
  // (earmarks in the fight / charge / shooting answers) see the menu's plan choice too, on every peer alike
  const planCtx = createAiContext({ mem, data: ai.aiData, abilityEffects: deps.abilityEffects, engine: ctx, state });
  applyConfiguredPlans(planCtx, gameConfigOf(state));
  // the seats' explicit plans on the in-action deciders' memory (an explicit plan: no auto-match there either)
  if (ai.plans !== undefined) setSeatPlans((seat, plan) => setPlayerPlan(planCtx, seat, plan as never), ai.plans);
  ctx.windowDecider = new AiWindowDecider(deps);
  ctx.decider = new AiDecider(deps);
  // AI4's installAiServices (claude/w40k-ai4-driver 5b51f851f): the engine's own AI services on this context, e.g.
  // AIDecisionMaker.computeDisembarkPositions that READIED BRAWLERS' assault disembark asks the engine for. Without
  // them the room's engine throws UnportedRuleError when the AI seat's unit disembarks (g70). Looked up by name
  // until that export reaches this branch.
  (aiInstall as unknown as { installAiServices?: (e: EngineContext, o: { data: AiData; abilityEffects: unknown; loadout: unknown }) => void }).installAiServices?.(ctx, { data: ai.aiData, ...aiTableInputs(tables) });
  return ctx;
}

/** state.meta.game_config (MainMenu's), or {} . */
function gameConfigOf(state: State): Dict {
  const gc = (state as { meta?: { game_config?: unknown } }).meta?.game_config;
  return gc !== null && typeof gc === 'object' && !Array.isArray(gc) ? (gc as Dict) : {};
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
  /** Seats the new AI plays (@w40k/new-ai): players to the engine, but nobody's to roll off for. */
  newAiSeats?: number[];
  /** The room's seq-0 state is already a game in progress (no START_GAME to wait for). */
  started?: boolean;
  /** The seat's AI plan (AIPlayer.set_player_plan): placements, earmarks, profile fragment. */
  plan?: Dict;
  /** Every AI seat's explicit plan (the room's lockstepContext plans: the replica's context must match it). */
  plans?: { [seat: number]: Dict };
  /** The room's EngineSettings (InActionAi.engineSettings: the replica's context must match it). */
  engineSettings?: Partial<EngineSettings>;
  localEffect: (s: State) => void;
  log?: (line: string) => void;
  debug?: boolean;
  /** Think-time indicator: called when the seat starts / stops thinking or is paused. */
  onStatus?: (s: AiSeatStatus) => void;
  /** AIPlayer._log_ai_thinking / _log_ai_thinking_block: each decision's game-log entries, before it is sent. */
  onThinking?: (player: number, blocks: ThinkingLogBlock[]) => void;
  /** A clock in ms (performance.now). */
  now?: () => number;
}

/** What the AI seat is doing (the topbar indicator). */
export interface AiSeatStatus {
  status: 'waiting' | 'thinking' | 'paused' | 'game_over';
  /** Clock when the current thought started (thinking only). */
  since: number | null;
  /** The last finished thought: ms and steps that acted. */
  lastThinkMs: number;
  lastActions: number;
  steps: number;
  resyncs: number;
  /** The plan this seat plays to (AIDecisionMaker.get_player_plan(seat).name: assigned or auto-matched), '' for none. */
  plan?: string;
  /** Step-by-step (AI speed preset 3) is waiting for Continue (AIPlayer.is_step_by_step_paused); status is 'paused'. */
  stepWaiting?: boolean;
}

/**
 * How long a seat waits on another seat before trying itself (deadlock guard; counted in `fallbacks`). Never while a
 * HUMAN seat the room waits on has an open decision (the room's `waiting` notice: Rapid Ingress, a stratagem window,
 * saves, ...): the human answers at their own pace (Godot: the dialog is modal on their screen and AIPlayer does not
 * act meanwhile). Acting then sent e.g. END_MOVEMENT while the human's Rapid Ingress offer was open, which the room
 * refused ("waiting for P2 (rapid_ingress)") and the replica resynced (wave 12, Y5's human-game).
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
  /** Paused (cancel): the seat takes no step until resume(). */
  paused = false;
  /** Watch mode's speed: ms the seat waits after each action it took (0: at once). */
  delayMs = 0;
  /** Watch mode's Step: actions the paused seat may still take (then it stays paused). */
  #stepBudget = 0;
  /** AI speed Step-by-step (AIPlayer AISpeedPreset.STEP_BY_STEP): pause before every further action of a sequence. */
  stepByStep = false;
  /** AIPlayer._step_by_step_paused: waiting for Continue (Space / the Continue button). */
  #stepWait = false;
  /** The phase the wait began in: AIPlayer._on_phase_changed -> _end_ai_thinking clears the wait. */
  #stepWaitPhase = -1;
  #status: AiSeatStatus = { status: 'waiting', since: null, lastThinkMs: 0, lastActions: 0, steps: 0, resyncs: 0 };
  #streak = 0;

  constructor(o: AiSeatOptions) {
    this.o = o;
    this.replica = new Replica(o.client, { seat: o.seat, ctxFor: (s, rng) => lockstepContext(o.tables, s, rng, { aiData: o.aiData, seed: o.inActionSeed, ...(o.plans !== undefined ? { plans: o.plans } : {}), ...(o.engineSettings !== undefined ? { engineSettings: o.engineSettings } : {}) }, o.humanSeats ?? []), localEffect: o.localEffect, debug: o.debug });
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
      // the new AI's seat is a player's everywhere else: it answers its own fights, saves and windows
      aiSeats: (p) => !(o.humanSeats ?? []).includes(p) || ((o.newAiSeats ?? []).includes(p) && ROLL_OFFS.includes(Number(this.replica.state.meta?.phase))),
      dispatch: (a) => this.replica.dispatch(a as Dict),
      onDecision: o.onThinking ? (player, decision) => {
        const blocks = thinkingLogBlocks(decision);
        if (blocks.length > 0) o.onThinking?.(player, blocks);
      } : undefined,
      installDecider: false,
      // GameState.create_snapshot(): the AI reads a copy (its queries resolve loadout memos in place)
      snapshotMode: 'clone',
      log: (line: string) => {
        this.ring.push(line);
        if (this.ring.length > 40) this.ring.shift();
        o.log?.(line);
      },
    });
    // Main._apply_configured_plans after AIPlayer.configure: the seat's "AI Plan" choice (game_config.player<N>_plan)
    for (const line of applyConfiguredPlans(this.driver.c, gameConfigOf(this.replica.state))) o.log?.(line);
    // AIPlayer.set_player_plan(seat, plan): an explicit plan, so the auto-match is skipped
    if (o.plan !== undefined && Object.keys(o.plan).length > 0) setPlayerPlan(this.driver.c, o.seat, o.plan as never);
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

  #now(): number {
    return this.o.now?.() ?? Date.now();
  }

  #set(patch: Partial<AiSeatStatus>): void {
    const plan = String(getPlayerPlan(this.driver.c, this.o.seat).name ?? '');
    const next = { ...this.#status, ...patch, steps: this.steps, resyncs: this.replica.resyncs, plan, stepWaiting: this.#stepWait };
    const changed = next.status !== this.#status.status || next.lastActions !== this.#status.lastActions || next.plan !== this.#status.plan || next.stepWaiting !== this.#status.stepWaiting;
    this.#status = next;
    if (changed) this.o.onStatus?.({ ...next });
  }

  get status(): AiSeatStatus {
    return { ...this.#status };
  }

  /** Stop thinking after the current step (Pause); resume() continues. */
  pause(): void {
    this.paused = true;
    this.#endThought('paused');
    for (const f of this.#waiters.splice(0)) f();
  }

  resume(): void {
    this.paused = false;
    this.#stepBudget = 0;
    this.#stepWait = false;
    this.#set({ status: 'waiting' });
    for (const f of this.#waiters.splice(0)) f();
  }

  /** Watch mode's Step: a paused seat takes one action, then stays paused (a running seat: no-op). */
  step(): void {
    if (!this.paused) return;
    this.#stepBudget = 1;
    for (const f of this.#waiters.splice(0)) f();
  }

  /**
   * AIPlayer.set_ai_speed_preset's step-by-step half: on, the seat waits for continueStep() before every action after
   * the first of a sequence; off, a waiting seat goes on ("preset != STEP_BY_STEP and _step_by_step_paused").
   */
  setStepByStep(on: boolean): void {
    this.stepByStep = on;
    if (!on && this.#stepWait) {
      this.#stepWait = false;
      this.#set({ status: 'waiting' });
    }
    for (const f of this.#waiters.splice(0)) f();
  }

  /** AIPlayer.step_by_step_continue (Space / Continue ▶): let the waiting seat take its next action. */
  continueStep(): void {
    if (!this.#stepWait) return;
    this.#stepWait = false;
    this.o.log?.(`AIPlayer: T7-36 Step-by-step continued by user (P${this.o.seat})`);
    this.#set({ status: 'waiting' });
    for (const f of this.#waiters.splice(0)) f();
  }

  get stepWaiting(): boolean {
    return this.#stepWait;
  }

  /** Watch mode's speed: wait `ms` after each action (wakes a seat sleeping on the old delay). */
  setDelay(ms: number): void {
    this.delayMs = Math.max(0, Math.trunc(ms));
    for (const f of this.#waiters.splice(0)) f();
  }

  #endThought(status: AiSeatStatus['status']): void {
    const since = this.#status.since;
    this.#set({ status, since: null, lastThinkMs: since === null ? this.#status.lastThinkMs : this.#now() - since, lastActions: since === null ? this.#status.lastActions : this.#streak });
    this.#streak = 0;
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
      if (this.#stepWait && Number(this.o.client.state?.meta?.phase ?? -1) !== this.#stepWaitPhase) {
        // _on_phase_changed -> _end_ai_thinking: "Clear step-by-step pause when thinking ends"
        this.#stepWait = false;
        this.o.log?.(`AIPlayer: T7-36 step-by-step pause cleared by the phase change (P${this.o.seat})`);
        this.#endThought('waiting');
      }
      if ((this.paused && this.#stepBudget <= 0) || this.#stepWait) {
        await this.#next(500);
        continue;
      }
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
      const sent0 = this.driver.accepted;
      if (this.#status.status !== 'thinking') this.#set({ status: 'thinking', since: this.#now() });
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
      if (acted) {
        this.#streak += 1;
        if (this.paused && this.driver.accepted > sent0) {
          // Step: one action the room took (a decision queued for later, 'deferred', is sent next time); back to paused
          this.#stepBudget -= 1;
          if (this.#stepBudget <= 0) this.#endThought('paused');
        } else if (this.stepByStep && this.driver.accepted > sent0) {
          // AIPlayer._request_evaluation: step-by-step and the AI already acted in this sequence: wait for Continue
          this.#stepWait = true;
          this.#stepWaitPhase = Number(this.o.client.state?.meta?.phase ?? -1);
          this.o.log?.(`AIPlayer: T7-36 Step-by-step mode — paused, waiting for user continue (P${this.o.seat})`);
          this.#set({ status: 'paused' });
        }
        if (this.delayMs > 0 && !this.paused) await this.#next(this.delayMs);
        else await new Promise((r) => setTimeout(r, 0));
      } else {
        this.#endThought('waiting');
        await this.#next(500);
      }
    }
    if (this.gameEnded()) this.#endThought('game_over');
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

/** The page's handle on the AI seat in its Web Worker (ai-worker.ts). */
export interface WorkerAiSeatOptions {
  roomId: string;
  seat: number;
  token: string;
  aiSeed: number;
  inActionSeed: number;
  humanSeats: number[];
  /** Seats the new AI plays (@w40k/new-ai): players to the engine, but nobody's to roll off for. */
  newAiSeats?: number[];
  /** The new AI only: it plays its turn out in its head before it moves or charges. */
  thinkAhead?: boolean;
  started: boolean;
  /** The player's own plans (AiData.userPlans: the page's localStorage; a worker has none). */
  userPlans?: Record<string, unknown>;
  /** The seat's AI plan (AiSeatOptions.plan). */
  plan?: Dict;
  /** Every AI seat's plan (AiSeatOptions.plans: the lockstep context's). */
  plans?: { [seat: number]: Dict };
  /** The room's EngineSettings (AiSeatOptions.engineSettings). */
  engineSettings?: Partial<EngineSettings>;
  /** Deliver one ClientMessage from the worker's NetClient to the room (room.receive(seat, wire(msg)) in the page). */
  toRoom: (msg: Dict) => void;
  onStatus?: (s: AiSeatStatus) => void;
  /** The seat's decisions' game-log entries (AiSeatOptions.onThinking, posted by the worker). */
  onThinking?: (player: number, blocks: ThinkingLogBlock[]) => void;
  log?: (line: string) => void;
  /** Tests / non-browser: the worker factory (default: the module worker ai-worker.ts). */
  makeWorker?: () => Worker;
}

/**
 * AiSeat off the main thread: the worker runs the seat's driver over its own NetClient; this
 * bridges it to the room. Every ServerMessage the room sends the seat goes to onMessage().
 */
export class WorkerAiSeat {
  readonly o: WorkerAiSeatOptions;
  readonly worker: Worker;
  status: AiSeatStatus = { status: 'waiting', since: null, lastThinkMs: 0, lastActions: 0, steps: 0, resyncs: 0 };
  /** Wall clock (Date.now) when the current thought started, on the page's clock. */
  thinkingSince: number | null = null;
  stopped = false;

  constructor(o: WorkerAiSeatOptions) {
    this.o = o;
    this.worker = o.makeWorker?.() ?? new Worker(new URL('./ai-worker.ts', import.meta.url), { type: 'module', name: `ai-seat-${o.seat}` });
    this.worker.addEventListener('message', (ev: MessageEvent) => {
      // typed message (works with the app's Dict = { [key: string]: unknown } too)
      const m = ev.data as { t?: string; msg?: { t?: string } & Dict; status?: AiSeatStatus; line?: unknown };
      if (this.stopped) return;
      if (m.t === 'send') {
        const t = String(m.msg?.t ?? '');
        if (t === 'hello' || t === 'watch') return; // the page's client holds the seat's connection (as InProcessLink)
        o.toRoom(m.msg as Dict);
      } else if (m.t === 'status') {
        const s = m.status as AiSeatStatus;
        this.thinkingSince = s.status === 'thinking' ? (this.status.status === 'thinking' ? this.thinkingSince : Date.now()) : null;
        this.status = s;
        o.onStatus?.(s);
      } else if (m.t === 'thinking') o.onThinking?.(Number((m as Dict).player), (m as Dict).blocks as ThinkingLogBlock[]);
      else if (m.t === 'sync') this.worker.postMessage({ t: 'synced', n: (m as Dict).n }); // the new AI (new-ai-worker.ts): everything posted before this has arrived
      else if (m.t === 'log') o.log?.(String(m.line));
    });
    this.worker.addEventListener('error', (ev: Event) => o.log?.(`AI worker error: ${(ev as ErrorEvent).message ?? String(ev)}`));
    this.worker.postMessage({ t: 'init', room: o.roomId, seat: o.seat, token: o.token, aiSeed: o.aiSeed, inActionSeed: o.inActionSeed, humanSeats: o.humanSeats, newAiSeats: o.newAiSeats ?? [], thinkAhead: o.thinkAhead ?? false, started: o.started, userPlans: o.userPlans ?? {}, ...(o.plan !== undefined ? { plan: o.plan } : {}), ...(o.plans !== undefined ? { plans: o.plans } : {}), ...(o.engineSettings !== undefined ? { engineSettings: o.engineSettings } : {}) });
  }

  /** A ServerMessage the room sent the seat. */
  onMessage(msg: ServerMessage): void {
    if (!this.stopped) this.worker.postMessage({ t: 'msg', msg });
  }

  /** Paused by the player (Pause AI); step-by-step's wait for Continue is stepWaiting. */
  get paused(): boolean {
    return this.status.status === 'paused' && this.status.stepWaiting !== true;
  }

  pause(): void {
    this.worker.postMessage({ t: 'pause' });
  }

  resume(): void {
    this.worker.postMessage({ t: 'resume' });
  }

  /** AiSeat.step (watch mode). */
  step(): void {
    this.worker.postMessage({ t: 'step' });
  }

  /** AiSeat.setDelay (watch mode's speed). */
  setDelay(ms: number): void {
    this.worker.postMessage({ t: 'speed', ms });
  }

  /** AiSeat.setStepByStep (AI speed Step-by-step). */
  setStepByStep(on: boolean): void {
    this.worker.postMessage({ t: 'stepmode', on });
  }

  /** AiSeat.continueStep (Space / Continue ▶). */
  continueStep(): void {
    this.worker.postMessage({ t: 'continue' });
  }

  /** Step-by-step is waiting for Continue. */
  get stepWaiting(): boolean {
    return this.status.stepWaiting === true;
  }

  stop(): void {
    if (this.stopped) return;
    this.worker.postMessage({ t: 'stop' });
    this.stopped = true;
    this.worker.terminate();
  }
}
