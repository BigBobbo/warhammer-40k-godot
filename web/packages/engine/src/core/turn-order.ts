// Turn order (TurnManager.gd) as functions over state that apply diffs.
//
// Godot's TurnManager reacts to PhaseManager signals and writes
// meta.active_player directly (GameState.set_active_player). Here the phase
// machine calls these functions at the same three points, and every seat
// change is a "set meta.active_player" diff in the 'turn_order' batch.
//
// Hidden state made serialisable (port-inventory §5.1): TurnManager's
// `_titanic_skip_turns` member lives in state.phase_state.deployment.titanic_skips
// ({"1": n, "2": n}); Godot does not save it, so a mid-deployment load there
// forgets pending skips (the TS engine keeps them).

import { Phase, UnitStatus } from '../state/schema.ts';
import { activePlayer, hasUndeployedUnits } from './queries.ts';
import type { Action, EngineContext, State } from './registry.ts';
import type { Tx } from './tx.ts';

const SKIPS_PATH = 'phase_state.deployment.titanic_skips';

/** Deployment actions that resolve a unit and pass the turn (TurnManager._on_phase_action_taken). */
export const DEPLOYMENT_ALTERNATION_ACTIONS: ReadonlySet<string> = new Set([
  'DEPLOY_UNIT',
  'COMPOSITE_DEPLOY',
  'PLACE_IN_RESERVES',
  'EMBARK_UNITS_DEPLOYMENT',
  'ATTACH_CHARACTER_DEPLOYMENT',
]);

/** TurnManager._set_active_player (always writes, even an unchanged value). */
export function setActivePlayer(tx: Tx, player: number, reason: string): void {
  tx.apply('turn_order', [{ op: 'set', path: 'meta.active_player', value: player }]);
  tx.emit({ type: 'active_player_changed', player, reason });
}

function titanicSkips(state: State): { [player: string]: number } {
  return (state.phase_state?.deployment?.titanic_skips ?? {}) as { [player: string]: number };
}

function clearTitanicSkips(state: State, tx: Tx): void {
  if (Object.keys(titanicSkips(state)).length > 0) tx.apply('turn_order', [{ op: 'set', path: SKIPS_PATH, value: {} }]);
}

function setSkips(tx: Tx, player: number, n: number): void {
  tx.apply('turn_order', [{ op: 'set', path: `${SKIPS_PATH}.${player}`, value: n }]);
}

/** TurnManager._on_phase_action_taken: deployment alternation after a unit is resolved. */
export function onActionTaken(_ctx: EngineContext, state: State, tx: Tx, action: Action): void {
  if (Number(state.meta.phase) !== Phase.DEPLOYMENT) return;
  if (!DEPLOYMENT_ALTERNATION_ACTIONS.has(String(action.type ?? ''))) return;
  checkDeploymentAlternation(state, tx, String(action.unit_id ?? ''));
}

/** TurnManager.check_deployment_alternation. */
export function checkDeploymentAlternation(state: State, tx: Tx, lastDeployedUnitId: string): void {
  const p1 = hasUndeployedUnits(state, 1);
  const p2 = hasUndeployedUnits(state, 2);
  if (!p1 && !p2) return; // all deployed: the phase completes

  const current = activePlayer(state);
  if (lastDeployedUnitId !== '') {
    const unit = state.units?.[lastDeployedUnitId] ?? {};
    const status = unit.status ?? -1;
    if (status != UnitStatus.IN_RESERVES) {
      const keywords: unknown[] = unit.meta?.keywords ?? [];
      if (Array.isArray(keywords) && keywords.includes('TITANIC')) {
        const deploying = Number(unit.owner ?? current);
        setSkips(tx, deploying, Number(titanicSkips(state)[String(deploying)] ?? 0) + 1);
      }
    }
  }

  if (p1 && p2) {
    setActivePlayer(tx, current === 1 ? 2 : 1, 'deployment_alternation');
    applyTitanicSkips(state, tx);
  } else if (p1 && current !== 1) {
    setActivePlayer(tx, 1, 'deployment_only_p1_left');
    clearTitanicSkips(state, tx);
  } else if (p2 && current !== 2) {
    setActivePlayer(tx, 2, 'deployment_only_p2_left');
    clearTitanicSkips(state, tx);
  }
}

/** TurnManager._apply_titanic_skips. */
function applyTitanicSkips(state: State, tx: Tx): void {
  const active = activePlayer(state);
  const skips = Number(titanicSkips(state)[String(active)] ?? 0);
  if (skips <= 0) return;
  if (hasUndeployedUnits(state, active)) {
    setSkips(tx, active, skips - 1);
    const opponent = active === 1 ? 2 : 1;
    if (hasUndeployedUnits(state, opponent)) setActivePlayer(tx, opponent, 'titanic_skip');
    else setSkips(tx, active, 0);
  } else {
    setSkips(tx, active, 0);
  }
}

/** TurnManager._on_phase_completed (PhaseManager emits it before advancing). */
export function onPhaseCompleted(_ctx: EngineContext, state: State, tx: Tx, completed: number): void {
  if (completed === Phase.DEPLOYMENT) clearTitanicSkips(state, tx);
  else if (completed === Phase.SCOUT || completed === Phase.SCOUT_MOVES) applyFirstTurnPlayer(state, tx);
  // ROLL_OFF and SCORING only log in Godot. The MORALE branch (aircraft return +
  // advance_turn) is unreachable: transition_to_phase remaps MORALE to COMMAND,
  // so a MORALE phase never completes (port-inventory core-state R7).
}

/** TurnManager._on_phase_changed (PhaseManager emits it after entering the phase). */
export function onPhaseChanged(ctx: EngineContext, state: State, tx: Tx, phase: number): void {
  if (phase === Phase.FORMATIONS) setActivePlayer(tx, 1, 'formations_start');
  else if (phase === Phase.DEPLOYMENT) {
    clearTitanicSkips(state, tx);
    handleDeploymentStart(state, tx);
  } else if (phase === Phase.ROLL_OFF || phase === Phase.FIRST_TURN_ROLLOFF) handleRollOffStart(ctx, tx);
}

/** TurnManager._apply_first_turn_player. */
export function applyFirstTurnPlayer(state: State, tx: Tx): void {
  let ftp = Math.trunc(Number(state.meta.first_turn_player ?? 1));
  if (ftp !== 1 && ftp !== 2) ftp = 1;
  setActivePlayer(tx, ftp, 'first_turn_player');
}

/** TurnManager._handle_deployment_phase_start: the defender deploys first. */
function handleDeploymentStart(state: State, tx: Tx): void {
  let defender = Math.trunc(Number(state.meta.defender ?? 1));
  if (defender !== 1 && defender !== 2) defender = 1;
  const attacker = 3 - defender;
  if (hasUndeployedUnits(state, defender)) setActivePlayer(tx, defender, 'deployment_defender_first');
  else if (hasUndeployedUnits(state, attacker)) setActivePlayer(tx, attacker, 'deployment_attacker');
}

/** TurnManager._handle_roll_off_phase_start: seat the first human player (offline only). */
function handleRollOffStart(ctx: EngineContext, tx: Tx): void {
  if (ctx.seats.networked) return;
  for (const p of [1, 2]) {
    if (!ctx.seats.isAi(p)) {
      setActivePlayer(tx, p, 'roll_off_human_seat');
      return;
    }
  }
}

