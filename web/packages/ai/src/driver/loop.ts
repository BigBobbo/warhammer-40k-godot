// The AI driver (AI4): AIPlayer.gd rewritten as a SYNCHRONOUS loop
// (plan §2.3 rule 4: no timers, frames or wall clock).
//
//   while (!gameOver) { drainDeferred(); evaluateAndAct() }
//   evaluateAndAct = AIPlayer._evaluate_and_act -> _execute_next_action:
//     actions = available(state); a = decide(phase, snapshot, actions, player); state = apply(a)
//
// Godot's frame-driven pieces map as follows:
//   _request_evaluation / _process / watchdog -> the loop simply evaluates again;
//   call_deferred reactive submits            -> `deferred` queue, drained (FIFO, including
//                                                 items queued while draining) before the next
//                                                 evaluation, like Godot's MessageQueue flush;
//   phase signals (reroll / overwatch / ...)  -> `decision_required` events of each dispatch
//                                                 (src/driver/reactive.ts), handled in emission order;
//   phase_action_taken / phase_changed        -> `action_taken` / `phase_changed` events.
// The AI's own RNG (src/rng.ts, c.mem.rng) is drawn only inside decide() and the
// failed-deployment chain, in Godot's order.

import { dispatch, startPhase, type Action, type DispatchObserver, type DispatchResult, type EngineContext, type State } from '@w40k/engine/core';
import { queries } from '@w40k/engine/core';
import { godotDefect } from '@w40k/engine/engine';
import { Phase, PHASE_NAMES } from '@w40k/engine/state';
import type { LoadoutContext } from '@w40k/engine/data';
import { createAiContext, type AiContext, type AiContextOptions } from '../context.ts';
import type { AiData } from '../data.ts';
import type { AbilityEffectsTable } from '../eval/abilities.ts';
import type { AiLogger, AiMemory } from '../memory.ts';
import { get, gdInt, isEmpty, type Dict } from '../gd.ts';
import { enginePorts } from '../ports/engine.ts';
import { phasePlugin } from '../phases/registry.ts';
import { skipOrStrike } from '../phases/fight.ts';
import { registerAll } from '../phases/register.ts';
import { getPendingStratagemWindowDecider, hasPendingStratagemWindow } from '@w40k/engine/engine/windows';
import { shootingFor } from '@w40k/engine/phases/shooting';
import { handleFailedDeployment } from './deploy-fallback.ts';
import { handleFailedReinforcement } from './reinforcement-fallback.ts';
import { availableActions } from './available.ts';
import { ACTIVATION_STEPS, activeFighterOwner, fightSelectingPlayer, pendingSavesAttacker, humanDefenderWindowPending, humanFightTurnPending, humanSecondaryInteractionPending, pendingReactiveWindowPlayer, pendingSavesDefender, pendingWindowDecider, suppressedForRollOff } from './gates.ts';
import type { SubmitResult } from './interfaces.ts';
import { afterMovementBegin, onPhaseChangedResets, onUnitMoveBegun, type MoveDriverIo } from './movement.ts';
import { executeAiScoutMovement, type ScoutDriver } from './scout.ts';
import { reactiveHandlerFor } from './reactive.ts';
import { installAi } from './install.ts';
import { assertNoWrites, guardDecider, guardedView, patchStructuredCloneForGuards, type SnapshotMode } from './snapshot.ts';
import { cloneStructured, cloneValue } from '@w40k/engine/core';
import { CURRENT_DM as CURRENT, seatDmResolver, type DmCall, type SeatDecisionMakers } from './decision-maker.ts';

/** AIPlayer.MAX_ACTIONS_PER_PHASE */
export const MAX_ACTIONS_PER_PHASE = 200;

export interface DriverOptions {
  engine: EngineContext;
  state: State;
  mem: AiMemory;
  data: AiData;
  abilityEffects: AbilityEffectsTable;
  loadout: LoadoutContext;
  /** AIPlayer.is_ai_player(p). Default: the engine's seats (meta.game_config). */
  isAi?: (player: number) => boolean;
  log?: AiLogger;
  debug?: AiLogger;
  ports?: AiContextOptions['ports'];
  /** Called after every submitted action (accepted or not), in submission order. */
  onSubmit?: (action: Dict, result: SubmitResult) => void;
  /**
   * Godot's UI refresh on the live state (replay: token-loadout stamping, @w40k/engine/replay
   * godot-ui-effects): run before every evaluate and before every submit (idempotent).
   */
  beforeSubmit?: (state: State) => void;
  /**
   * The dispatch every submitted action goes through (movement chains, fallbacks, reactive
   * submits included). Default: core dispatch(engine, state, action, {observer}). A sim
   * injects its own (dice keying, horizons); anything it throws propagates out of step() /
   * runGame() unchanged (the driver catches nothing).
   */
  dispatch?: (action: Action) => DispatchResult;
  /** Read-only taps passed to every dispatch (replay oracles hash at observer.actionTaken, Godot's hash point). */
  observer?: DispatchObserver;
  /**
   * Called with every decision before AIPlayer strips its hand-offs (thinking steps,
   * decision records: AIPlayer._all_decision_records in Godot), e.g. for the exam harness.
   */
  onDecision?: (player: number, decision: Dict) => void;
  /** Safety bound on evaluateAndAct iterations of runGame (default 100000). */
  maxSteps?: number;
  /**
   * Install the AI's in-action Decider (src/reactive/decider.ts, e.g. the
   * SecondaryMissionManager when-drawn interaction that drawMissionsToHand asks
   * inside the draw) as engine.decider when the engine has none, and a Command-phase
   * SecondaryInteractionResponder backed by it when none is set. Default true;
   * false leaves both untouched.
   */
  installDecider?: boolean;
  /**
   * GameState.create_snapshot() (src/driver/snapshot.ts): 'view' (default) hands deciders the
   * live state, 'clone' a deep copy (cloneValue: Godot's duplicate(true)), 'check' a guard view that throws on any
   * write or stale read (test/snapshot-guard.test.ts runs the recorded games with it).
   */
  snapshotMode?: SnapshotMode;
  /**
   * Which seats of the GAME are AI (default: `isAi`). Differs from `isAi` (the seats this
   * driver plays) when each seat runs its own driver (networked AI-vs-AI): the roll-off gate
   * (AIPlayer: suppressed while any seat is human) asks this.
   */
  aiSeats?: (player: number) => boolean;
  /**
   * Test mode: every AI decision region (decide(), the reactive handlers and the installed
   * in-action decider; not the engine's available actions) must leave the live state untouched; the first
   * changed path throws LiveStateWrite (src/driver/snapshot.ts). Costs a state copy per region.
   */
  writeCheck?: boolean;
  /**
   * The host emulates Godot's AllocationGroupOverlay itself (the scenario harness: its auto mode rolls
   * the AI defender's saves, APPLY_SAVES goes out on the human's Done, with the overlay's own seed
   * draws): the driver then never rolls an AI defender's pending saves (#answerAiDefenderSaves).
   * Default false: the web app has no such overlay for an AI seat, so the driver rolls them.
   */
  uiRollsDefenderSaves?: boolean;
  /**
   * AB-SEAT (AIPlayer._seat_dm): per-seat decision maker versions (src/driver/decision-maker.ts).
   * Default none: both seats play with this package's decision maker.
   */
  seatDecisionMakers?: SeatDecisionMakers;
}

