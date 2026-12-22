// PhaseManager.get_available_actions() for the driver (AI4): which phase
// function answers it. Order of lookup:
//   1. an explicit registration (registerAvailableActions),
//   2. the phase's AI plug-in `available` (src/driver/interfaces.ts),
//   3. the engine phase handler's own `availableActions(ctx, state)` if the
//      phase session (Y1-Y6) added one (duck-typed; recommended shape),
//   4. the phase sessions' exported functions (setup, Y2 COMMAND, Y5 CHARGE),
// else NotPortedError naming the phase owner.

import type { EngineContext, State } from '@w40k/engine/core';
import { commandAvailableActions } from '@w40k/engine/phases/command';
import { chargeAvailableActions } from '@w40k/engine/phases/charge';
import { deploymentAvailableActions, firstTurnAvailableActions, formationsAvailableActions, rollOffAvailableActions } from '@w40k/engine/phases/setup';
import { Phase, PHASE_NAMES } from '@w40k/engine/state';
import { NotPortedError } from '../context.ts';
import type { Dict } from '../gd.ts';
import type { AvailableActionsFn } from './interfaces.ts';
import { phasePlugin } from '../phases/registry.ts';
import { registerAll } from '../phases/register.ts';

const explicit = new Map<number, AvailableActionsFn>();

/** Register (or replace) the available-actions source of one phase; null removes the registration. */
export function registerAvailableActions(phase: number, fn: AvailableActionsFn | null): void {
  if (fn === null) explicit.delete(phase);
  else explicit.set(phase, fn);
}

const SETUP: ReadonlyMap<number, AvailableActionsFn> = new Map<number, AvailableActionsFn>([
  [Phase.FORMATIONS, (ctx, state) => formationsAvailableActions(ctx, state)],
  [Phase.DEPLOYMENT, (_ctx, state) => deploymentAvailableActions(state)],
  [Phase.ROLL_OFF, (_ctx, state) => rollOffAvailableActions(state)],
  [Phase.FIRST_TURN_ROLLOFF, (_ctx, state) => firstTurnAvailableActions(state).map((a) => ({ ...a, player: Number(state.meta?.active_player ?? 1) }))],
  [Phase.COMMAND, (ctx, state) => commandAvailableActions(ctx, state)],
  [Phase.CHARGE, (ctx, state) => chargeAvailableActions(ctx, state)],
]);

const OWNERS: ReadonlyMap<number, string> = new Map([
  [Phase.COMMAND, 'Y2 (CommandPhase.get_available_actions)'],
  [Phase.MOVEMENT, 'Y3 (MovementPhase.get_available_actions)'],
  [Phase.SHOOTING, 'Y4 (ShootingPhase.get_available_actions)'],
  [Phase.CHARGE, 'Y5 (ChargePhase.get_available_actions)'],
  [Phase.FIGHT, 'Y6 (FightPhase.get_available_actions)'],
  [Phase.SCORING, 'Y1 (ScoringPhase.get_available_actions)'],
  [Phase.REDEPLOYMENT, 'setup (RedeploymentPhase.get_available_actions)'],
  [Phase.SCOUT, 'setup (ScoutPhase.get_available_actions)'],
]);

/** The available-actions function for `phase`, or null when nothing provides one. */
export function availableActionsFor(engine: EngineContext, phase: number): AvailableActionsFn | null {
  const e = explicit.get(phase);
  if (e !== undefined) return e;
  registerAll();
  const p = phasePlugin(phase);
  if (p?.available !== undefined) return p.available;
  const h = engine.registry.get(phase) as unknown as { availableActions?: (ctx: EngineContext, state: State) => Dict[] } | undefined;
  if (h !== undefined && typeof h.availableActions === 'function') return (ctx, state) => h.availableActions!(ctx, state);
  return SETUP.get(phase) ?? null;
}

/** PhaseManager.get_available_actions() */
export function availableActions(engine: EngineContext, state: State): Dict[] {
  const phase = Number(state.meta?.phase ?? -1);
  const fn = availableActionsFor(engine, phase);
  if (fn === null) {
    throw new NotPortedError('phases (phase_state)', `get_available_actions for ${PHASE_NAMES[phase] ?? phase}: ${OWNERS.get(phase) ?? '?'} (give the PhaseHandler an availableActions(ctx, state))`);
  }
  return fn(engine, state);
}
