// The 40k scenario of the what-if (the option builder in the page, the exit harness's play-outs in
// Node workers, and browser workers). Two policies:
//   'legal'  random legal actions from the engine phases' own available-actions
//            queries, both seats human (windows and interactions are actions too) (a handler's availableActions, else the phase sessions'
//            exported functions), and a pending stratagem window's answers
//            (decided by its owner) while one is open, and in shooting only
//            continue/complete at a paused weapon sequence (GODOT DEFECT Y4-13,
//            see shootingPauseFilter), and use/decline at a Command Re-roll
//            pause the phase does not list (rerollAnswers), a decline at the
//            opponent's 11e Rapid Ingress pause (rapidIngressAnswers; the actor is
//            sim's decidingPlayer); a phase without a source
//            ends the play-out with "no available-actions source for <PHASE>";
//   'ai'     the AI4 AiDriver in driver mode (@w40k/sim/ai-game), once AI4 is
//            merged; until then the factory throws "AI driver not merged".
import type { Action, EngineContext, State } from '@w40k/engine/core';
import { commandAvailableActions } from '@w40k/engine/phases/command';
import { chargeAvailableActions } from '@w40k/engine/phases/charge';
import { deploymentAvailableActions, firstTurnAvailableActions, formationsAvailableActions, rollOffAvailableActions } from '@w40k/engine/phases/setup';
import { queries } from '@w40k/engine/core';
import { getPendingStratagemWindow, hasPendingStratagemWindow, validateWindowAction } from '@w40k/engine/engine/windows';
import { Phase, phaseName } from '@w40k/engine/state';
import { decidingPlayer, randomPolicy } from '@w40k/sim';
import type { Scenario } from '@w40k/sim';
import { createGameScenario, loadEngineData } from '@w40k/sim/game';
import type { EngineDataUrls } from '@w40k/sim/game';
import type { EngineData } from '@w40k/engine/engine';

type Fn = (ctx: EngineContext, state: State) => unknown[];
const EXPORTED: ReadonlyMap<number, Fn> = new Map<number, Fn>([
  [Phase.FORMATIONS, (c, s) => formationsAvailableActions(c, s)],
  [Phase.DEPLOYMENT, (_c, s) => deploymentAvailableActions(s)],
  [Phase.ROLL_OFF, (_c, s) => rollOffAvailableActions(s)],
  [Phase.FIRST_TURN_ROLLOFF, (_c, s) => firstTurnAvailableActions(s)],
  [Phase.COMMAND, (c, s) => commandAvailableActions(c, s)],
  [Phase.CHARGE, (c, s) => chargeAvailableActions(c, s)],
]);

type Dict = Record<string, unknown>;
const list = (v: unknown): Dict[] => (Array.isArray(v) ? (v as Dict[]) : []);

/**
 * A pending stratagem window's answers (the phase holds every other action until it is answered):
 * decline, or use each offered stratagem on each offered target, taking the first option where the
 * offer needs a variant or a secondary choice. Kept only when the window framework accepts them.
 */
export function windowActions(state: State): Action[] | null {
  if (!hasPendingStratagemWindow(state)) return null;
  const pend = getPendingStratagemWindow(state) as Dict;
  const player = Number(pend.player ?? 0);
  const window_id = String(pend.window_id ?? '');
  const out: Action[] = [{ type: 'DECLINE_WINDOW_STRATAGEM', player, window_id }];
  for (const offer of list(pend.offers)) {
    for (const t of list(offer.targets)) {
      const context: Dict = {};
      const variant = list(t.variants)[0];
      if (t.require_variant && variant) context.variant_id = variant.id;
      const secondary = list((t.secondary as Dict | undefined)?.options)[0];
      if (secondary) context.secondary_id = secondary.id;
      out.push({ type: 'USE_WINDOW_STRATAGEM', player, window_id, stratagem_id: offer.stratagem_id, target_unit_id: t.unit_id, context });
    }
  }
  return out.filter((a) => validateWindowAction(state as Dict, a).valid);
}

/** Who acts next: the sim's decidingPlayer (a pending window's owner, a phase paused on another player's decision, else the active player). */
export function actor(_ctx: EngineContext, state: State): number {
  return decidingPlayer(state);
}

/**
 * A pending Command Re-roll pause that the phase does not list (Godot parity: MovementPhase's
 * BEGIN_ADVANCE re-roll is only a decision_required event, kind command_reroll, as Godot's
 * command_reroll_opportunity signal): use or decline it, as the active player. Read from the
 * phase's section (_awaiting_reroll_decision / _reroll_pending_unit_id); null when none waits.
 */
export function rerollAnswers(state: State): Action[] | null {
  for (const sec of Object.values((state.phase_state ?? {}) as Dict)) {
    if (sec === null || typeof sec !== 'object' || (sec as Dict)._awaiting_reroll_decision !== true) continue;
    const actor_unit_id = String((sec as Dict)._reroll_pending_unit_id ?? '');
    const player = queries.activePlayer(state);
    return [
      { type: 'USE_COMMAND_REROLL', actor_unit_id, player },
      { type: 'DECLINE_COMMAND_REROLL', actor_unit_id, player },
    ];
  }
  return null;
}