export type StepOutcome = 'acted' | 'deferred' | 'idle' | 'game_over';

export interface GameResult {
  /** Why the loop stopped. */
  stopped: 'game_over' | 'idle' | 'max_steps';
  steps: number;
  submitted: number;
  accepted: number;
  winner: number | null;
}

/** One queued call_deferred (a reactive submit or a pending-advance move). */
type Deferred = () => void;

export class AiDriver implements ScoutDriver {
  readonly o: DriverOptions;
  readonly engine: EngineContext;
  readonly state: State;
  readonly isAi: (player: number) => boolean;
  readonly deferred: Deferred[] = [];
  submitted = 0;
  accepted = 0;
  #c: AiContext | null = null;
  #dm: ((player: number, current: AiContext, state: Dict) => DmCall) | null = null;

  constructor(o: DriverOptions) {
    this.o = o;
    this.engine = o.engine;
    this.state = o.state;
    this.isAi = o.isAi ?? ((p) => this.engine.seats.isAi(p));
    // AIPlayer._on_secondary_requires_interaction & co.: Godot's AI answers these inside the
    // action; the engine asks ctx.decider (one per engine context, sharing this driver's memory).
    // The in-action decider + the Command phase's pending-card responder (src/driver/install.ts),
    // where the context has none; the window decider is the host's (replay: scripted or AiWindowDecider).
    if (o.installDecider !== false) {
      installAi(this.engine, { mem: o.mem, data: o.data, abilityEffects: o.abilityEffects, loadout: o.loadout, isAi: this.isAi, log: o.log, windowDecider: false });
    }
    if (o.writeCheck === true && this.engine.decider) guardDecider(this.engine.decider, 'in-action decider', (st: State) => st);
    registerAll();
  }

  /** The AiContext over the live state (ports are cheap; rebuilt lazily). */
  get c(): AiContext {
    this.#c ??= createAiContext(this.#contextOptions(this.state));
    return this.#c;
  }

