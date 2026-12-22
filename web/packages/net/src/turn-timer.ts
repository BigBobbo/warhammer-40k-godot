// Turn timer / AFK policy for a Room (Godot NetworkManager T5-MP8 + P2-42:
// turn_timer, _on_turn_timeout, _auto_end_current_phase,
// _afk_player_for_current_phase, _auto_deploy_remaining_units_on_timeout,
// _broadcast_game_over). Pure: no setTimeout — the host app calls tick()
// from its own loop (or a test calls it with a fake clock), and the policy
// acts through the Room's public API (submitSystem, endGame, notify).
//
// Godot behaviour reproduced:
//   * timeout 90 s per phase; DEPLOYMENT 120 s + 15 s per unit (units not
//     embarked / attached, BOTH players' — Godot counts every unit, see the
//     note below), capped at 300 s;
//   * warnings at 30/15/10/5 s left (DEPLOYMENT 60/30/15/10/5), each once;
//   * the timer restarts on every phase change and every action;
//   * on timeout, the player waited on (an open room decision's seat — see
//     decisions.ts —, else the pending window's decider, else a phase hook,
//     else the active player) is charged one consecutive timeout; an open
//     decision with a timeout answer (decline) gets it first (Godot declines
//     only stratagem windows; the other prompts it re-arms on);
//     DEPLOYMENT: that player's UNDEPLOYED units (not embarked / attached) go
//     to Strategic Reserves; otherwise at MAX_CONSECUTIVE_TIMEOUTS (2) the
//     other player wins ('turn_timeout'); otherwise the phase is auto-ended:
//     a pending stratagem window is declined for its decider, a pending
//     follow-up re-arms only, else END_<PHASE> as the active player (an
//     auto action the engine refuses — e.g. 12.04 owed fights — re-arms).
//
// Deliberate differences (GODOT DEFECTS, not copied — this is room policy, not
// rules, and no hash depends on it): Godot resets the consecutive count on
// phase_action_taken, which also fires for its own auto_timeout action, so
// the count never reaches 2 after an auto END (the AFK game over only
// happens through the re-arm paths). Here only a seat's own action resets
// the count (`resetCountOn: 'any-action'` restores Godot's behaviour).
// And Godot's _process warning loop re-announces a larger threshold once a
// smaller one was announced (last != threshold alternates 30/15/30/...);
// here each threshold is announced once, the smallest one crossed per tick.
//
// Phase hooks (duck-typed on the registered PhaseHandler, for phases whose
// waiting rules are richer, e.g. the Fight phase's alternating selection):
//   afkPlayer?(ctx, state): number           — who is being waited on (0 = default)
//   timeoutAction?(ctx, state): Dict | null  — the auto action (null = re-arm only)

import { getPendingStratagemWindow, getPendingStratagemWindowDecider, hasPendingStratagemWindow } from '@w40k/engine/engine/windows';
import { PHASE_NAMES, Phase, UnitStatus } from '@w40k/engine/state';
import type { Dict, ResultMessage } from './protocol.ts';
import type { Room } from './room.ts';
import { timeoutAnswer } from './decisions.ts';

export const TURN_TIMEOUT_MS = 90_000;
export const MAX_CONSECUTIVE_TIMEOUTS = 2;
export const TURN_TIMEOUT_WARNINGS_S: readonly number[] = [30, 15, 10, 5];
export const DEPLOYMENT_BASE_TIMEOUT_MS = 120_000;
export const DEPLOYMENT_PER_UNIT_MS = 15_000;
export const DEPLOYMENT_MAX_TIMEOUT_MS = 300_000;
export const DEPLOYMENT_WARNINGS_S: readonly number[] = [60, 30, 15, 10, 5];

/** NetworkManager._get_end_action_for_phase. */
export const END_ACTION_FOR_PHASE: { readonly [phase: number]: string } = {
  [Phase.COMMAND]: 'END_COMMAND',
  [Phase.DEPLOYMENT]: 'END_DEPLOYMENT',
  [Phase.MOVEMENT]: 'END_MOVEMENT',
  [Phase.SHOOTING]: 'END_SHOOTING',
  [Phase.CHARGE]: 'END_CHARGE',
  [Phase.FIGHT]: 'END_FIGHT',
  [Phase.SCORING]: 'END_SCORING',
  [Phase.MORALE]: 'END_MORALE',
};

export interface TurnTimerOptions {
  /** Milliseconds clock (default Date.now). */
  clock?: () => number;
  turnTimeoutMs?: number;
  maxConsecutiveTimeouts?: number;
  /** 'seat-actions' (default): only a seat's own action resets the consecutive count. 'any-action': Godot as-is. */
  resetCountOn?: 'seat-actions' | 'any-action';
}

