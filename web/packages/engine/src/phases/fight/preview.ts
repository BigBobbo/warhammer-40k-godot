// preview/fight: the Fight phase queries the UI (FightController,
// ConsolidateDialog, the fighter picker) and the AI read, as pure functions of
// (ctx, state): FightPhase.gd get_consolidation_context_11e (6659),
// consolidation_objective_options_11e / _label / _position (6693-6733),
// check_consolidation_model_move_11e (6734), melee_targets_for_component /
// reachable_melee_target_for (3683-3720), _get_eligible_melee_targets,
// get_end_fight_status, get_unfought_eligible_units, get_fight_step_11e,
// get_current_fight_state, the pending step / selection dialog data, and
// get_available_actions. Nothing here writes state.

import type { EngineContext, State } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { getMoveType } from '../../rules/movetypes/registry.ts';
import type { ConsolidationMove } from '../../rules/movetypes/fight-moves.ts';
import { coercePos } from '../setup/placement.ts';
import { FightRt, STEP_ACTIVE, get, isEmpty, modelsOf } from './runtime.ts';
import type { Dict } from './runtime.ts';
import { foldedBoard, modelIndexForKey, splitMoveKey, eligibleMeleeTargets, meleeTargetsForComponent, reachableMeleeTargetFor } from './helpers.ts';
import { buildConsolidationStepData, combatants, fightActivationWillStage as willStage, consolidationObjectiveLabel, endFightStatus, unfoughtEligibleUnits } from './flow.ts';
import { fightAvailableActions } from './actions.ts';
import { SPEC } from './index.ts';

/** A read-only working copy (never flushed). */
function view(ctx: EngineContext, state: State): FightRt {
  const rt = new FightRt(ctx, state, null as unknown as Tx, SPEC);
  rt.dead = true;
  return rt;
}

/** consolidation_objective_position_11e: board px centre of the marker, {x: 0, y: 0} when unknown. */
export function consolidationObjectivePosition(state: State, objId: string): { x: number; y: number } {
  if (objId === '') return { x: 0, y: 0 };
  for (const obj of (state.board?.objectives ?? []) as Dict[]) {
    if (String(get(obj, 'id', '')) !== objId) continue;
    const p = get(obj, 'position', null);
    if (p === null || p === undefined) return { x: 0, y: 0 };
    const v = coercePos(p);
    return { x: v.x, y: v.y };
  }
  return { x: 0, y: 0 };
}

/** consolidation_objective_options_11e: every selectable marker, closest first. */
export function consolidationObjectiveOptions(state: State, ctx11: Dict): Dict[] {
  return ((get(ctx11, 'objective_distances_px', []) ?? []) as Dict[]).map((e) => {
    const id = String(get(e, 'id', ''));
    return { id, label: consolidationObjectiveLabel(id), position: consolidationObjectivePosition(state, id), distance_inches: Number(get(e, 'distance_px', 0)) / 40.0 };
  });
}

/** get_consolidation_context_11e(unit_id, chosen_objective, chosen_mode): the 12.08 BEFORE MOVING context on the folded board. */
export function consolidationContext(ctx: EngineContext, state: State, unitId: string, chosenObjective = '', chosenMode = ''): Dict {
  const empty = { mode: '', targets: [], objective: '', objective_options: [] };
  const rt = view(ctx, state);
  const tmpl = getMoveType('consolidation') as ConsolidationMove | null;
  if (tmpl === null || isEmpty(rt.unit(unitId))) return empty;
  const folded = foldedBoard(rt, unitId, state);
  const sel = tmpl.selectMode(rt.moveEnv, unitId, folded, { chosen_mode: chosenMode });
  const mode = String(sel.mode);
  if (mode === '') return empty;
  const c = tmpl.beforeMoving(rt.moveEnv, unitId, folded, null, { mode, chosen_objective: chosenObjective });
  c.mode = mode;
  if (String(sel.free_choice_source ?? '') !== '') {
    c.available_modes = sel.available ?? [mode];
    c.free_choice_source = String(sel.free_choice_source);
  }
  if (mode === 'objective') {
    c.objective_position = consolidationObjectivePosition(state, String(get(c, 'objective', '')));
    c.objective_options = consolidationObjectiveOptions(state, c);
  }
  rt.log(`[11e 12.08] Consolidation mode for ${unitId}: ${mode}`);
  return c;
}

/** check_consolidation_model_move_11e: the per-model 12.08 WHILE MOVING verdict the validator applies. */
export function checkConsolidationModelMove(ctx: EngineContext, state: State, unitId: string, key: unknown, newPos: { x: number; y: number }, ctx11: Dict): { allowed: boolean; reason: string } {
  const tmpl = getMoveType('consolidation') as ConsolidationMove | null;
  if (tmpl === null) return { allowed: true, reason: '' };
  if (String(get(ctx11, 'mode', '')) === '') return { allowed: false, reason: 'no consolidation mode applies — the unit cannot move (12.08)' };
  const rt = view(ctx, state);
  const route = splitMoveKey(unitId, key);
  const models = modelsOf(rt.unit(route.unit_id));
  const i = modelIndexForKey(models, route.model_key);
  if (i < 0) return { allowed: true, reason: '' };
  return tmpl.modelMoveAllowed(rt.moveEnv, unitId, models[i], { x: newPos.x, y: newPos.y }, state, ctx11);
}

