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
import { godotDefect } from '../../engine/defects.ts';
import { Phase } from '../../state/schema.ts';
import { getMoveType } from '../../rules/movetypes/registry.ts';
import { peekSelection } from '../../rules/fight-sequencer.ts';
import type { ConsolidationMove } from '../../rules/movetypes/fight-moves.ts';
import { coercePos } from '../setup/placement.ts';
import { FightRt, STEP_ACTIVE, get, isEmpty, modelsOf } from './runtime.ts';
import type { Dict } from './runtime.ts';
import { foldedBoard, modelIndexForKey, splitMoveKey, eligibleMeleeTargets, meleeTargetsForComponent, reachableMeleeTargetFor } from './helpers.ts';
import { EPIC_PENDING, buildConsolidationStepData, buildPileInStepData, consolidationEligibleUnits, pileInEligibleUnits, combatants, fightActivationWillStage as willStage, consolidationObjectiveLabel, endFightStatus, legalStrikes, unfoughtEligibleUnits } from './flow.ts';
import { fightAvailableActions } from './actions.ts';
import { SPEC } from './index.ts';
import { effectiveMoveCap } from './validate.ts';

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
  rt.log(() => `[11e 12.08] Consolidation mode for ${unitId}: ${mode}`);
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
  const allowed = (c: Dict): { allowed: boolean; reason: string } => tmpl.modelMoveAllowed(rt.moveEnv, unitId, models[i], { x: newPos.x, y: newPos.y }, state, c);
  const all = allowed(ctx11);
  // GODOT DEFECT CONSOLIDATE-CHOICE fixed: "select one or more of those enemy units" (12.08): closer to any one of them will do
  if (all.allowed || get(ctx11, 'mode', '') !== 'engaging' || godotDefect(ctx, 'CONSOLIDATE-CHOICE')) return all; // GODOT DEFECT CONSOLIDATE-CHOICE fixed
  return ((get(ctx11, 'targets', []) ?? []) as unknown[]).map((t) => allowed({ ...ctx11, targets: [t] })).find((r) => r.allowed) ?? all;
}

/** _build_consolidation_step_data_11e(eligible) */
export function consolidationStepData(ctx: EngineContext, state: State, eligible: string[]): Dict {
  return buildConsolidationStepData(view(ctx, state), eligible);
}

/** _get_eligible_melee_targets(unit_id): what the activation (the whole Attached unit) may attack. */
export function fightEligibleMeleeTargets(ctx: EngineContext, state: State, unitId: string): Dict {
  return eligibleMeleeTargets(view(ctx, state), unitId);
}