  /** The context options over a state (the live one or a snapshot copy). */
  #contextOptions(st: State): AiContextOptions {
    return { mem: this.o.mem, data: this.o.data, abilityEffects: this.o.abilityEffects, engine: this.engine, state: st,
      log: this.o.log, debug: this.o.debug, ports: { ...enginePorts(this.engine, st, this.o.loadout), ...(this.o.ports ?? {}) } };
  }

  /**
   * AIPlayer._dm(player): the seat's decision maker version and its context over `c`'s
   * state `st`, or the current decision maker with `c` itself (src/driver/decision-maker.ts).
   */
  dm(player: number, c: AiContext = this.c, st: State = this.state): DmCall {
    if (this.o.seatDecisionMakers === undefined) return { dm: CURRENT, c };
    this.#dm ??= seatDmResolver(this.o.seatDecisionMakers, (x) => this.#contextOptions(x as State));
    return this.#dm(player, c, st as Dict);
  }

  /** writeCheck: run an AI decision region and assert it wrote nothing into the live state. */
  #noWrites<T>(label: string, fn: () => T): T {
    return this.o.writeCheck === true ? assertNoWrites(this.state, label, fn) : fn();
  }

  /** An AiContext whose state and engine ports are the given snapshot copy ('clone' decisions, suggestions). */
  contextFor(snapshot: Dict): AiContext {
    return this.#snapshotContext(snapshot);
  }

  /** An AiContext whose state and engine ports are the given snapshot copy ('clone' decisions). */
  #snapshotContext(snapshot: Dict): AiContext {
    return createAiContext(this.#contextOptions(snapshot as State));
  }

  get mem(): AiMemory {
    return this.o.mem;
  }

  /** Bumped whenever the live state may change (every dispatch, phase start): snapshot staleness. */
  #epoch = 0;

  /**
   * Not in Godot (a guard against a copied stall): the current phase's validate of `action`
   * on a deep copy of the live state that `prepare` first edits (e.g. a selection the action
   * presupposes). The live state, the RNG and the epoch are untouched.
   */
  validateOnCopy(action: Dict, prepare: (s: Dict) => void): { valid: boolean; errors: unknown[] } {
    const handler = this.engine.registry.get(Number(this.state.meta?.phase));
    if (handler === undefined) return { valid: true, errors: [] };
    const copy = cloneStructured(this.state) as State;
    prepare(copy as Dict);
    const v = handler.validate(this.engine, copy, action as Action);
    return { valid: !!v.valid, errors: (v.errors ?? []) as unknown[] };
  }

  snapshot(): Dict {
    const mode = this.o.snapshotMode ?? 'view';
    if (mode === 'view') return this.state as Dict;
    // GameState.create_snapshot: duplicate(true), Godot value types kept (cloneValue; a
    // structuredClone would turn PackedVector2Array terrain polygons into plain objects).
    if (mode === 'clone') return cloneValue(this.state) as Dict;
    patchStructuredCloneForGuards();
    return guardedView(this.state, () => this.#epoch, this.#epoch) as Dict;
  }

  available(): Dict[] {
    return availableActions(this.engine, this.state);
  }

  requestEvaluation(): void {}

  bumpActions(): void {
    this.mem.driver.currentPhaseActions += 1;
  }

  unitName(unitId: string): string {
    const u = get(get(this.state, 'units', {}), unitId, {}) as Dict;
    return String(get(get(u, 'meta', {}), 'name', unitId));
  }

  logThinking(player: number, text: string): void {
    this.c.log(`AIPlayer: [P${player} thinking] ${text}`);
  }

  /** AI3's MoveDriverIo over this driver (route_action counts toward the phase action counter, as AIPlayer). */
  get moveIo(): MoveDriverIo {
    return {
      submit: (a) => {
        this.bumpActions();
        const r = this.submit(a);
        return { success: r.success, error: r.error, errors: r.errors, ...(r.result ?? {}) };
      },
      snapshot: () => this.snapshot(),
      dm: (player) => this.dm(player),
    };
  }

  /** The begun move's cap: units[u].flags.move_cap_inches (where Godot writes it), else phase_state.movement.active_moves. */
  moveCapOf(unitId: string): number {
    const f = this.state.units?.[unitId]?.flags?.move_cap_inches;
    return Number(f ?? this.state.phase_state?.movement?.active_moves?.[unitId]?.move_cap_inches ?? 0.0);
  }

  /** Start play in meta.phase (new game / loaded state): PhaseManager enters it. */
  start(): void {
    this.#epoch += 1;
    this.#handleEvents(startPhase(this.engine, this.state, { observer: this.o.observer }));
  }

  /** NetworkIntegration.route_action(action) through the engine pipeline. */
  submit(action: Dict): SubmitResult {
    // check mode: an action can hold guarded snapshot views of an earlier epoch (deferred submits);
    // the patched global structuredClone unwraps them, cloneStructured would read through the guard.
    const act = ((this.o.snapshotMode ?? 'view') === 'check' ? structuredClone(action) : cloneStructured(action)) as Action;
    this.o.beforeSubmit?.(this.state);
    const r = this.o.dispatch !== undefined ? this.o.dispatch(act) : dispatch(this.engine, this.state, act, { observer: this.o.observer });
    this.submitted += 1;
    // The state may have changed unless the action was refused before the phase processed it.
    if (r.success || !(r.failure === 'invalid' || r.failure === 'no_handler' || r.failure === 'unported_action')) this.#epoch += 1;
    const out: SubmitResult = { success: r.success, error: r.error, errors: r.errors, result: (r.result ?? {}) as Dict, dispatch: r };
    if (r.success) this.accepted += 1;
    this.o.onSubmit?.(action, out);
    this.#handleEvents(r);
    return out;
  }

  /**
   * Hear the events of an action another component dispatched on this driver's
   * state (a local game's human seat, a host applying another seat's action):
   * the same listeners submit() runs, so reactive prompts for this driver's
   * seats are answered.
   */
  observe(r: DispatchResult): void {
    this.#epoch += 1;
    this.#handleEvents(r);
  }

  /**
   * AIPlayer.record_window_stratagem_use (AIPlayer.gd:748-770), which BasePhase calls when the AI
   * used a stratagem window inside the phase (no AI action is submitted for it; the engine's
   * ai_window_stratagem_used event): USE_WINDOW_STRATAGEM in _action_log,
   * "AI uses <name>[ with <target>][ at <secondary>]".
   */
  #recordWindowStratagemUse(ev: Dict): void {
    const display = (uid: string): string => {
      const meta = get(get(get(this.state, 'units', {}), uid, {}) as Dict, 'meta', {}) as Dict;
      return String(get(meta, 'display_name', get(meta, 'name', uid)));
    };
    const tid = String(ev.targetUnitId ?? '');
    const sec = String(ev.secondaryId ?? '');
    let desc = `AI uses ${String(ev.stratagemName ?? '')}`;
    if (tid !== '') desc += ` with ${display(tid)}`;
    if (sec !== '') desc += ` at ${display(sec)}`;
    appendActionLog(this.mem.driver, { phase: Number(ev.phaseType ?? this.state.meta?.phase), action_type: 'USE_WINDOW_STRATAGEM', description: desc, player: ev.player, stratagem_id: String(ev.stratagemId ?? ''), window_id: String(ev.windowId ?? '') });
  }

  /** PhaseManager.phase_action_taken / phase_changed listeners, then the phase signals the AI listens to. */
  #handleEvents(r: DispatchResult): void {
    for (const ev of r.events) {
      if (ev.type === 'action_taken') {
        // SOAK-1: progress resets the consecutive-failure counter; AI-01 record cleared.
        this.mem.driver.currentPhaseActions = 0;
        this.mem.driver.ai01Answer = {};
      } else if (ev.type === 'phase_changed') {
        // _on_phase_changed
        onPhaseChangedResets(this.mem);
      } else if (ev.type === 'decision_required') {
        const h = reactiveHandlerFor(ev.kind, Number(this.state.meta?.phase));
        // Godot's signals pass the player as an argument; most engine events carry it only on the
        // event (data has no `player`), so the handlers read it from data with the event's as default.
        if (h !== null) this.#noWrites(`reactive ${String(ev.kind)}`, () => h(this, ev.player, { player: ev.player, ...(ev.data as Dict) }));
      } else if (ev.type === 'phase_signal' && ev.name === 'unit_move_begun') {
        this.#onUnitMoveBegun(ev.data as Dict);
      } else if (ev.type === 'ai_window_stratagem_used') {
        this.#recordWindowStratagemUse(ev as unknown as Dict);
      } else if (ev.type === 'phase_signal' && ev.name === 'reactive_stratagem_opportunity') {
        // ShootingPhase.reactive_stratagem_opportunity -> _on_reactive_stratagem_opportunity
        // (AIPlayer.gd:1145, :1243). The engine emits it only for a defender its seats call human
        // (a room where this AI plays a seat of its own); the handler answers for this driver's AI
        // seats only. Skipped when the same action also raised it as a decision_required event.
        if (!r.events.some((e) => e.type === 'decision_required' && e.kind === 'reactive_stratagem')) {
          const data = (ev.data ?? {}) as Dict;
          const dp = Number(get(data, 'defending_player', 0));
          const h = reactiveHandlerFor('reactive_stratagem', Number(this.state.meta?.phase));
          if (h !== null) this.#noWrites('reactive reactive_stratagem_opportunity', () => h(this, dp, { player: dp, ...data }));
        }
      }
    }
  }

  /** _on_unit_move_begun(unit_id, mode): a deferred BEGIN_* resumes (call_deferred) once the move exists. */
  #onUnitMoveBegun(data: Dict): void {
    const unitId = String(get(data, 'unit_id', ''));
    if (!this.mem.driver.pendingAdvanceMoves.has(unitId)) return;
    this.defer(() => void onUnitMoveBegun(this.c, unitId, this.moveIo, (u) => this.moveCapOf(u)));
  }

  /** call_deferred */
  defer(fn: Deferred): void {
    this.deferred.push(fn);
  }

  /** _submit_reactive_action -> _execute_reactive_action_deferred */
  submitReactive(player: number, decision: Dict): void {
    this.defer(() => {
      if (this.gameOver()) return;
      // GODOT DEFECT AI4-REROLL-DOUBLE: a Command Re-roll answer queued by command_reroll_opportunity can be stale by
      // the time it runs (the movement retry's synchronous DECLINE answered first): Godot sends it anyway and the
      // engine refuses it ("Not awaiting a Command Re-roll decision"). Fixed behind the switch: a stale answer is dropped.
      const rt = String(get(decision, 'type', ''));
      if ((rt === 'USE_COMMAND_REROLL' || rt === 'DECLINE_COMMAND_REROLL') && !godotDefect(this.engine, 'AI4-REROLL-DOUBLE')) {
        const handler = this.engine.registry.get(Number(this.state.meta?.phase));
        const v = handler?.validate(this.engine, this.state, decision as Action);
        if (v !== undefined && !v.valid && ((v.errors ?? []) as unknown[]).some((e) => String(e).includes('Not awaiting a Command Re-roll decision'))) {
          this.c.log(`AIPlayer: Reactive ${rt} for ${String(get(decision, 'actor_unit_id', '?'))} dropped — the re-roll was already answered (AI4-REROLL-DOUBLE fixed)`);
          return;
        }
      }
      // _execute_reactive_action_deferred (AIPlayer.gd:1806-1812): the decision goes into
      // _action_log (the game record's action_log, actions_taken) before it is routed.
      appendActionLog(this.mem.driver, { phase: Number(this.state.meta?.phase), action_type: get(decision, 'type', ''), description: get(decision, '_ai_description', String(get(decision, 'type', 'unknown'))), player });
      this.c.log(`AIPlayer: Reactive stratagem — Player ${player} executing: ${String(get(decision, 'type', '?'))} (${String(get(decision, '_ai_description', get(decision, 'type', 'unknown')))})`);
      this.bumpActions();
      const res = this.submit(decision);
      if (get(decision, '_ai01', false) === true) this.mem.driver.ai01Answer = { ...this.mem.driver.ai01Answer, inflight: false };
      if (!res.success) this.c.log(`AIPlayer: Reactive action failed: ${String(get(decision, 'type', '?'))} - Error: ${String(res.error ?? res.errors ?? 'Unknown error')}`);
    });
  }

  /** AIPlayer._append_action_log for a reactive sequence's step (src/driver/reactive.ts). */
  logAction(player: number, actionType: string, description: string): void {
    appendActionLog(this.mem.driver, { phase: Number(this.state.meta?.phase), action_type: actionType, description, player });
  }

  /** Flush call_deferred work (items queued while flushing run in the same flush). */
  drainDeferred(): boolean {
    let ran = false;
    while (this.deferred.length > 0) {
      const fn = this.deferred.shift()!;
      fn();
      ran = true;
    }
    return ran;
  }

  gameOver(): boolean {
    return queries.gameEndHandled(this.state) || queries.isGameComplete(this.state);
  }

  /** AIPlayer._evaluate_and_act */
  evaluateAndAct(): StepOutcome {
    if (this.gameOver()) return 'game_over';
    // Godot's UI refresh (token loadout stamping, the Select-Shooter list) runs on the live state
    // right after each action and on phase entry, so it has stamped before the AI's next evaluate
    // reads the board (idempotent; also run before every submit).
    this.o.beforeSubmit?.(this.state);
    if (suppressedForRollOff(this.state, this.o.aiSeats ?? this.isAi)) return 'idle';
    const active = queries.activePlayer(this.state);
    // AI-01: an AI-owned pending stratagem window nothing answered (seat taken over).
    if (this.#answerAiOwnedPendingWindow()) return 'acted';
    // An AI seat's Advance roll waits on its Command Re-roll answer: answer it, never re-BEGIN.
    if (this.#answerPendingAdvanceReroll()) return 'acted';
    // This AI seat owes the saves of another player's attack (a human's staged shooting / melee).
    if (this.#answerAiDefenderSaves(active)) return 'acted';
    let acting = active;
    // A driver for ONE seat (per-seat drivers: a networked room, a worker seat): an activation's
    // attack steps are the active fighter's OWNER's (Y6 fightSeatGate), never the other seat's
    // fighter. Godot's single AIPlayer plays every AI seat and answers them as
    // current_selecting_player (GODOT DEFECT Y6-6): unchanged when this driver plays both seats,
    // as in the recorded games.
    let fighterStep = false;
    // GODOT DEFECT Y6-6 fixed: the rules refuse another seat's attack steps, so the driver acts for the fighter's owner
    // when it plays both seats too
    if (!(this.isAi(1) && this.isAi(2)) || !godotDefect(this.engine, 'Y6-6')) { // GODOT DEFECT Y6-6 fixed
      const fighter = activeFighterOwner(this.state);
      if (fighter > 0 && this.available().some((a) => ACTIVATION_STEPS.has(String(a.type ?? '')))) {
        if (!this.isAi(fighter)) return 'idle';
        acting = fighter;
        fighterStep = true;
      }
    }
    const fp = fightSelectingPlayer(this.engine, this.state);
    if (!fighterStep && fp > 0 && fp !== active) {
      if (this.isAi(fp)) acting = fp;
      // Per-seat drivers (aiSeats): the selecting / consolidating seat is another AI's driver —
      // it acts; this one must not answer for the active player meanwhile (Godot's single
      // AIPlayer never meets this case: it plays both seats).
      else if (this.o.aiSeats !== undefined && this.o.aiSeats(fp)) return 'idle';
    }
    // Per-seat drivers (aiSeats; watch mode's two worker seats): a roll-off step the phase offers to one seat
    // (CHOOSE_DEPLOYMENT to the roll-off winner) is that seat's to send. Godot's single AIPlayer plays both
    // seats and submits it as the winner through _ai_player_override; a seat's client sends only as its own
    // seat, so the active seat's override was refused (and retried) while the winner's seat idled.
    if (!fighterStep && this.o.aiSeats !== undefined && !(this.isAi(1) && this.isAi(2))) {
      const ph = Number(this.state.meta?.phase);
      if (ph === Phase.ROLL_OFF || ph === Phase.FIRST_TURN_ROLLOFF) {
        const owner = gdInt(get(this.available()[0] ?? {}, 'player', 0));
        if (owner > 0 && owner !== acting) {
          if (this.isAi(owner)) acting = owner;
          else if (this.o.aiSeats(owner)) return 'idle';
        }
      }
    }
    // Human seats (AIPlayer.is_ai_player over the GAME's seats): the AI idles while a human owns
    // the fight-phase step or owes a defender decision (saves, a reactive window); their UI
    // resolves it. Never true in AI-vs-AI.
    const gameAi = this.o.aiSeats ?? this.isAi;
    // Each human gate answers only a seat that is not an AI: with both seats AI they are all 0 /
    // false, so an AI-vs-AI game skips their walks (fight selection, defender windows, cards).
    const humanSeat = !(gameAi(1) && gameAi(2));
    if (humanSeat && humanFightTurnPending(this.engine, this.state, gameAi) > 0) return 'idle';
    if (humanSeat && humanDefenderWindowPending(this.state, gameAi) > 0) return 'idle';
    const rp = pendingReactiveWindowPlayer(this.state);
    if (rp > 0) {
      if (!this.isAi(rp)) return 'idle';
      if (rp !== acting) acting = rp;
    }
    if (!this.isAi(acting)) return 'idle';
    // a when-drawn secondary interaction waits on a human's choice
    if (humanSeat && humanSecondaryInteractionPending(this.state, gameAi)) return 'idle';
    if (this.mem.driver.currentPhaseActions >= MAX_ACTIONS_PER_PHASE) {
      this.#maxActionsEscape();
      return 'acted';
    }
    return this.#executeNextAction(acting);
  }

  /**
   * A paused Advance roll of an AI seat's unit (MovementPhase._awaiting_reroll_decision) with no
   * answer queued. Godot answers it only from the one-shot command_reroll_opportunity signal
   * (AIPlayer._on_command_reroll_opportunity); a seat whose queued answer was dropped (a replica
   * resync clears call_deferred work) never heard it again and re-sent BEGIN_ADVANCE, which the
   * phase accepts and re-rolls, pausing again (Z4-4: x250). Re-raise the opportunity from the
   * phase's pending data through the same handler, as the stall recovery re-emits a missed one-shot
   * signal (AIPlayer._attempt_gate_recovery). In a game whose answer was not lost this never fires:
   * the answer is drained before the next evaluation.
   */
  #answerPendingAdvanceReroll(): boolean {
    if (Number(this.state.meta?.phase) !== Phase.MOVEMENT) return false;
    const ms = (this.state.phase_state?.movement ?? {}) as Dict;
    if (ms._awaiting_reroll_decision !== true) return false;
    const uid = String(get(ms, '_reroll_pending_unit_id', ''));
    const unit = get(get(this.state, 'units', {}), uid, {}) as Dict;
    const owner = gdInt(get(unit, 'owner', queries.activePlayer(this.state)));
    if (!this.isAi(owner)) return false;
    if (this.deferred.length > 0) return true;
    const pd = (get(ms, '_reroll_pending_data', {}) ?? {}) as Dict;
    const roll = gdInt(get(pd, 'advance_roll', 0));
    const unitName = String(get(pd, 'unit_name', uid));
    this.c.log(`AIPlayer: ${unitName}'s Advance roll (${roll}) is waiting on this AI's Command Re-roll answer — answering it (no BEGIN re-send)`);
    const h = reactiveHandlerFor('command_reroll', Phase.MOVEMENT);
    if (h === null) return false;
    // the shape MovementPhase emits (engine movement/advance.ts): {unit_id, player, roll_context}
    h(this, owner, { unit_id: uid, player: owner, roll_context: { roll_type: 'advance_roll', original_rolls: [roll], total: roll, unit_id: uid, unit_name: unitName, free_ability_name: String(get(pd, 'free_ability', '')) } });
    return this.deferred.length > 0;
  }

  /**
   * The saves another player's attack left for this AI seat's unit (the shooting / fight phase
   * holds the batch: pending_save_data, pending_melee_save_data). In Godot nobody in AIPlayer rolls
   * them: the save overlay does, in its auto mode for an AI defender in local play
   * (AllocationGroupOverlay._compute_auto_mode -> _on_confirm_pressed: CasualtyPreference order,
   * roll, finalize, APPLY_SAVES), and AIPlayer's stall recovery re-emits saves_required. The
   * engine's ALLOCATE_SAVES is that overlay flow (src/damage/allocate-saves.ts; an empty payload =
   * default order + auto picks, CasualtyPreference in auto mode). Without it a human's staged
   * attack on an AI unit waits forever (Y1: g70 seq 34). Never for the attacker's own seat: an AI
   * attacker's saves are rolled inside its action (ai_atomic), so AI-vs-AI is unchanged. The attacker is
   * the active player, or in the Fight phase the active fighter's owner (a P2 unit fighting in P1's turn
   * leaves the saves to the active player).
   */
  #answerAiDefenderSaves(active: number): boolean {
    if (this.o.uiRollsDefenderSaves === true) return false; // the host's save overlay rolls them (scenario harness)
    const d = pendingSavesDefender(this.state);
    // the attacker: the active player, or in the Fight phase the active fighter's owner (the opponent's unit
    // fights in your turn too: then the active player defends — AI2's driver gap, all-human engine seats)
    const fighterOwner = activeFighterOwner(this.state);
    // ... and when the save batch names its attacker, that one: Fire Overwatch's snap shots hit the ACTIVE player's
    // unit (the overwatching player shoots out of turn), so the active player is the defender (Z4 g70 seq 238)
    const attacker = pendingSavesAttacker(this.state) || fighterOwner || active;
    if (d <= 0 || d === attacker || !this.isAi(d)) return false;
    // GODOT DEFECT AI2-F3: when the fighting seat is an AI too (both seats driven by the AI, the engine pausing
    // for the active player's melee saves), Godot's AIDecisionMaker answers them with an empty save_results_list
    // (phases/fight.ts, faithful). Leave that seat to it unless the fix is on; a human attacker still gets the rolls.
    // Only when the defender IS the active player (a non-active unit fighting in the active player's turn): the
    // active AI's own fighter attacking the other AI seat is the ordinary case, rolled here (ALLOCATE_SAVES).
    if (fighterOwner > 0 && d === active && this.isAi(fighterOwner) && godotDefect(this.engine, 'AI2-F3')) return false;
    if (this.deferred.length > 0) return true;
    this.c.log(`AIPlayer: Player ${d} (AI) owes the saves of Player ${attacker}'s attack — rolling them (computer allocation, as the save overlay's auto mode)`);
    this.submitReactive(d, { type: 'ALLOCATE_SAVES', player: d, payload: {}, _ai_description: 'AI defender rolls its saves (computer allocation)' });
    return true;
  }

  /**
   * _ai01_attempt(sig): 0 = a fresh item, n = the attempts made so far (a refused answer is retried
   * once, with the fallback), -1 = the answer is in flight, -2 = given up (AIPlayer.gd:1995).
   */
  #ai01Attempt(sig: string): number {
    const a = this.mem.driver.ai01Answer as Dict;
    if (String(get(a, 'sig', '')) !== sig) return 0;
    if (get(a, 'inflight', false) === true) return -1;
    const n = gdInt(get(a, 'attempts', 0));
    return n < 2 ? n : -2;
  }

  /** _ai01_submit (AIPlayer.gd:2003). */
  #ai01Submit(sig: string, player: number, action: Dict): void {
    const a = this.mem.driver.ai01Answer as Dict;
    const prev = String(get(a, 'sig', '')) === sig ? gdInt(get(a, 'attempts', 0)) : 0;
    this.mem.driver.ai01Answer = { sig, inflight: true, attempts: prev + 1 };
    action._ai01 = true;
    this.submitReactive(player, action);
  }

  /**
   * _answer_ai_owned_pending_window (AIPlayer.gd:1868): what a seat taken over by the AI still owes
   * (Main._on_disconnect_continue_single_player), which nothing else ever answers:
   *  1. a pending BasePhase stratagem window (the AI's window decision, else DECLINE);
   *  2. the Shooting phase's reactive stratagem window (evaluate_reactive_stratagem, else DECLINE);
   *  3. a used stratagem's follow-up: the Movement reactive normal move (CONFIRM_UNIT_MOVE where the unit
   *     stands), READIED BRAWLERS' assault disembark (SKIP_ASSAULT_DISEMBARK), the Shooting reactive /
   *     surge move (ORK11E_REACTIVE_MOVE_AUTO, then _CONFIRM; _SKIP once a step is refused).
   */
  #answerAiOwnedPendingWindow(): boolean {
    const st = this.state;
    const phase = Number(st.meta?.phase);
    // 1. Generic stratagem window (BasePhase framework)
    if (st.phase_state?.base !== undefined && hasPendingStratagemWindow(st)) {
      const decider = getPendingStratagemWindowDecider(st);
      if (decider <= 0 || !this.isAi(decider)) return false;
      const w = (st.phase_state?.base?._window_pending ?? {}) as Dict;
      const wid = String(get(w, 'window_id', ''));
      const wctx = get(w, 'ctx', {}) as Dict;
      const sig = `window:${decider}:${wid}:${String(get(wctx, 'unit_id', get(wctx, 'attacker_unit_id', '')))}`;
      const attempt = this.#ai01Attempt(sig);
      if (attempt < 0) return attempt === -1; // -1: in flight; -2: given up
      let action: Dict = { type: 'DECLINE_WINDOW_STRATAGEM', player: decider, window_id: wid, _ai_description: `AI (took over Player ${decider}) declines the ${wid} stratagem window` };
      if (attempt === 0) {
        // AB-SEAT: the seat's decision maker version (AIPlayer._dm)
        const sd = this.dm(decider);
        const d = sd.dm.decideWindowStratagem(sd.c, decider, wid, get(w, 'offers', []) as Dict[], wctx);
        if (get(d, 'use', false) === true) {
          action = { type: 'USE_WINDOW_STRATAGEM', player: decider, window_id: wid, stratagem_id: String(get(d, 'stratagem_id', '')), target_unit_id: String(get(d, 'target_unit_id', '')),
            context: get(d, 'context', {}), _ai_description: `AI (took over Player ${decider}) uses ${String(get(d, 'stratagem_id', ''))} in ${wid}` };
        }
      }
      this.c.log(`AIPlayer: AI-01 answering Player ${decider}'s pending ${wid} window (seat is now AI, attempt ${attempt + 1}): ${String(action.type)}`);
      this.#ai01Submit(sig, decider, action);
      return true;
    }
    // 2. Shooting-phase reactive window (enemy_targets_unit_shooting fold-in)
    const sh = (phase === Phase.SHOOTING ? st.phase_state?.shooting : undefined) as Dict | undefined;
    if (sh !== undefined && sh.awaiting_reactive_stratagem === true) {
      const active = gdInt(st.meta?.active_player ?? 0);
      const defender = active === 1 ? 2 : 1;
      if (!this.isAi(defender)) return false;
      const rsig = `reactive:${defender}:${String(sh.active_shooter_id ?? '')}`;
      const attempt = this.#ai01Attempt(rsig);
      if (attempt < 0) return attempt === -1;
      const opp = shootingFor(this.engine, cloneValue(st) as State, null).checkReactiveStratagems();
      this.c.log(`AIPlayer: AI-01 answering Player ${defender}'s pending reactive stratagem window (seat is now AI, attempt ${attempt + 1})`);
      let action: Dict = { type: 'DECLINE_REACTIVE_STRATAGEM', player: defender, _ai_description: `AI (took over Player ${defender}) declines reactive stratagems` };
      if (attempt === 0 && get(opp, 'has_opportunities', false) === true) {
        const sd = this.dm(defender);
        const d = sd.dm.evaluateReactiveStratagem(sd.c, defender, get(opp, 'available_stratagems', []) as Dict[], get(opp, 'target_unit_ids', []) as string[], this.snapshot());
        if (!isEmpty(d)) action = { ...d, player: defender };
      }
      this.#ai01Submit(rsig, defender, action);
      return true;
    }
    // 3. A used stratagem's follow-up still waiting for its (now AI) owner
    const owner = pendingWindowDecider(st);
    if (owner <= 0 || !this.isAi(owner)) return false;
    const mv = (phase === Phase.MOVEMENT ? st.phase_state?.movement : undefined) as Dict | undefined;
    const filled = (v: unknown): v is Dict => v !== null && typeof v === 'object' && Object.keys(v as Dict).length > 0;
    let fu: Dict | null = null;
    let fsig = '';
    if (mv !== undefined && filled(mv._ork11e_reactive_move)) {
      // Movement reactive normal move (SCARPER! & co.): the AI owner ends it where the unit stands
      // (a normal move "of up to" X — 0" is legal).
      const rm = mv._ork11e_reactive_move;
      const uid = String(rm.unit_id ?? '');
      fsig = `followup:${owner}:move:${uid}`;
      fu = { type: 'CONFIRM_UNIT_MOVE', player: owner, actor_unit_id: uid, payload: {}, _ai_description: `AI (took over Player ${owner}) ends the ${String(rm.source ?? 'reactive')} move` };
    } else if (mv !== undefined && filled(mv._ork11e_assault_disembark)) {
      const remaining = (mv._ork11e_assault_disembark.remaining ?? []) as unknown[];
      if (remaining.length === 0) return false;
      fsig = `followup:${owner}:disembark:${String(remaining[0])}`;
      fu = { type: 'SKIP_ASSAULT_DISEMBARK', player: owner, actor_unit_id: String(remaining[0]), _ai_description: `AI (took over Player ${owner}) keeps ${String(remaining[0])} embarked (READIED BRAWLERS)` };
    } else if (sh !== undefined && filled(sh._ork11e_followup)) {
      // Shooting reactive / surge move: the phase's solver places it, then confirm; if either fails, the
      // unit does not move (SKIP). Steps: AUTO -> CONFIRM, and SKIP once a step is refused.
      const f = sh._ork11e_followup;
      const uid = String(f.unit_id ?? '');
      let step = this.mem.driver.ai01FollowupStep.get(uid) ?? 'auto';
      let sig = `followup:${owner}:shoot_move:${uid}:${step}`;
      const attempt = this.#ai01Attempt(sig);
      if (attempt === -1) return true;
      if (attempt !== 0) {
        if (step === 'skip') return false;
        step = 'skip';
        sig = `followup:${owner}:shoot_move:${uid}:${step}`;
      }
      this.mem.driver.ai01FollowupStep.set(uid, step === 'auto' ? 'confirm' : 'skip');
      const type = `ORK11E_REACTIVE_MOVE_${step.toUpperCase()}`;
      const action: Dict = { type, player: owner, _ai_description: `AI (took over Player ${owner}) ${step} the ${String(f.source ?? 'reactive')} move` };
      this.c.log(`AIPlayer: AI-01 finishing Player ${owner}'s pending follow-up (seat is now AI): ${type}`);
      this.#ai01Submit(sig, owner, action);
      return true;
    }
    if (fu === null) return false;
    const attempt = this.#ai01Attempt(fsig);
    if (attempt < 0) return attempt === -1;
    this.c.log(`AIPlayer: AI-01 finishing Player ${owner}'s pending follow-up (seat is now AI, attempt ${attempt + 1}): ${String(fu.type)}`);
    this.#ai01Submit(fsig, owner, fu);
    return true;
  }

  /** The MAX_ACTIONS_PER_PHASE escape (SOAK-1 / SOAK-2 tiers), then a forced phase advance. */
  #maxActionsEscape(): void {
    this.c.log(`AIPlayer: Hit max actions (${MAX_ACTIONS_PER_PHASE}) without progress! Attempting to unstick the phase.`);
    const fallback = this.available();
    const handler = this.engine.registry.get(Number(this.state.meta?.phase));
    for (const wanted of ['end', 'decline_skip', 'abort', 'any']) {
      for (const fa of fallback) {
        const ft = String(get(fa, 'type', ''));
        const m = wanted === 'end' ? ft.startsWith('END_') || ft === 'GAME_OVER'
          : wanted === 'decline_skip' ? ft.startsWith('DECLINE_') || ft.startsWith('SKIP_')
            : wanted === 'abort' ? ft.startsWith('ABORT_') : true;
        if (!m) continue;
        if (handler !== undefined) {
          const v = handler.validate(this.engine, this.state, fa as Action);
          if (!v.valid) {
            this.c.log(`AIPlayer: Max actions fallback — skipping ${ft} (would fail: ${JSON.stringify(v.errors ?? [])})`);
            continue;
          }
        }
        this.c.log(`AIPlayer: Max actions fallback — routing ${ft} to make progress`);
        this.submit(fa);
        return;
      }
    }
    throw new Error(`AIPlayer: no valid fallback action in phase ${this.state.meta?.phase} — forcing phase advance (PhaseManager.advance_to_next_phase) is not wired in the TS driver`);
  }

  /** AIPlayer._execute_next_action(player) */
  #executeNextAction(player: number): StepOutcome {
    const d = this.mem.driver;
    const phase = Number(this.state.meta?.phase);
    const snapshot = this.snapshot();
    // Not write-checked: the engine's get_available_actions stamps lazily resolved loadouts into the
    // live state as Godot's does (part of Godot's hashed state; an AI-driven replay with a no-write
    // available-actions diverges at the first SHOOTING action of every recorded game).
    let available = this.available();
    if (d.failedDeployUnitIds.length > 0) {
      available = available.filter((a) => {
        const t = get(a, 'type', '');
        if (t === 'DEPLOY_UNIT' || t === 'PLACE_IN_RESERVES') return !d.failedDeployUnitIds.includes(String(get(a, 'unit_id', '')));
        if (t === 'CONFIRM_DISEMBARK') return !d.failedDeployUnitIds.includes(String(get(a, 'actor_unit_id', '')));
        return true;
      });
    }
    if (d.failedReinforcementUnitIds.length > 0) available = available.filter((a) => get(a, 'type', '') !== 'PLACE_REINFORCEMENT' || !d.failedReinforcementUnitIds.includes(String(get(a, 'unit_id', ''))));
    if (d.failedTransportIds.length > 0) available = available.filter((a) => get(a, 'type', '') !== 'DECLARE_TRANSPORT_EMBARKATION' || !d.failedTransportIds.includes(String(get(a, 'transport_id', ''))));
    if (available.length === 0) {
      this.c.log(`AIPlayer: No available actions for player ${player} in phase ${phase}`);
      return 'idle';
    }
    this.c.log(`AIPlayer: Player ${player} deciding in phase ${phase} with ${available.length} available actions`);
    // 'clone': Godot's AI queries its create_snapshot() copy; lazily resolved data (e.g. the
    // RulesEngine's in-place loadout stamping) must land in that copy, not in the live state
    // (a networked replica would otherwise diverge from the room). The decision's context and
    // ports are bound to the snapshot then; 'view' / 'check' read the live state (proven
    // write-free by the check guard).
    const dc = (this.o.snapshotMode ?? 'view') === 'clone' ? this.#snapshotContext(snapshot) : this.c;
    const sd = this.dm(player, dc, dc === this.c ? this.state : (snapshot as State));
    let decision = this.#noWrites(`decide (phase ${phase}, P${player})`, () => sd.dm.decide(sd.c, phase, snapshot, available, player));
    if (isEmpty(decision)) {
      for (const fa of available) {
        const ft = String(get(fa, 'type', ''));
        if (ft.startsWith('DECLINE_') || ft.startsWith('CANCEL_')) {
          decision = { type: ft, _ai_description: `AI declines unhandled window (${ft})` };
          if (Object.hasOwn(fa, 'actor_unit_id')) decision.actor_unit_id = fa.actor_unit_id;
          if (Object.hasOwn(fa, 'unit_id')) decision.unit_id = fa.unit_id;
          this.c.log(`AIPlayer: SOAK-2 — no evaluator for this window, declining via ${ft}`);
          break;
        }
      }
      if (isEmpty(decision)) {
        d.currentPhaseActions += 1;
        return 'acted';
      }
    }
    decision.player = player;
    if (Object.hasOwn(decision, '_ai_player_override')) decision.player = gdInt(decision._ai_player_override);
    // AIPlayer._execute_next_action (:2349-2380): the decision batch (AI Gameplay Visualizer
    // export / the M1 game record's `decisions`) and the action-log entry, before routing.
    this.#recordDecision(player, phase, snapshot, decision);
    this.o.onDecision?.(player, cloneStructured(decision));
    // AIPlayer consumes the thinking / record payloads; they are not part of the routed action.
    delete decision._ai_thinking_steps;
    delete decision._ai_decision_records;
    delete decision._ai_thinking_context;
    this.c.log(`AIPlayer: Player ${player} executing: ${String(get(decision, 'type', '?'))} (${String(get(decision, '_ai_description', get(decision, 'type', 'unknown')))})`);
    d.currentPhaseActions += 1;
    const result = this.submit(decision);
    if (!result.success) this.#onFailure(player, decision, result, snapshot);
    else this.#onSuccess(player, decision, result);
    return 'acted';
  }

  /** AIPlayer.gd:2349-2380: the decision batch (ring of maxDecisionRecordBatches) and _append_action_log. */
  #recordDecision(player: number, phase: number, snapshot: Dict, decision: Dict): void {
    const d = this.mem.driver;
    const records = get(decision, '_ai_decision_records', []);
    if (Array.isArray(records) && records.length > 0) {
      const meta = get(snapshot, 'meta', {}) as Dict;
      d.allDecisionRecords.push({
        round: get(meta, 'battle_round', get(snapshot, 'battle_round', 1)),
        phase_name: (PHASE_DISPLAY_NAMES[phase] ?? 'unknown').toLowerCase(),
        player,
        records,
        thinking_steps: get(decision, '_ai_thinking_steps', []),
        actions: [{ type: get(decision, 'type', ''), description: get(decision, '_ai_description', '') }],
      });
      d.decisionBatchesTotal += 1;
      // MEM-4: bound retained batches (oldest drop first)
      while (d.allDecisionRecords.length > d.maxDecisionRecordBatches) {
        d.allDecisionRecords.shift();
        d.decisionRecordsDropped += 1;
      }
    }
    appendActionLog(d, { phase, action_type: get(decision, 'type', ''), description: get(decision, '_ai_description', String(get(decision, 'type', 'unknown'))), player });
  }

  #onSuccess(player: number, decision: Dict, result: SubmitResult): void {
    const d = this.mem.driver;
    d.selectFighterRetryCount = 0;
    const type = String(get(decision, 'type', ''));
    if (type === 'DECLARE_TRANSPORT_EMBARKATION') {
      const tid = String(get(decision, 'transport_id', ''));
      if (tid !== '' && !d.failedTransportIds.includes(tid)) d.failedTransportIds.push(tid);
    }
    if (type === 'DEPLOY_UNIT' || type === 'PLACE_REINFORCEMENT') return;
    // The phase plug-in's own follow-up (e.g. AI3's movement staging) wins; built-ins are the fallback.
    const fu = phasePlugin(Number(result.dispatch?.phase ?? this.state.meta?.phase))?.followUps?.[type];
    if (fu !== undefined) {
      fu(this, player, decision, result);
      return;
    }
    if ((type === 'BEGIN_NORMAL_MOVE' || type === 'BEGIN_ADVANCE' || type === 'BEGIN_FALL_BACK') && Object.hasOwn(decision, '_ai_model_destinations')) {
      afterMovementBegin(this.c, player, decision, { success: true, ...(result.result ?? {}) }, this.moveIo, (u) => this.moveCapOf(u));
      return;
    }
    if (type === 'BEGIN_SCOUT_MOVE' && Object.hasOwn(decision, '_ai_scout_destinations')) {
      executeAiScoutMovement(this, player, decision);
      return;
    }
  }

  /** The failure branch of _execute_next_action (AIPlayer.gd:2422-2643). */
  #onFailure(player: number, decision: Dict, result: SubmitResult, snapshot: Dict): void {
    const d = this.mem.driver;
    const type = String(get(decision, 'type', ''));
    const err = result.error ?? result.errors ?? 'Unknown error';
    this.c.log(`AIPlayer: Action failed: ${type} - Error: ${String(err)}`);
    const plugin = phasePlugin(Number(result.dispatch?.phase ?? this.state.meta?.phase));
    const custom = plugin?.failures?.[type];
    if (custom !== undefined) {
      custom(this, player, decision, result);
      return;
    }
    const name = (id: string): string => this.unitName(id);
    switch (type) {
      case 'SELECT_FIGHTER': {
        d.selectFighterRetryCount += 1;
        const stepOver = this.#fightStepOver();
        if (!stepOver && !this.#fightPassAvailable(player)) return;
        if (!stepOver && d.selectFighterRetryCount <= 3) return;
        d.selectFighterRetryCount = 0;
        d.currentPhaseActions += 1;
        this.submit({ type: 'END_FIGHT', player, _ai_description: `End fight — ${name(String(get(decision, 'unit_id', '')))} could not be selected` });
        return;
      }
      case 'DEPLOY_UNIT': {
        const out = handleFailedDeployment(this.c, snapshot, player, decision, (a) => {
          d.currentPhaseActions += 1;
          const r = this.submit(a);
          return { success: r.success, error: r.error };
        });
        void out;
        return;
      }
      case 'APPLY_CHARGE_MOVE':
      case 'APPLY_HEROIC_INTERVENTION_MOVE': {
        const uid = String(get(decision, 'actor_unit_id', ''));
        if (uid === '') return;
        const isHi = type === 'APPLY_HEROIC_INTERVENTION_MOVE';
        d.currentPhaseActions += 1;
        this.submit({ type: isHi ? 'ABORT_HEROIC_INTERVENTION_MOVE' : 'SKIP_CHARGE', actor_unit_id: uid, player, payload: isHi ? { reason: 'move validation failed' } : {},
          _ai_description: `${isHi ? 'Heroic Intervention failed' : 'Skipped charge'} for ${name(uid)} — move validation failed` });
        return;
      }
      case 'PILE_IN': {
        const uid = String(get(decision, 'unit_id', get(decision, 'actor_unit_id', '')));
        if (uid === '') return;
        if (d.pileInRetryUnits.includes(uid)) {
          d.pileInRetryUnits.splice(d.pileInRetryUnits.indexOf(uid), 1);
          d.currentPhaseActions += 1;
          this.submit(skipOrStrike(this.engine, this.state, { type: 'SKIP_UNIT', unit_id: uid, player, _ai_description: `Skip ${name(uid)} — pile-in double failure` }));
        } else {
          d.pileInRetryUnits.push(uid);
          d.currentPhaseActions += 1;
          this.submit({ type: 'PILE_IN', unit_id: uid, actor_unit_id: uid, movements: {}, player, _ai_description: `Pile-in ${name(uid)} — no movement (validation failed)` });
        }
        return;
      }
      case 'CONSOLIDATE': {
        const uid = String(get(decision, 'unit_id', get(decision, 'actor_unit_id', '')));
        if (uid === '') return;
        if (isEmpty(get(decision, 'movements', {}))) return;
        d.currentPhaseActions += 1;
        this.submit({ type: 'CONSOLIDATE', unit_id: uid, actor_unit_id: uid, movements: {}, player, _ai_description: `Consolidate ${name(uid)} — no movement (validation failed)` });
        return;
      }
      case 'ASSIGN_ATTACKS': {
        const uid = String(get(decision, 'unit_id', ''));
        if (uid === '') return;
        d.currentPhaseActions += 1;
        this.submit(skipOrStrike(this.engine, this.state, { type: 'SKIP_UNIT', unit_id: uid, player, _ai_description: `Skip ${name(uid)} — attack validation failed` }));
        return;
      }
      case 'SHOOT': {
        const uid = String(get(decision, 'actor_unit_id', ''));
        if (uid === '') return;
        const errs = result.errors;
        let reason = '';
        if (Array.isArray(errs) && errs.length > 0) reason = [...new Set(errs)].join('; ');
        else reason = String(err);
        d.currentPhaseActions += 1;
        this.submit({ type: 'SKIP_UNIT', actor_unit_id: uid, player, _ai_description: `Skipped ${name(uid)} — ${reason}` });
        return;
      }
      case 'DECLARE_TRANSPORT_EMBARKATION': {
        const tid = String(get(decision, 'transport_id', ''));
        if (tid !== '') d.failedTransportIds.push(tid);
        return;
      }
      case 'BEGIN_NORMAL_MOVE':
      case 'BEGIN_ADVANCE':
      case 'BEGIN_FALL_BACK': {
        const uid = String(get(decision, 'actor_unit_id', ''));
        if (uid === '') return;
        const s = this.dm(player);
        s.dm.clearMovementIntent(s.c, player, uid);
        d.currentPhaseActions += 1;
        this.submit({ type: 'REMAIN_STATIONARY', actor_unit_id: uid, player, _ai_description: `${name(uid)} remained stationary — movement failed` });
        return;
      }
      case 'CONFIRM_DISEMBARK': {
        const uid = String(get(decision, 'actor_unit_id', ''));
        if (uid !== '' && !this.mem.caches.failedDisembarkUnitIds.includes(uid)) this.mem.caches.failedDisembarkUnitIds.push(uid);
        return;
      }
      case 'USE_HEROIC_INTERVENTION':
        d.currentPhaseActions += 1;
        this.submit({ type: 'DECLINE_HEROIC_INTERVENTION', player, _ai_description: 'Declined Heroic Intervention (action failed)' });
        return;
      case 'PLACE_REINFORCEMENT':
        handleFailedReinforcement(this.c, snapshot, player, decision, (a) => {
          d.currentPhaseActions += 1;
          const r = this.submit(a);
          return { success: r.success, error: r.error };
        });
        return;
      default:
        // SOAK-2: re-evaluate against fresh offers (the loop does).
        return;
    }
  }

  /** _fight_step_over (true when unreadable, as Godot's defensive default). */
  #fightStepOver(): boolean {
    const fp = this.state.phase_state?.fight;
    if (fp === undefined || fp.sequencer_11e === null || fp.sequencer_11e === undefined) return true;
    const plugin = phasePlugin(Phase.FIGHT)?.helpers?.fightStepOver as unknown as ((s: State) => boolean) | undefined;
    if (plugin !== undefined) return plugin(this.state);
    return true;
  }

  /** _fight_pass_available(player): FightPhase.get_end_fight_status (Y6). */
  #fightPassAvailable(player: number): boolean {
    const fn = phasePlugin(Phase.FIGHT)?.helpers?.fightPassAvailable as unknown as ((s: State, p: number) => boolean) | undefined;
    return fn !== undefined ? fn(this.state, player) : false;
  }

  /** One frame: flush deferred calls, else evaluate once. */
  step(): StepOutcome {
    if (this.drainDeferred()) return 'deferred';
    return this.evaluateAndAct();
  }

  /** while (!gameOver) step() */
  runGame(): GameResult {
    const max = this.o.maxSteps ?? 100000;
    let steps = 0;
    let idle = 0;
    while (steps < max) {
      const out = this.step();
      steps += 1;
      if (out === 'game_over') break;
      if (out === 'idle') {
        idle += 1;
        if (idle >= 2) return { stopped: 'idle', steps, submitted: this.submitted, accepted: this.accepted, winner: null };
      } else idle = 0;
    }
    const over = this.gameOver();
    const winner = over ? Number(this.state.meta?.winner ?? this.state.meta?.game_winner ?? 0) : null;
    return { stopped: over ? 'game_over' : 'max_steps', steps, submitted: this.submitted, accepted: this.accepted, winner };
  }
}

