// The Shooting phase handler (checklist 2.13): ShootingPhase.gd as a
// PhaseHandler wrapped with the stratagem-window framework, plus Godot's
// execute_action override (ShootingPhase.gd:280): after the action's changes
// are applied, the kill scan runs on them (and on the window diffs the event
// flush appended), then the event windows it raised open.

import type { Change } from '../../core/diff.ts';
import type { Action, EngineContext, PhaseHandler, ProcessResult, State } from '../../core/registry.ts';
import { Tx } from '../../core/tx.ts';
import { Phase } from '../../state/schema.ts';
import { WINDOW_ACTION_TYPES, windowCtx, windowEventsFlush, withStratagemWindows } from '../../engine/windows/index.ts';
import { baseValidate } from '../base.ts';
import { ORK11E_REACTIVE_MOVE_ACTIONS, SHOOTING_ACTIONS, SHOOTING_WINDOW_SPEC, shootingFor, shootingPendingDecider } from './phase.ts';
import { availableActions as queryAvailableActions } from './queries.ts';
type Dict = { [key: string]: any };

export { ShootingPhase, shootingFor, SHOOTING_ACTIONS, SAVE_LOCKED_ACTIONS, SHOOTING_WINDOW_SPEC, createResult, applySetDiffsToBoard } from './phase.ts';
export { secondaryMissions, SECONDARY_MISSIONS, ownTerritoryRect, shootingStratagemRules, loadoutOf } from './ports.ts';
export type { SecondaryMissionManagerPort } from './ports.ts';
export * as interactive from './interactive.ts';
export * as actions11e from './actions-11e.ts';
export * as firingDeck from './firing-deck.ts';
export * as shootingQueries from './queries.ts';
export { availableActions, phaseShootingSummary, currentShootingState, hasUnitActedThisPhase, validateLoadedState } from './queries.ts';

/**
 * `phase._compute_engagement_flags()` for a scenario harness (Godot scenarios call it on the live
 * ShootingPhase after repositioning units, ShootingPhase.gd:470): writes every deployed unit's
 * flags.in_engagement on `state`, as Godot writes GameState directly, through the ported
 * ShootingPhase.computeEngagementFlags (the one the phase entry runs). Returns the changes applied;
 * the "Unit U_X is in engagement range" lines go to ctx.logger, as the phase's own log does.
 */
export function computeShootingEngagementFlags(ctx: EngineContext, state: State): Change[] {
  const tx = new Tx(state);
  shootingFor(ctx, state, tx).computeEngagementFlags();
  return tx.batches.flatMap((b) => b.changes);
}

/**
 * The defender's reactive stratagem offer while the phase waits on it (awaiting_reactive_stratagem): what the
 * reactive_stratagem_opportunity result carries (ShootingPhase._check_reactive_stratagems — read-only), for a host
 * that has no result payload (a networked / hot-seat seat, a reload). null when the phase is not waiting on one.
 */
export function pendingReactiveStratagemOffer(ctx: EngineContext, state: State): { defending_player: number; available_stratagems: unknown[]; target_unit_ids: string[] } | null {
  if (Number(state.meta?.phase) !== Phase.SHOOTING) return null;
  const sp = shootingFor(ctx, state, null);
  if (sp.L.awaiting_reactive_stratagem !== true) return null;
  const r = sp.checkReactiveStratagems();
  return r.has_opportunities === true ? (r as { defending_player: number; available_stratagems: unknown[]; target_unit_ids: string[] }) : null;
}

/** ShootingPhase.gd's own process_action / enter / exit, inside the window framework. */
const core: PhaseHandler = {
  phase: Phase.SHOOTING,
  // ShootingPhase.gd routes the reactive move's own actions (_ork11e_process_reactive_move_action) through process_action
  actionTypes: new Set([...SHOOTING_ACTIONS, ...ORK11E_REACTIVE_MOVE_ACTIONS]),
  enter(ctx, state, tx) {
    shootingFor(ctx, state, tx).enter();
  },
  exit(ctx, state, tx) {
    shootingFor(ctx, state, tx).exit();
  },
  validate(ctx, state, action) {
    return baseValidate(action) ?? shootingFor(ctx, state, null).validate(action);
  },
  process(ctx, state, action, tx) {
    const sp = shootingFor(ctx, state, tx);
    const r = sp.process(action);
    sp.flush();
    return r;
  },
  shouldComplete(ctx, state) {
    return shootingFor(ctx, state, null).shouldComplete();
  },
};

const windowed = withStratagemWindows(core, SHOOTING_WINDOW_SPEC);

/** The result changes of the action being dispatched (BasePhase applied them), for the kill scan. */
const resultChanges = new WeakMap<Tx, Change[]>();