/** What a timeout did (also returned by tick for logs / tests). */
export interface TimeoutRecord {
  at: number;
  player: number;
  phase: number;
  consecutive: number;
  outcome: 'auto_deploy' | 'auto_end' | 'declined_window' | 'answered_decision' | 'rearm' | 'game_over';
  actions: string[];
}

type PhaseHooks = { afkPlayer?: (ctx: unknown, state: Dict) => number; timeoutAction?: (ctx: unknown, state: Dict) => Dict | null };

export class TurnTimer {
  readonly room: Room;
  private readonly clock: () => number;
  private readonly turnTimeoutMs: number;
  private readonly maxConsecutive: number;
  private readonly resetCountOn: 'seat-actions' | 'any-action';
  private deadlineAt = -1;
  private lastWarning = -1;
  private handling = false;
  consecutive = 0;
  readonly timeouts: TimeoutRecord[] = [];

  constructor(room: Room, o: TurnTimerOptions = {}) {
    this.room = room;
    this.clock = o.clock ?? (() => Date.now());
    this.turnTimeoutMs = o.turnTimeoutMs ?? TURN_TIMEOUT_MS;
    this.maxConsecutive = o.maxConsecutiveTimeouts ?? MAX_CONSECUTIVE_TIMEOUTS;
    this.resetCountOn = o.resetCountOn ?? 'seat-actions';
    room.observe((r) => this.onResult(r));
  }

  /** Arm the timer (game start / a restored room). */
  start(): void {
    this.arm();
  }

  stop(): void {
    this.deadlineAt = -1;
  }

  get running(): boolean {
    return this.deadlineAt >= 0;
  }

  /** Room-clock time the waited-on player must act by (-1: stopped). */
  get deadline(): number {
    return this.deadlineAt;
  }

  /** _afk_player_for_current_phase (an open room decision first: its deciding seat). */
  waitingOn(): number {
    const open = this.room.openDecisions();
    if (open.length > 0) return open[0].player;
    const state = this.room.state;
    const decider = getPendingStratagemWindowDecider(state);
    if (decider > 0) return decider;
    const hook = this.hooks().afkPlayer?.(this.room.ctx, state) ?? 0;
    if (hook > 0) return hook;
    return Math.trunc(Number(state.meta?.active_player ?? 0));
  }

  /** _get_timeout_for_current_phase (ms). */
  timeoutForCurrentPhase(): number {
    const state = this.room.state;
    if (Number(state.meta?.phase) !== Phase.DEPLOYMENT) return this.turnTimeoutMs;
    // P2-42 as Godot: every unit not embarked / attached, of both players (Godot's own count).
    let n = 0;
    for (const u of Object.values((state.units ?? {}) as Dict)) {
      if (u?.embarked_in != null || u?.attached_to != null) continue;
      n += 1;
    }
    return Math.min(DEPLOYMENT_BASE_TIMEOUT_MS + n * DEPLOYMENT_PER_UNIT_MS, DEPLOYMENT_MAX_TIMEOUT_MS);
  }

  /** Advance the timer to the clock: warnings, then the timeout. */
  tick(): TimeoutRecord | null {
    if (!this.running || this.ended()) return null;
    const now = this.clock();
    const left = this.deadlineAt - now;
    if (left <= 0) return this.timeout(now);
    const thresholds = Number(this.room.state.meta?.phase) === Phase.DEPLOYMENT ? DEPLOYMENT_WARNINGS_S : TURN_TIMEOUT_WARNINGS_S;
    // The smallest threshold crossed that was not announced yet (each once, in descending order).
    const crossed = thresholds.filter((t) => left <= t * 1000 && (this.lastWarning === -1 || t < this.lastWarning));
    if (crossed.length > 0) {
      const t = Math.min(...crossed);
      this.lastWarning = t;
      this.room.notify({ t: 'timer', player: this.waitingOn(), deadline: this.deadlineAt, warning: t });
      this.room.ctx.logger.info(`TurnTimer ${this.room.id}: warning - ${t}s remaining (P${this.waitingOn()})`);
    }
    return null;
  }

  private hooks(): PhaseHooks {
    const h = this.room.ctx.registry.get(Number(this.room.state.meta?.phase)) as unknown as PhaseHooks | undefined;
    return h ?? {};
  }

  private ended(): boolean {
    return this.room.gameOver !== null || this.room.state.meta?.game_ended === true;
  }

  private arm(): void {
    if (this.ended()) {
      this.stop();
      return;
    }
    this.deadlineAt = this.clock() + this.timeoutForCurrentPhase();
    this.lastWarning = -1;
    this.room.notify({ t: 'timer', player: this.waitingOn(), deadline: this.deadlineAt });
  }