/** AIPlayer.PHASE_DISPLAY_NAMES (:3793). */
const PHASE_DISPLAY_NAMES: Readonly<Record<number, string>> = {
  [Phase.FORMATIONS]: 'Formations', [Phase.DEPLOYMENT]: 'Deployment', [Phase.SCOUT]: 'Scout Moves', [Phase.ROLL_OFF]: 'Roll-Off',
  [Phase.FIRST_TURN_ROLLOFF]: 'First-Turn Roll-Off', [Phase.COMMAND]: 'Command', [Phase.MOVEMENT]: 'Movement', [Phase.SHOOTING]: 'Shooting',
  [Phase.CHARGE]: 'Charge', [Phase.FIGHT]: 'Fight', [Phase.SCORING]: 'Scoring', [Phase.MORALE]: 'Morale',
};

/** AIPlayer._append_action_log(entry): push, then drop the oldest beyond _max_action_log_entries. */
export function appendActionLog(d: AiMemory['driver'], entry: Dict): void {
  d.actionLog.push(entry);
  while (d.actionLog.length > d.maxActionLogEntries) {
    d.actionLog.shift();
    d.turnStartLogIndex = Math.max(0, d.turnStartLogIndex - 1);
  }
}

export function phaseName(phase: number): string {
  return PHASE_NAMES[phase] ?? String(phase);
}