/** BasePhase.execute_action's process / apply part (withStratagemWindows) + ShootingPhase._process_window_action. */
function executeAction(ctx: EngineContext, state: State, action: Action, tx: Tx): ProcessResult {
  const type = String(action.type ?? '');
  const isWindowAction = WINDOW_ACTION_TYPES.includes(type);
  const sp0 = shootingFor(ctx, state, tx);
  const shotBefore = isWindowAction ? sp0.L.units_that_shot.length : 0;
  const mark = tx.batches.length;
  const result = windowed.process(ctx, state, action, tx);
  if (!result.success) return result;
  // The result's changes as BasePhase applied them (the wrapper applies them itself and hands the pipeline []).
  const scan: Change[] = [];
  for (let i = mark; i < tx.batches.length; i++) if (tx.batches[i].source === 'result') scan.push(...tx.batches[i].changes);
  scan.push(...((result.window_sync_diffs ?? []) as Change[]));
  if (isWindowAction && Number(state.meta?.phase) === Phase.SHOOTING) {
    // ShootingPhase._process_window_action (ShootingPhase.gd:5483): a window answer can complete a held atomic SHOOT.
    const sp = shootingFor(ctx, state, tx);
    const post: ProcessResult = { success: true, changes: [] };
    sp.ork11eQueuePostShot(type, shotBefore, post);
    const after = sp.ork11eRunPostShotWindows(post);
    const extra = (after.changes ?? []) as Change[];
    if (extra.length > 0) {
      tx.apply('result', extra);
      scan.push(...extra);
    }
    sp.flush();
  }
  resultChanges.set(tx, scan);
  return result;
}

/**
 * ShootingPhase.execute_action (ShootingPhase.gd:280), after super.execute_action
 * returned (action_taken and the completion check have run): the kill scan on
 * the result's changes, then the event windows it raised.
 */
function afterAction(ctx: EngineContext, state: State, _action: Action, tx: Tx): void {
  const scan = resultChanges.get(tx) ?? [];
  resultChanges.delete(tx);
  killScanAndFlush(ctx, state, scan, tx);
}

/**
 * PhaseHandler.afterRecordedAction (replay only): a segment entered at a
 * recorded Shooting action's hash point runs that action's kill scan
 * (ShootingPhase.execute_action, after action_taken) over its recorded changes.
 */
function afterRecordedAction(ctx: EngineContext, state: State, step: { action: Action; changes: readonly Change[] }, tx: Tx): void {
  killScanAndFlush(ctx, state, step.changes, tx);
}

function killScanAndFlush(ctx: EngineContext, state: State, scan: readonly unknown[], tx: Tx): void {
  const sp = shootingFor(ctx, state, tx);
  sp.checkKillDiffs(scan);
  // Units destroyed / battle-shocked by Deadly Demise or emergency disembarks open their windows too.
  // (The action may have completed the phase: Godot's old instance then flushes into a dead phase; the engine skips it.)
  if (Number(state.meta?.phase) === Phase.SHOOTING) {
    windowEventsFlush(windowCtx(ctx, state, tx, SHOOTING_WINDOW_SPEC), { success: true, changes: [] });
    sp.flush();
  }
}

/**
 * PhaseHandler.unrecordedCompletion (replay only): the phase-completing action
 * Godot could not record: the AI's END_SHOOTING, unless the last recorded action
 * completed the phase itself (_should_complete_phase, read from has_shot flags).
 */
function shootingUnrecordedCompletion(ctx: EngineContext, state: State, _step: { phase: number; changes: readonly Change[] }): Action | null {
  // Every unit that can shoot has shot / been skipped: the last action completed the phase itself (no END_SHOOTING).
  if (shootingFor(ctx, state, null).shouldCompleteFromFlags()) return null;
  return { type: 'END_SHOOTING', player: Number(state.meta?.active_player) };
}

/**
 * ShootingPhase.get_available_actions on the registered handler: the AI driver
 * (packages/ai driver/available.ts) duck-types `availableActions(ctx, state)`.
 */
export function shootingAvailableActions(ctx: EngineContext, state: State): Dict[] {
  // On the caller's (live) state, as Godot's AI calls ShootingPhase.get_available_actions on
  // GameState: its queries stamp lazily resolved loadouts (_loadout_version / _loadout_checked /
  // per-model loadouts) into the live units, and Godot's recorded hashes include those writes.
  return queryAvailableActions(shootingFor(ctx, state, null));
}

/**
 * ShootingPhase.get_pending_stratagem_window_decider (:5492): BasePhase's (the pending window's owner), else the
 * player of a human reactive move in progress (_ork11e_followup) — the seat the game waits on. Optional
 * PhaseHandler hook (duck-typed, as allowsCrossTurnAction): the room / AI read it instead of the base decider.
 */
export function shootingPendingWindowDecider(_ctx: EngineContext, state: State): number {
  return shootingPendingDecider(state);
}

/**
 * BasePhase.allows_cross_turn_action (:498) with the Shooting phase's decider (Godot's virtual call reaches the
 * override): the reactive move's player may send its moves out of turn.
 */
export function shootingAllowsCrossTurnAction(ctx: EngineContext, state: State, action: Action): boolean {
  const claimed = Math.trunc(Number((action as { player?: unknown }).player ?? -1));
  return claimed > 0 && shootingPendingWindowDecider(ctx, state) === claimed;
}

export const shootingPhase: PhaseHandler & {
  availableActions: typeof shootingAvailableActions;
  pendingStratagemWindowDecider: typeof shootingPendingWindowDecider;
  allowsCrossTurnAction: typeof shootingAllowsCrossTurnAction;
} = {
  ...windowed,
  availableActions: shootingAvailableActions,
  pendingStratagemWindowDecider: shootingPendingWindowDecider,
  allowsCrossTurnAction: shootingAllowsCrossTurnAction,
  process: executeAction,
  afterAction,
  afterRecordedAction,
  unrecordedCompletion: shootingUnrecordedCompletion,
};