  /** phase_action_taken / phase_changed: restart; a seat's own action clears the consecutive count. */
  private onResult(r: ResultMessage): void {
    if (r.by > 0 || this.resetCountOn === 'any-action') this.consecutive = 0;
    if (!this.handling) this.arm(); // a timeout re-arms once, after its own auto actions
  }

  /** _on_turn_timeout. */
  private timeout(now: number): TimeoutRecord {
    this.consecutive += 1;
    const state = this.room.state;
    const phase = Number(state.meta?.phase);
    const player = this.waitingOn();
    const name = PHASE_NAMES[phase] ?? 'UNKNOWN';
    const rec: TimeoutRecord = { at: now, player, phase, consecutive: this.consecutive, outcome: 'rearm', actions: [] };
    const log = this.room.ctx.logger;
    log.info(`TurnTimer ${this.room.id}: timeout! Player ${player} in ${name} phase (consecutive: ${this.consecutive}/${this.maxConsecutive})`);
    this.handling = true;
    try {
      if (phase === Phase.DEPLOYMENT) {
        rec.outcome = 'auto_deploy';
        const active = Math.trunc(Number(state.meta?.active_player ?? 0));
        for (const [id, u] of Object.entries((state.units ?? {}) as Dict)) {
          if (Math.trunc(Number(u?.owner ?? 0)) !== active) continue;
          if (u?.embarked_in != null || u?.attached_to != null) continue;
          if (Math.trunc(Number(u?.status ?? -1)) !== UnitStatus.UNDEPLOYED) continue;
          this.submit(rec, { type: 'PLACE_IN_RESERVES', unit_id: id, reserve_type: 'strategic_reserves', player: u.owner, auto_timeout: true });
        }
        log.info(`TurnTimer ${this.room.id}: auto-deployed ${rec.actions.length} units to Strategic Reserves`);
      } else if (this.consecutive >= this.maxConsecutive) {
        rec.outcome = 'game_over';
        this.room.endGame(3 - player, 'turn_timeout');
      } else if (this.answerDecision(rec)) {
        rec.outcome = 'answered_decision';
      } else if (hasPendingStratagemWindow(state)) {
        rec.outcome = 'declined_window';
        const pw = getPendingStratagemWindow(state);
        this.submit(rec, { type: 'DECLINE_WINDOW_STRATAGEM', player: getPendingStratagemWindowDecider(state), window_id: String(pw?.window_id ?? ''), auto_timeout: true });
      } else if (getPendingStratagemWindowDecider(state) > 0) {
        rec.outcome = 'rearm'; // a human follow-up has no generic answer
      } else {
        const hooks = this.hooks();
        const action = hooks.timeoutAction !== undefined ? hooks.timeoutAction(this.room.ctx, state) : END_ACTION_FOR_PHASE[phase] !== undefined ? { type: END_ACTION_FOR_PHASE[phase], player: Math.trunc(Number(state.meta?.active_player ?? 0)), auto_timeout: true } : null;
        if (action !== null) {
          rec.outcome = 'auto_end';
          this.submit(rec, action);
        }
      }
    } finally {
      this.handling = false;
    }
    this.timeouts.push(rec);
    if (rec.outcome === 'game_over') {
      this.stop();
    } else {
      this.arm();
      if (rec.outcome === 'auto_end' || rec.outcome === 'auto_deploy') this.room.notify({ t: 'timer', player: this.waitingOn(), deadline: this.deadlineAt, autoEnded: name });
    }
    return rec;
  }

  /** The oldest open decision with a timeout answer gets it (Room.decideSystem). */
  private answerDecision(rec: TimeoutRecord): boolean {
    for (const d of this.room.openDecisions()) {
      const a = timeoutAnswer(d);
      if (a === null) continue;
      const out = this.room.decideSystem(d.id, a);
      rec.actions.push(`${String(a.type)}${out.ok ? '' : ` (refused: ${out.reason})`}`);
      if (!out.ok) this.room.ctx.logger.info(`TurnTimer ${this.room.id}: timeout answer ${String(a.type)} to ${d.kind} refused (${out.reason})`);
      return out.ok;
    }
    return false;
  }

  private submit(rec: TimeoutRecord, action: Dict): void {
    const out = this.room.submitSystem(action);
    rec.actions.push(`${String(action.type)}${out.ok ? '' : ` (refused: ${out.reason})`}`);
    if (!out.ok) this.room.ctx.logger.info(`TurnTimer ${this.room.id}: auto ${String(action.type)} refused (${out.reason}) — timer re-armed`);
  }
}