/** _build_consolidation_step_data_11e(eligible) */
export function consolidationStepData(ctx: EngineContext, state: State, eligible: string[]): Dict {
  return buildConsolidationStepData(view(ctx, state), eligible);
}

/** _get_eligible_melee_targets(unit_id): what the activation (the whole Attached unit) may attack. */
export function fightEligibleMeleeTargets(ctx: EngineContext, state: State, unitId: string): Dict {
  return eligibleMeleeTargets(view(ctx, state), unitId);
}

/** melee_targets_for_component */
export function fightMeleeTargetsForComponent(ctx: EngineContext, state: State, componentId: string, candidateIds: string[] = []): string[] {
  return meleeTargetsForComponent(view(ctx, state), componentId, candidateIds);
}

/** reachable_melee_target_for */
export function fightReachableMeleeTargetFor(ctx: EngineContext, state: State, componentId: string, preferred: string, candidateIds: string[] = []): string {
  return reachableMeleeTargetFor(view(ctx, state), componentId, preferred, candidateIds);
}

/** get_end_fight_status */
export function fightEndStatus(ctx: EngineContext, state: State): Dict {
  return endFightStatus(view(ctx, state));
}

/** get_unfought_eligible_units */
export function fightUnfoughtEligibleUnits(ctx: EngineContext, state: State, onlyPlayer = -1): Dict[] {
  return unfoughtEligibleUnits(view(ctx, state), onlyPlayer);
}

/** get_fight_step_11e: "PILE_IN" | "CONSOLIDATE" | "FIGHT". */
export function fightStep(state: State): string {
  const L = state.phase_state?.fight ?? {};
  if (L.pile_in_step_11e === STEP_ACTIVE) return 'PILE_IN';
  if (L.consolidation_step_11e === STEP_ACTIVE) return 'CONSOLIDATE';
  return 'FIGHT';
}

/** get_current_fight_state */
export function currentFightState(ctx: EngineContext, state: State): Dict {
  const rt = view(ctx, state);
  const seq = rt.L.sequencer_11e;
  return {
    current_fighter_id: rt.L.active_fighter_id,
    fight_sequence: combatants(rt),
    current_fight_index: rt.L.units_that_fought.length,
    pending_attacks: rt.L.pending_attacks,
    confirmed_attacks: rt.L.confirmed_attacks,
    units_that_fought: rt.L.units_that_fought,
    resolution_state: rt.L.resolution_state,
    current_subphase: seq !== null && seq.step === 'fights_first' ? 'FIGHTS_FIRST' : 'REMAINING_COMBATS',
    current_selecting_player: rt.L.current_selecting_player,
  };
}

/** get_available_actions */
export function fightAvailableActionsOf(ctx: EngineContext, state: State): Dict[] {
  return fightAvailableActions(ctx, state, SPEC);
}

/** FightPhase.fight_activation_will_stage(): will the confirmed activation roll out through the staged dock? */
export function fightActivationWillStage(ctx: EngineContext, state: State): boolean {
  return willStage(view(ctx, state));
}

/**
 * Turn timer (NetworkManager._afk_player_for_current_phase, FIGHT branch,
 * NetworkManager.gd:3180-3195): whose move the Fight phase is waiting for;
 * 0 = none (the timer falls back to meta.active_player). Pending stratagem
 * windows are the timer's own business (checked before this hook).
 */
export function fightAfkPlayer(ctx: EngineContext, state: State): number {
  const rt = view(ctx, state);
  const L = rt.L;
  if (L.active_fighter_id !== '') {
    const fighter = (state.units ?? {})[L.active_fighter_id];
    if (fighter !== undefined && fighter !== null && Object.keys(fighter).length > 0) return Math.trunc(Number(fighter.owner ?? state.meta.active_player));
  }
  if (L.pile_in_step_11e === STEP_ACTIVE) return Math.trunc(Number(L.piling_in_player_11e));
  if (L.consolidation_step_11e === STEP_ACTIVE) return Math.trunc(Number(L.consolidating_player_11e));
  const st = endFightStatus(rt);
  if (!st.step_over && Math.trunc(Number(st.selecting_player)) > 0) return Math.trunc(Number(st.selecting_player));
  return 0;
}

/**
 * Turn timer (NetworkManager._auto_end_current_phase, FIGHT branch,
 * NetworkManager.gd:3121-3154): the action submitted for an AFK timeout, or
 * null = none (mid-activation, or fights still owed under 12.04 — the timer
 * re-arms).
 */
export function fightTimeoutAction(ctx: EngineContext, state: State): Dict | null {
  const rt = view(ctx, state);
  const L = rt.L;
  if (L.active_fighter_id !== '') return null;
  const action: Dict = { type: 'END_FIGHT', player: Math.trunc(Number(state.meta.active_player)), auto_timeout: true };
  if (L.pile_in_step_11e === STEP_ACTIVE) action.player = Math.trunc(Number(L.piling_in_player_11e));
  else if (L.consolidation_step_11e === STEP_ACTIVE) action.player = Math.trunc(Number(L.consolidating_player_11e));
  const st = endFightStatus(rt);
  if (!st.step_over) {
    if (!st.can_pass) return null;
    action.player = Math.trunc(Number(st.selecting_player));
    action.pass = true;
  }
  return action;
}

/** The movement / engagement environment the FightSequencer reducer runs with (tests, scenario harness). */
export function fightMoveEnv(ctx: EngineContext, state: State) {
  return view(ctx, state).moveEnv;
}