/**
 * Movement paused on the opponent's 11e Rapid Ingress (_awaiting_rapid_ingress after END_MOVEMENT;
 * not in the phase's list, as in Godot): its player declines. null when no such pause.
 */
export function rapidIngressAnswers(state: State): Action[] | null {
  const mv = (state.phase_state as Dict | undefined)?.movement as Dict | undefined;
  if (mv?._awaiting_rapid_ingress !== true) return null;
  return [{ type: 'DECLINE_RAPID_INGRESS', player: Number(mv._rapid_ingress_player) }];
}

const SEQUENCE_PAUSE = ['CONTINUE_SEQUENCE', 'COMPLETE_SHOOTING_FOR_UNIT'];

/**
 * Shooting with a weapon sequence paused (ShootingPhase next_weapon_confirmation_required): only
 * continue or complete, as Godot's AIPlayer answers that pause. Copied GODOT DEFECT Y4-13: at a
 * final-weapon sequential_pause the phase still lists AND accepts RESOLVE_SHOOTING, which
 * re-resolves the whole attack (double kills), so the random policy must not be offered it there.
 */
export function shootingPauseFilter(actions: Action[]): Action[] {
  const paused = actions.filter((a) => SEQUENCE_PAUSE.includes(String(a.type)));
  return paused.length > 0 ? paused : actions;
}

/** The engine's legal actions for the phase (throws when no phase session provides them yet). */
export function legalActions(ctx: EngineContext, state: State): Action[] {
  const answers = windowActions(state);
  if (answers !== null) return answers;
  const listed = (): Action[] => phaseActions(ctx, state);
  const ingress = rapidIngressAnswers(state);
  if (ingress !== null) {
    const own = listed().filter((a) => String(a.type).endsWith('_RAPID_INGRESS') || String(a.type).startsWith('PLACE_RAPID_INGRESS'));
    return own.length > 0 ? own : ingress;
  }
  const reroll = rerollAnswers(state);
  if (reroll !== null) {
    // Where the phase lists the answers itself (Charge, Command), take its list.
    const own = listed().filter((a) => String(a.type).endsWith('_COMMAND_REROLL'));
    return own.length > 0 ? own : reroll;
  }
  if (Number(state.meta.phase) === Phase.SHOOTING) return shootingPauseFilter(phaseActions(ctx, state));
  return phaseActions(ctx, state);
}

function phaseActions(ctx: EngineContext, state: State): Action[] {
  const phase = Number(state.meta.phase);
  const h = ctx.registry.get(phase) as unknown as { availableActions?: Fn } | undefined;
  if (h === undefined) throw new Error(`no phase handler for ${phaseName(phase) ?? phase}`);
  const fn: Fn | undefined = typeof h.availableActions === 'function' ? (c, s) => h.availableActions!(c, s) : EXPORTED.get(phase);
  if (fn === undefined) throw new Error(`no available-actions source for ${phaseName(phase) ?? phase}`);
  return fn(ctx, state) as Action[];
}

export interface ExitScenarioOptions {
  policy?: 'legal' | 'ai';
  /** Browser: where the engine's generated data files are served: a URL prefix, or one URL per file (loadEngineData). Node: read from disk. */
  dataUrl?: EngineDataUrls;
}

/** A fetch for the engine data URLs (default: the global fetch; an app's bundled data: engine-data-bundled.ts bundledFetch). */
export type DataFetch = Parameters<typeof loadEngineData>[1];

async function engineData(o: ExitScenarioOptions, fetchFn?: DataFetch): Promise<EngineData> {
  if (o.dataUrl) return loadEngineData(o.dataUrl, fetchFn);
  const spec = '@w40k/sim/game-node'; // Node only: never bundled into a browser worker
  return ((await import(/* @vite-ignore */ spec)) as { nodeGameData(): EngineData }).nodeGameData();
}

export async function createScenario(options?: unknown, fetchFn?: DataFetch): Promise<Scenario> {
  const o = (options ?? {}) as ExitScenarioOptions;
  if (o.policy === 'ai') {
    const spec = '@w40k/sim/ai-game'; // Node only (reads the AI data from disk); rejects until AI4 is merged
    const mod = (await import(/* @vite-ignore */ spec)) as { createAiGameScenario(): Promise<Scenario> };
    return mod.createAiGameScenario();
  }
  return createGameScenario({
    data: await engineData(o, fetchFn),
    id: 'exit-legal',
    // Both seats human: stratagem windows and secondary-card interactions are answered by actions
    // (the phases list them), which the random policy picks like any other.
    contextParts: () => ({ seats: { isAi: () => false, networked: false } }),
    legalActions: (ctx, state) => legalActions(ctx, state),
    actor,
    createPolicies: () => ({ 1: randomPolicy(), 2: randomPolicy() }),
  });
}