/** The strikes a unit selected to fight can still make (flow.ts legalStrikes), as ASSIGN_ATTACKS fields; empty: it may be skipped (12.01). */
export function fightLegalStrikes(ctx: EngineContext, state: State, unitId: string): Dict[] {
  return legalStrikes(view(ctx, state), unitId);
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

/**
 * The 12.02 Pile In / 12.07 Consolidate step section (FightController._on_pile_in_step_required /
 * _on_consolidation_step_required): the data the phase emits with pile_in_step_required /
 * consolidation_step_required for the player whose half is running (_build_pile_in_step_data_11e /
 * _build_consolidation_step_data_11e over the units eligible now), or null outside both steps.
 */
export function fightStepPanelData(ctx: EngineContext, state: State): Dict | null {
  const step = fightStep(state);
  if (step === 'FIGHT') return null;
  const rt = view(ctx, state);
  if (step === 'PILE_IN') {
    const p = rt.L.piling_in_player_11e;
    return { step, player: p, ...buildPileInStepData(rt, pileInEligibleUnits(rt, p)) };
  }
  const p = rt.L.consolidating_player_11e;
  return { step, player: p, ...buildConsolidationStepData(rt, consolidationEligibleUnits(rt, p)) };
}

/**
 * FightController._refresh_fighter_list's data (the FIGHT SEQUENCE list): get_current_fight_state's
 * fight_sequence / current_fighter_id / units_that_fought, and the sequencer's peek_selection candidates
 * (the "[CAN PICK]" rows) while no fighter is active.
 */
export function fightSequenceListData(ctx: EngineContext, state: State): { sequence: string[]; active: string; fought: string[]; candidates: string[] } {
  const rt = view(ctx, state);
  const active = String(rt.L.active_fighter_id ?? '');
  const seq = rt.L.sequencer_11e;
  const candidates = seq !== null && active === '' ? peekSelection(rt.moveEnv, seq, rt.state).candidates.map(String) : [];
  return { sequence: combatants(rt).map(String), active, fought: (rt.L.units_that_fought as unknown[]).map(String), candidates };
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

/** The attack-step actions of an activation: only the active fighter's controller sends them (FightController). */
const ACTIVATION_STEPS = new Set(['SELECT_MELEE_WEAPON', 'ASSIGN_ATTACKS', 'CONFIRM_AND_RESOLVE_ATTACKS', 'ROLL_DICE', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'USE_FIGHT_REROLL', 'CANCEL_FIGHTER_SELECTION']);

/**
 * The seat / modality gate Godot's UI applies on top of FightPhase.validate_action, for a host
 * that takes actions from seats (a room, a UI): null when `action` may be sent now, else why not.
 *
 * Godot's rules layer accepts these (GODOT DEFECT Y6-6, copied: validate_action is unchanged):
 * NetworkManager exempts every fight action from its turn check (authority = claimed player is
 * the sending peer, nothing more), _validate_select_fighter checks only the sequencer's next
 * picker, and _validate_assign_attacks / _validate_roll_dice / the staged steps check no owner.
 * What stops them in Godot is the client: CounterOffensiveDialog and the Epic Challenge prompt
 * are modal, and only the active fighter's owner gets FightController's attack panel / dock.
 * - an open COUNTER-OFFENSIVE offer (awaiting_counter_offensive): only USE / DECLINE_COUNTER_OFFENSIVE,
 *   by counter_offensive_player;
 * - an open EPIC CHALLENGE offer: only USE / DECLINE_EPIC_CHALLENGE, by the offered player;
 * - an activation's attack steps: by the active fighter's owner;
 * - SELECT_FIGHTER: by the owner of the unit selected.
 * An action without a numeric `player` is not seat-checked (the host attributes it to its sender).
 */
export function fightSeatGate(ctx: EngineContext, state: State, action: Dict): string | null {
  if (Number(state.meta?.phase) !== Phase.FIGHT) return null;
  const rt = new FightRt(ctx, state, null as unknown as Tx, SPEC);
  rt.dead = true;
  const L = rt.L;
  const type = String(action.type ?? '');
  const p = Number(action.player);
  const seat = Number.isFinite(p) && p > 0 ? p : null;
  if (L.awaiting_counter_offensive) {
    const who = Number(L.counter_offensive_player);
    if (type !== 'USE_COUNTER_OFFENSIVE' && type !== 'DECLINE_COUNTER_OFFENSIVE') return `Waiting for Player ${who}'s COUNTER-OFFENSIVE decision`;
    return seat !== null && seat !== who ? `The COUNTER-OFFENSIVE decision is Player ${who}'s` : null;
  }
  const epic = (L as unknown as Dict)[EPIC_PENDING] as Dict | undefined;
  if (epic !== undefined) {
    const who = Number(epic.player ?? 0);
    if (type !== 'USE_EPIC_CHALLENGE' && type !== 'DECLINE_EPIC_CHALLENGE') return `Waiting for Player ${who}'s EPIC CHALLENGE decision`;
    return seat !== null && seat !== who ? `The EPIC CHALLENGE decision is Player ${who}'s` : null;
  }
  if (seat === null) return null;
  if (ACTIVATION_STEPS.has(type) && L.active_fighter_id !== '') {
    const owner = Number(get(rt.unit(L.active_fighter_id), 'owner', 0));
    if (owner > 0 && seat !== owner && !revealByDefender(rt, type, owner, seat)) return `${type}: the active fighter ${L.active_fighter_id} is Player ${owner}'s`;
  }
  if (type === 'SELECT_FIGHTER') {
    const owner = Number(get(rt.unit(String(action.unit_id ?? '')), 'owner', 0));
    if (owner > 0 && seat !== owner) return `SELECT_FIGHTER: ${String(action.unit_id)} is Player ${owner}'s`;
  }
  return null;
}

/**
 * AIPlayer._staged_melee_reveal_defender (the room's @w40k/net stagedRevealDefender): an AI fighter's staged hits /
 * wounds pause is continued by its HUMAN defender (FightResolutionDock "Show Wound Roll ▶"), not by the AI.
 */
function revealByDefender(rt: FightRt, type: string, owner: number, seat: number): boolean {
  if (type !== 'CONTINUE_TO_WOUNDS' && type !== 'CONTINUE_TO_SAVES') return false;
  const staged = rt.L.staged_fight_state as Dict;
  if (!['hits_pending', 'wounds_pending'].includes(String(get(staged, 'stage', '')))) return false;
  const cur = ((get(staged, 'assignments', []) ?? []) as Dict[])[Number(get(staged, 'current_index', 0))];
  const defender = Number(get(rt.unit(String(get(cur ?? {}, 'target', ''))), 'owner', 0));
  return defender === seat && rt.ctx.seats.isAi(owner) && !rt.ctx.seats.isAi(seat);
}

/**
 * FightPhase.ork11e_reactive_move_info(positions) (FightPhase.gd:64): the WIND-SWIFT EVASION move in
 * progress (phase_state.fight.sm11e_fight_move), for the move panel and scenarios; {} when none.
 * SMCodexAMovement.fight_move_info: max_inches, moved_inches (from `positions` when given, else the
 * models' current positions), valid + violations, translation.
 */
export function fightReactiveMoveInfo(ctx: EngineContext, state: State, positions: Dict = {}): Dict {
  return (ctx.codex.first('fight_move_info', { ctx, state }, null, positions) as Dict | undefined) ?? {};
}

/**
 * FightPhase._get_consolidation_distance (OA-26, FightPhase.gd:2853): 3", 6" for Drive-by Krumpin', a larger numeric
 * effect_consolidate_max flag (ALWAYS LOOKIN' FER A FIGHT, TACTICAL FOCUS), then (11e) CustodesDetachments.fight_move_cap.
 * Godot reads it from FightController (the consolidation dialog's cap); the phase's own checks go through the move template.
 */
export function fightConsolidationDistance(ctx: EngineContext, state: State, unitId: string): number {
  const rt = new FightRt(ctx, state, null as unknown as Tx, SPEC);
  rt.dead = true;
  const unit = rt.unit(unitId);
  if (isEmpty(unit)) return 3.0;
  let dist = 3.0;
  const abilities = (get(get(unit, 'meta', {}) as Dict, 'abilities', []) ?? []) as unknown[];
  for (const ab of abilities) {
    const name = ab !== null && typeof ab === 'object' ? String((ab as Dict).name ?? '') : typeof ab === 'string' ? ab : '';
    if (name === "Drive-by Krumpin'") {
      rt.log(() => `[OA-26] Drive-by Krumpin': Consolidation distance 6" for ${unitId}`);
      dist = 6.0;
      break;
    }
  }
  const flagMax = Number(get(get(unit, 'flags', {}) as Dict, 'effect_consolidate_max', 0.0)) || 0;
  if (flagMax > dist) {
    rt.log(() => `Consolidation distance ${flagMax.toFixed(0)}" for ${unitId} (effect_consolidate_max)`);
    dist = flagMax;
  }
  if (ctx.edition >= 11) dist = Number(ctx.codex.fold('fight_move_cap', rt.env, unitId, dist));
  return dist;
}

/** FightPhase._fight_effective_move_cap(unit, model, rotations, key, base_cap) as a query. */
export function fightEffectiveMoveCap(ctx: EngineContext, state: State, unit: Dict, model: Dict, rotations: Dict, key: string, baseCap = 3.0): number {
  const rt = new FightRt(ctx, state, null as unknown as Tx, SPEC);
  rt.dead = true;
  return effectiveMoveCap(rt, unit, model, rotations, key, baseCap);
}
