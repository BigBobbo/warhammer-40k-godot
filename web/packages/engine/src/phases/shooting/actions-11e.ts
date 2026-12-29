// ShootingPhase.gd's "actions instead of shooting" (11th edition), lines
// 2240-2925 and 4936: the 10e-era mission actions the phase still dispatches
// (BURN_OBJECTIVE / PERFORM_RITUAL_ACTION / PERFORM_TERRAFORM_ACTION), the 11e
// generic actions (16.00-16.01, START_ACTION) and the secondary-mission action
// options the AI / UI list. Statement for statement, Godot line in each doc
// comment; every function takes the dispatch's ShootingPhase first.
//
// Managers reached here (2.10 missions, session Y1):
//   * ActionsManager (scripts/rules/ActionsManager.gd): get_startable_actions /
//     can_start_action / start_action / get_action — missions/primary/actions.ts
//     MISSIONS_ACTIONS_MANAGER by default; `ctx.services.ActionsManager`
//     entries override.
//   * MissionManager.on_mission_action_started_11e (MissionManager.gd:2055):
//     missions/primary missionActionStartedHook by default;
//     `ctx.services.MissionManager` overrides.
// Not ported (and not this item's):
//   * MissionManager.get_burnable_objectives_for_unit / register_burn_action /
//     get_ritual_objectives_for_unit / register_ritual_action /
//     get_terraformable_objectives_for_unit / register_terraform_action:
//     GODOT DEFECT (actions-11e #1) — none of these exists anywhere in the
//     Godot tree (the 10e mission-action half of MissionManager was removed;
//     only is_scorched_earth_mission / is_ritual_mission / is_terraform_mission
//     remain, MissionManager.gd:3403-3413). In Godot the call is a runtime
//     "Nonexistent function" script error. Reached only when the current
//     mission is Scorched Earth / The Ritual / Terraform (10e menu missions);
//     the port throws UnportedRuleError there (injectable through
//     `ctx.services.MissionManager` like the rest).

import type { Change } from '../../core/diff.ts';
import type { Action, EngineContext, ProcessResult, State, Validation } from '../../core/registry.ts';
import { battleRound } from '../../core/queries.ts';
import { str as gdStr, gdFormat } from '../../compat/format.ts';
import { gdCapitalize } from '../../rules/modifier-ledger.ts';
import { getActionMissionsForPlayer } from '../../missions/secondary/queries.ts';
import { MISSIONS_ACTIONS_MANAGER, missionActionStartedHook } from '../../missions/primary/actions.ts';
import { burnableObjectivesForUnit, registerBurnChanges } from '../../missions/primary/burn.ts';
import { unported } from '../unported.ts';
import { godotDefect } from '../../engine/defects.ts';
import { createResult } from './phase.ts';
import type { ShootingPhase } from './phase.ts';
import { secondaryMissions } from './ports.ts';
import { cloneStructured } from '../../core/structured-clone.ts';

type Dict = { [key: string]: any };

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOf = (v: unknown): Dict => (isDict(v) ? v : {});
const arrOf = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const truthy = (v: unknown): boolean => v !== null && v !== undefined && v !== false && v !== 0 && v !== '';
const isEmpty = (d: Dict): boolean => Object.keys(d).length === 0;

/** Measurement.inches_to_px (PX_PER_INCH = 40). */
const inchesToPx = (inches: number): number => inches * 40.0;

const ACTIONS_OWNER = '2.10 missions (ActionsManager, session Y1)';
const MM_10E_DEFECT = '2.10 missions (10e mission actions; GODOT DEFECT actions-11e #1: no Godot implementation exists)';

// ── injected managers ────────────────────────────────────────────────────

/** ActionsManager.gd's static API (16.00-16.01). `board` is GameState.create_snapshot() (read only). */
export interface ActionsManagerPort {
  /** get_startable_actions(unit_id, board, player, turn) -> [{id, name, description}]. */
  get_startable_actions(ctx: EngineContext, unitId: string, board: State, player: number, turn: number): Dict[];
  /** can_start_action(unit_id, board) -> {eligible, reasons}. */
  can_start_action(ctx: EngineContext, unitId: string, board: State): { eligible: boolean; reasons: string[] };
  /** start_action(unit_id, action_id, board, player, turn) -> {success, errors, changes}. */
  start_action(ctx: EngineContext, unitId: string, actionId: string, board: State, player: number, turn: number): { success: boolean; errors: string[]; changes: Change[] };
  /** get_action(id) -> the definition ({} when unknown). `board`: the definitions are derived from the state (missions/primary/actions.ts). */
  get_action(ctx: EngineContext, actionId: string, board: State): Dict;
}

export const UNPORTED_ACTIONS_MANAGER: ActionsManagerPort = Object.freeze({
  get_startable_actions: (): Dict[] => unported(ACTIONS_OWNER, 'ActionsManager.get_startable_actions'),
  can_start_action: (): { eligible: boolean; reasons: string[] } => unported(ACTIONS_OWNER, 'ActionsManager.can_start_action'),
  start_action: (): { success: boolean; errors: string[]; changes: Change[] } => unported(ACTIONS_OWNER, 'ActionsManager.start_action'),
  get_action: (): Dict => unported(ACTIONS_OWNER, 'ActionsManager.get_action'),
});

/** ctx.services.ActionsManager over the ported ActionsManager (missions/primary/actions.ts). */
export function actionsManager(ctx: EngineContext): ActionsManagerPort {
  const s = (ctx.services as Dict).ActionsManager as Partial<ActionsManagerPort> | undefined;
  return { ...MISSIONS_ACTIONS_MANAGER, ...(s ?? {}) };
}

/** The MissionManager calls this file makes (live state first; writes through the phase's Tx). */
export interface MissionActionsPort {
  /** is_scorched_earth_mission() (MissionManager.gd:3403). */
  is_scorched_earth_mission(ctx: EngineContext, state: State): boolean;
  /** is_ritual_mission() (MissionManager.gd:3407). */
  is_ritual_mission(ctx: EngineContext, state: State): boolean;
  /** is_terraform_mission() (MissionManager.gd:3411). */
  is_terraform_mission(ctx: EngineContext, state: State): boolean;
  /** has_method("on_mission_action_started_11e") — true in Godot (MissionManager.gd:2055). */
  has_on_mission_action_started_11e(ctx: EngineContext, state: State): boolean;
  /** on_mission_action_started_11e(action_id, unit_id, player) (MissionManager.gd:2055). */
  on_mission_action_started_11e(ctx: EngineContext, sp: ShootingPhase, actionId: string, unitId: string, player: number, targetId?: string): void;
  get_burnable_objectives_for_unit(ctx: EngineContext, sp: ShootingPhase, unitId: string): Dict[];
  register_burn_action(ctx: EngineContext, sp: ShootingPhase, unitId: string, objectiveId: string): boolean;
  get_ritual_objectives_for_unit(ctx: EngineContext, sp: ShootingPhase, unitId: string): Dict[];
  register_ritual_action(ctx: EngineContext, sp: ShootingPhase, unitId: string, objectiveId: string): boolean;
  get_terraformable_objectives_for_unit(ctx: EngineContext, sp: ShootingPhase, unitId: string): Dict[];
  register_terraform_action(ctx: EngineContext, sp: ShootingPhase, unitId: string, objectiveId: string): boolean;
}

/** MissionManager.current_mission (the save dump's `mission_manager.current_mission`). */
function currentMission(state: State): Dict {
  return dictOf(dictOf(state.mission_manager).current_mission);
}

export const DEFAULT_MISSION_ACTIONS: MissionActionsPort = Object.freeze({
  is_scorched_earth_mission: (_c: EngineContext, state: State): boolean => (currentMission(state).id ?? '') === 'scorched_earth' || (currentMission(state).scoring_type ?? '') === 'hold_and_burn',
  is_ritual_mission: (_c: EngineContext, state: State): boolean => (currentMission(state).id ?? '') === 'the_ritual' || (currentMission(state).scoring_type ?? '') === 'ritual',
  is_terraform_mission: (_c: EngineContext, state: State): boolean => (currentMission(state).id ?? '') === 'terraform' || (currentMission(state).scoring_type ?? '') === 'terraform',
  has_on_mission_action_started_11e: (): boolean => true,
  on_mission_action_started_11e: (ctx: EngineContext, sp: ShootingPhase, actionId: string, unitId: string, player: number, targetId = ''): void => missionActionStartedHook(ctx, sp, actionId, unitId, player, targetId),
  // GODOT DEFECT R1-5 (copied; fix plan .llm/defect-fix-plan.md): Scorched Earth BURN_OBJECTIVE never offered (MissionManager lost the burn functions).
  // Fixed: Godot commit 5085ea6ed's MissionManager burn functions (missions/primary/burn.ts). Its own switch, not Y4-10's: a game
  // created with Y4-10 fixed and R1-5 faithful (an earlier build) keeps "no burn options".
  // GODOT DEFECT Y4-10 (copied; fix plan .llm/defect-fix-plan.md): 10e mission actions call MissionManager functions that do not exist (Godot crashes; TS throws). Fixed: no objectives, the action refused (10e missions are not 11e content).
  get_burnable_objectives_for_unit: (ctx: EngineContext, sp: ShootingPhase, unitId: string): Dict[] => {
    if (!godotDefect(ctx, 'R1-5')) return burnableObjectivesForUnit(sp.state, unitId); // GODOT DEFECT R1-5 fixed
    return godotDefect(ctx, 'Y4-10') ? unported(MM_10E_DEFECT, 'MissionManager.get_burnable_objectives_for_unit') : [];
  },
  register_burn_action: (ctx: EngineContext, sp: ShootingPhase, unitId: string, objectiveId: string): boolean => {
    if (!godotDefect(ctx, 'R1-5')) {
      // GODOT DEFECT R1-5 fixed: MissionManager writes its own state at once (a mid-action write here)
      const r = registerBurnChanges(sp.state, unitId, objectiveId);
      if (r === null) return false;
      sp.applyNow(r.changes);
      for (const e of r.events) sp.txOrNull?.emit(e);
      return true;
    }
    return godotDefect(ctx, 'Y4-10') ? unported(MM_10E_DEFECT, 'MissionManager.register_burn_action') : false;
  },
  // GODOT DEFECT Y4-10 (the ritual / terraform calls): fixed, no objectives and the action refused.
  get_ritual_objectives_for_unit: (ctx: EngineContext): Dict[] => (godotDefect(ctx, 'Y4-10') ? unported(MM_10E_DEFECT, 'MissionManager.get_ritual_objectives_for_unit') : []),
  register_ritual_action: (ctx: EngineContext): boolean => (godotDefect(ctx, 'Y4-10') ? unported(MM_10E_DEFECT, 'MissionManager.register_ritual_action') : false),
  get_terraformable_objectives_for_unit: (ctx: EngineContext): Dict[] => (godotDefect(ctx, 'Y4-10') ? unported(MM_10E_DEFECT, 'MissionManager.get_terraformable_objectives_for_unit') : []),
  register_terraform_action: (ctx: EngineContext): boolean => (godotDefect(ctx, 'Y4-10') ? unported(MM_10E_DEFECT, 'MissionManager.register_terraform_action') : false),
});

/** ctx.services.MissionManager over the defaults. */
export function missionActions(ctx: EngineContext): MissionActionsPort {
  const s = (ctx.services as Dict).MissionManager as Partial<MissionActionsPort> | undefined;
  return { ...DEFAULT_MISSION_ACTIONS, ...(s ?? {}) };
}

// ── helpers ──────────────────────────────────────────────────────────────

/** _cus11e_det().move_keeps_action_eligibility(unit): CustodesDetachments only (Favoured Conservai). */
function cus11eMoveKeepsActionEligibility(sp: ShootingPhase, unit: Dict): boolean {
  return sp.ctx.codex.anyOf('move_keeps_action_eligibility', ['CustodesDetachments'], { ctx: sp.ctx, state: sp.state }, unit as never);
}

/** _cus11e_katah().conservai_active(unit) (CustodesKatah). */
function cus11eConservaiActive(sp: ShootingPhase, unit: Dict): boolean {
  return sp.ctx.codex.anyOf('conservai_active', ['CustodesKatah'], { ctx: sp.ctx, state: sp.state }, unit as never);
}

/** Clear the active shooter when it is the acting unit (the 4-line block every process repeats). */
function clearActiveIf(sp: ShootingPhase, unitId: string): void {
  const L = sp.L;
  if (L.active_shooter_id === unitId) {
    L.active_shooter_id = '';
    L.pending_assignments = [];
    L.confirmed_assignments = [];
  }
}

/** _is_home_objective (ShootingPhase.gd:2659). */
export function isHomeObjective(obj: Dict): boolean {
  return gdStr(obj.zone ?? '').startsWith('player');
}

/** static _friendly_objective_name (ShootingPhase.gd:2916). */
export function friendlyObjectiveName(objId: string): string {
  if (objId === 'obj_center') return 'Centre';
  if (objId.startsWith('obj_nml_')) return `No Man's Land ${objId.substring('obj_nml_'.length)}`;
  if (objId.startsWith('obj_home_')) return `Home ${objId.substring('obj_home_'.length)}`;
  return gdCapitalize(objId.replaceAll('obj_', '').replaceAll('_', ' '));
}

/** `obj.get("position", Vector2.ZERO) == Vector2.ZERO` as determineCleanseObjective reads it (missing or (0, 0)). */
function isZeroPosition(pos: unknown): boolean {
  return pos === null || pos === undefined || (Number((pos as Dict).x ?? 0) === 0 && Number((pos as Dict).y ?? 0) === 0);
}

// ── BURN OBJECTIVE — Scorched Earth mission action ───────────────────────

/** _validate_burn_objective (ShootingPhase.gd:2240-2276). */
export function validateBurnObjective(sp: ShootingPhase, action: Action): Validation {
  const unitId = gdStr(action.actor_unit_id ?? '');
  if (unitId === '') return { valid: false, errors: ['Missing actor_unit_id'] };

  const unit = sp.getUnit(unitId);
  if (isEmpty(unit)) return { valid: false, errors: ['Unit not found'] };

  if ((unit.owner ?? 0) != sp.currentPlayer()) return { valid: false, errors: ['Unit does not belong to active player'] };

  // Same eligibility as shooting (Favoured Conservai waives the Advance restriction)
  if (!sp.canUnitPerformAction(unit)) return { valid: false, errors: ['Unit is not eligible to perform burn action'] };

  if (sp.attachedGroupHasShot(unitId)) return { valid: false, errors: ['Unit has already shot/acted this phase'] };

  const objectiveId = gdStr(action.objective_id ?? '');
  if (objectiveId === '') return { valid: false, errors: ['Missing objective_id'] };

  // Verify the objective is actually burnable by this unit
  const burnable = missionActions(sp.ctx).get_burnable_objectives_for_unit(sp.ctx, sp, unitId);
  let found = false;
  for (const b of burnable) {
    if (b.objective_id === objectiveId) {
      found = true;
      break;
    }
  }

  if (!found) return { valid: false, errors: [`Objective ${objectiveId} is not burnable by this unit`] };

  return { valid: true, errors: [] };
}

/** _process_burn_objective (ShootingPhase.gd:2278-2322). */
export function processBurnObjective(sp: ShootingPhase, action: Action): ProcessResult {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const objectiveId = gdStr(action.objective_id ?? '');

  const unit = sp.getUnit(unitId);
  const unitName = gdStr(dictOf(unit.meta).name ?? unitId);
  const player = sp.currentPlayer();

  sp.debug(`ShootingPhase: ${unitName} burns objective ${objectiveId} (gives up shooting)`);

  // Mark unit as having shot (it gave up shooting to burn)
  sp.L.units_that_shot.push(unitId);
  const changes: Change[] = [{ op: 'set', path: `units.${unitId}.flags.has_shot`, value: true }];

  // Also mark as unable to charge this turn (burn action costs charging too)
  changes.push({ op: 'set', path: `units.${unitId}.flags.burned_objective`, value: true });

  // Clear active state if this unit was selected
  clearActiveIf(sp, unitId);

  // Register the burn with MissionManager
  const success = missionActions(sp.ctx).register_burn_action(sp.ctx, sp, unitId, objectiveId);
  const objLabel = friendlyObjectiveName(objectiveId);
  if (success) sp.log(gdFormat('SCORCHED EARTH: %s burned %s for Player %d', [unitName, objLabel, player]));
  else sp.log(gdFormat('ERROR: Burn action failed for %s on %s', [unitName, objLabel]));

  // 19.01: an Attached unit is one unit — its attached CHARACTER(s) /
  // bodyguard gave up shooting with it.
  changes.push(...sp.mirrorActionToAttachedGroup(unitId, changes));

  return createResult(true, changes);
}

/** _get_burn_objective_options (ShootingPhase.gd:2324-2338): [{objective_id, zone, burn_vp, position}]. */
export function burnObjectiveOptions(sp: ShootingPhase, unitId: string): Dict[] {
  const mm = missionActions(sp.ctx);
  if (!mm.is_scorched_earth_mission(sp.ctx, sp.state)) return [];

  const unit = sp.getUnit(unitId);
  if (isEmpty(unit)) return [];

  // Unit must not be battle-shocked
  if (truthy(dictOf(unit.flags).battle_shocked ?? false)) return [];

  return mm.get_burnable_objectives_for_unit(sp.ctx, sp, unitId);
}

// ── PERFORM RITUAL ACTION — The Ritual mission action ────────────────────

/** _validate_perform_ritual_action (ShootingPhase.gd:2344-2393). */
export function validatePerformRitualAction(sp: ShootingPhase, action: Action): Validation {
  const unitId = gdStr(action.actor_unit_id ?? '');
  if (unitId === '') return { valid: false, errors: ['Missing actor_unit_id'] };

  const unit = sp.getUnit(unitId);
  if (isEmpty(unit)) return { valid: false, errors: ['Unit not found'] };

  if ((unit.owner ?? 0) != sp.currentPlayer()) return { valid: false, errors: ['Unit does not belong to active player'] };

  // Same eligibility as shooting — deployed, not battle-shocked, hasn't shot
  // (Favoured Conservai — Emissaries Imperatus — waives the Advance restriction)
  if (!sp.canUnitPerformAction(unit)) return { valid: false, errors: ['Unit is not eligible to perform ritual action'] };

  if (sp.attachedGroupHasShot(unitId)) return { valid: false, errors: ['Unit has already shot/acted this phase'] };

  // Units that Advanced or Fell Back cannot perform actions.
  // Codex: Adeptus Custodes (11e) Emissaries Imperatus Favoured CONSERVAI (WP-C46).
  const flags = dictOf(unit.flags);
  if (truthy(flags.advanced ?? false)) {
    if (cus11eMoveKeepsActionEligibility(sp, unit)) sp.log(`Favoured Conservai (Emissaries Imperatus): ${gdStr(dictOf(unit.meta).name ?? unitId)} may perform actions despite Advancing`);
    else return { valid: false, errors: ['Unit Advanced this turn and cannot perform actions'] };
  }
  if (truthy(flags.fell_back ?? false)) return { valid: false, errors: ['Unit Fell Back this turn and cannot perform actions'] };

  const objectiveId = gdStr(action.objective_id ?? '');
  if (objectiveId === '') return { valid: false, errors: ['Missing objective_id'] };

  // Verify the objective is valid for ritual by this unit
  const ritualTargets = missionActions(sp.ctx).get_ritual_objectives_for_unit(sp.ctx, sp, unitId);
  let found = false;
  for (const r of ritualTargets) {
    if (r.objective_id === objectiveId) {
      found = true;
      break;
    }
  }

  if (!found) return { valid: false, errors: [`Objective ${objectiveId} is not a valid ritual target for this unit`] };

  return { valid: true, errors: [] };
}

/** _process_perform_ritual_action (ShootingPhase.gd:2395-2439). */
export function processPerformRitualAction(sp: ShootingPhase, action: Action): ProcessResult {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const objectiveId = gdStr(action.objective_id ?? '');

  const unit = sp.getUnit(unitId);
  const unitName = gdStr(dictOf(unit.meta).name ?? unitId);
  const player = sp.currentPlayer();

  sp.debug(`ShootingPhase: ${unitName} performs ritual action at ${objectiveId} (gives up shooting)`);

  // Mark unit as having shot (it gave up shooting to perform the ritual)
  sp.L.units_that_shot.push(unitId);
  const changes: Change[] = [{ op: 'set', path: `units.${unitId}.flags.has_shot`, value: true }];

  // Mark as unable to charge this turn (action costs charging too)
  changes.push({ op: 'set', path: `units.${unitId}.flags.performed_ritual`, value: true });

  // Clear active state if this unit was selected
  clearActiveIf(sp, unitId);

  // Register the ritual with MissionManager
  const success = missionActions(sp.ctx).register_ritual_action(sp.ctx, sp, unitId, objectiveId);
  const ritualObjLabel = friendlyObjectiveName(objectiveId);
  if (success) sp.log(gdFormat('THE RITUAL: %s performed ritual at %s for Player %d', [unitName, ritualObjLabel, player]));
  else sp.log(gdFormat('ERROR: Ritual action failed for %s at %s', [unitName, ritualObjLabel]));

  // 19.01: an Attached unit is one unit — its attached CHARACTER(s) /
  // bodyguard gave up shooting with it.
  changes.push(...sp.mirrorActionToAttachedGroup(unitId, changes));

  return createResult(true, changes);
}

/** _get_ritual_action_options (ShootingPhase.gd:2441-2465): [{objective_id, position}]. */
export function ritualActionOptions(sp: ShootingPhase, unitId: string): Dict[] {
  const mm = missionActions(sp.ctx);
  if (!mm.is_ritual_mission(sp.ctx, sp.state)) return [];

  const unit = sp.getUnit(unitId);
  if (isEmpty(unit)) return [];

  // Unit must not be battle-shocked
  if (truthy(dictOf(unit.flags).battle_shocked ?? false)) return [];

  // Units that Advanced or Fell Back cannot perform actions (Favoured Conservai, WP-C46).
  if (truthy(dictOf(unit.flags).advanced ?? false) && !cus11eMoveKeepsActionEligibility(sp, unit)) return [];
  if (truthy(dictOf(unit.flags).fell_back ?? false)) return [];

  return mm.get_ritual_objectives_for_unit(sp.ctx, sp, unitId);
}

// ── PERFORM TERRAFORM ACTION — Terraform mission action ──────────────────

/** _validate_perform_terraform_action (ShootingPhase.gd:2471-2520). */
export function validatePerformTerraformAction(sp: ShootingPhase, action: Action): Validation {
  const unitId = gdStr(action.actor_unit_id ?? '');
  if (unitId === '') return { valid: false, errors: ['Missing actor_unit_id'] };

  const unit = sp.getUnit(unitId);
  if (isEmpty(unit)) return { valid: false, errors: ['Unit not found'] };

  if ((unit.owner ?? 0) != sp.currentPlayer()) return { valid: false, errors: ['Unit does not belong to active player'] };

  // Same eligibility as shooting — deployed, not battle-shocked, hasn't shot
  // (Favoured Conservai — Emissaries Imperatus — waives the Advance restriction)
  if (!sp.canUnitPerformAction(unit)) return { valid: false, errors: ['Unit is not eligible to perform terraform action'] };

  if (sp.attachedGroupHasShot(unitId)) return { valid: false, errors: ['Unit has already shot/acted this phase'] };

  // Units that Advanced or Fell Back cannot perform actions.
  // Codex: Adeptus Custodes (11e) Emissaries Imperatus Favoured CONSERVAI (WP-C46).
  const flags = dictOf(unit.flags);
  if (truthy(flags.advanced ?? false)) {
    if (cus11eMoveKeepsActionEligibility(sp, unit)) sp.log(`Favoured Conservai (Emissaries Imperatus): ${gdStr(dictOf(unit.meta).name ?? unitId)} may perform actions despite Advancing`);
    else return { valid: false, errors: ['Unit Advanced this turn and cannot perform actions'] };
  }
  if (truthy(flags.fell_back ?? false)) return { valid: false, errors: ['Unit Fell Back this turn and cannot perform actions'] };

  const objectiveId = gdStr(action.objective_id ?? '');
  if (objectiveId === '') return { valid: false, errors: ['Missing objective_id'] };

  // Verify the objective is valid for terraforming by this unit
  const terraformTargets = missionActions(sp.ctx).get_terraformable_objectives_for_unit(sp.ctx, sp, unitId);
  let found = false;
  for (const t of terraformTargets) {
    if (t.objective_id === objectiveId) {
      found = true;
      break;
    }
  }

  if (!found) return { valid: false, errors: [`Objective ${objectiveId} is not a valid terraform target for this unit`] };

  return { valid: true, errors: [] };
}

/** _process_perform_terraform_action (ShootingPhase.gd:2522-2570). */
export function processPerformTerraformAction(sp: ShootingPhase, action: Action): ProcessResult {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const objectiveId = gdStr(action.objective_id ?? '');

  const unit = sp.getUnit(unitId);
  const unitName = gdStr(dictOf(unit.meta).name ?? unitId);
  const player = sp.currentPlayer();

  sp.debug(`ShootingPhase: ${unitName} performs terraform action at ${objectiveId} (gives up shooting)`);

  // Mark unit as having shot (it gave up shooting to perform the terraform)
  sp.L.units_that_shot.push(unitId);
  const changes: Change[] = [{ op: 'set', path: `units.${unitId}.flags.has_shot`, value: true }];

  // Mark as unable to charge this turn (action costs charging too)
  changes.push({ op: 'set', path: `units.${unitId}.flags.performed_terraform`, value: true });

  // Clear active state if this unit was selected
  clearActiveIf(sp, unitId);

  // Register the terraform with MissionManager
  const success = missionActions(sp.ctx).register_terraform_action(sp.ctx, sp, unitId, objectiveId);
  const tfObjLabel = friendlyObjectiveName(objectiveId);
  if (success) {
    const isFlip = truthy(action.is_flip ?? false);
    if (isFlip) sp.log(gdFormat('TERRAFORM: %s flipped %s for Player %d', [unitName, tfObjLabel, player]));
    else sp.log(gdFormat('TERRAFORM: %s terraformed %s for Player %d', [unitName, tfObjLabel, player]));
  } else {
    sp.log(gdFormat('ERROR: Terraform action failed for %s at %s', [unitName, tfObjLabel]));
  }

  // 19.01: an Attached unit is one unit — its attached CHARACTER(s) /
  // bodyguard gave up shooting with it.
  changes.push(...sp.mirrorActionToAttachedGroup(unitId, changes));

  return createResult(true, changes);
}

/** _get_terraform_action_options (ShootingPhase.gd:2572-2596): [{objective_id, zone, position, is_flip}]. */
export function terraformActionOptions(sp: ShootingPhase, unitId: string): Dict[] {
  const mm = missionActions(sp.ctx);
  if (!mm.is_terraform_mission(sp.ctx, sp.state)) return [];

  const unit = sp.getUnit(unitId);
  if (isEmpty(unit)) return [];

  // Unit must not be battle-shocked
  if (truthy(dictOf(unit.flags).battle_shocked ?? false)) return [];

  // Units that Advanced or Fell Back cannot perform actions (Favoured Conservai, WP-C46).
  if (truthy(dictOf(unit.flags).advanced ?? false) && !cus11eMoveKeepsActionEligibility(sp, unit)) return [];
  if (truthy(dictOf(unit.flags).fell_back ?? false)) return [];

  return mm.get_terraformable_objectives_for_unit(sp.ctx, sp, unitId);
}

// ── B1: 11e ACTIONS (16.00-16.01) — start a generic action, giving up shooting ──
// GameConstants.edition < 11 guards (ShootingPhase.gd:2720, 2728) are dropped:
// the engine is 11th edition only (ctx.edition === 11).

/** get_startable_11e_actions (ShootingPhase.gd:2718-2725): ShootingController's "Start Action" list. */
export function startable11eActions(sp: ShootingPhase, unitId: string): Dict[] {
  const unit = sp.getUnit(unitId);
  if (truthy(dictOf(unit.flags).has_shot ?? false)) return [];
  // GameState.create_snapshot(): ActionsManager only reads the board, so the live state is passed.
  return actionsManager(sp.ctx).get_startable_actions(sp.ctx, unitId, sp.state, sp.currentPlayer(), battleRound(sp.state));
}

/** _validate_start_action (ShootingPhase.gd:2727-2744). */
export function validateStartAction(sp: ShootingPhase, action: Action): Validation {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const actionId = gdStr(dictOf(action.payload).action_id ?? '');
  if (unitId === '' || actionId === '') return { valid: false, errors: ['Missing actor_unit_id or action_id'] };
  const unit = sp.getUnit(unitId);
  if ((unit.owner ?? 0) != sp.currentPlayer()) return { valid: false, errors: ['Unit does not belong to active player'] };
  if (truthy(dictOf(unit.flags).has_shot ?? false) || sp.attachedGroupHasShot(unitId)) return { valid: false, errors: ['Unit has already shot or acted this phase'] };
  const am = actionsManager(sp.ctx);
  const board = sp.state;
  for (const s of am.get_startable_actions(sp.ctx, unitId, board, sp.currentPlayer(), battleRound(sp.state))) {
    if ((s.id ?? '') !== actionId) continue;
    // GODOT DEFECT MISSION-CARDS fixed: the objective, terrain area or enemy unit it is for, when the action names one
    const targetId = gdStr(dictOf(action.payload).target_id ?? '');
    if (targetId !== '' && Array.isArray(s.targets) && !s.targets.some((t: Dict) => t.id === targetId)) return { valid: false, errors: [`${gdStr(s.name)} cannot name ${targetId} now`] };
    return { valid: true, errors: [] };
  }
  const elig = am.can_start_action(sp.ctx, unitId, board);
  return { valid: false, errors: !elig.eligible ? elig.reasons : [`Action '${actionId}' is not available to this unit`] };
}

/** _process_start_action (ShootingPhase.gd:2746-2780). */
export function processStartAction(sp: ShootingPhase, action: Action): ProcessResult {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const actionId = gdStr(dictOf(action.payload).action_id ?? '');
  const unit = sp.getUnit(unitId);
  const unitName = gdStr(dictOf(unit.meta).name ?? unitId);
  const player = sp.currentPlayer();
  const turn = battleRound(sp.state);
  const board = sp.state;
  const am = actionsManager(sp.ctx);
  const res = am.start_action(sp.ctx, unitId, actionId, board, player, turn);
  if (!truthy(res.success ?? false)) return createResult(false, [], 'Cannot start action: ' + arrOf(res.errors).map((e) => gdStr(e)).join(', '));
  const changes: Change[] = cloneStructured(arrOf(res.changes)) as Change[];
  // Mission-card actions flip their card's scoring to the action path for
  // this turn (started = authoritative, even if the action later fails).
  const mm = missionActions(sp.ctx);
  if (actionId.startsWith('mission_') && mm.has_on_mission_action_started_11e(sp.ctx, sp.state)) mm.on_mission_action_started_11e(sp.ctx, sp, actionId, unitId, player, gdStr(dictOf(action.payload).target_id ?? ''));
  const def = am.get_action(sp.ctx, actionId, sp.state);
  const actionName = gdStr(def.name ?? actionId);
  // 16.01 COMPLETES "Immediately" (Surveil the Foe): done; it still counts as the unit's action this turn
  const atOnce = def.completes === 'immediately';
  if (atOnce) changes.push({ op: 'set', path: `units.${unitId}.flags.performing_action`, value: '' }, { op: 'set', path: `units.${unitId}.flags.action_completed`, value: actionId });
  const ends = atOnce ? 'completed at once' : 'completes end of turn';
  // Codex: Adeptus Custodes CONSERVAI ka'tah (CustodesKatah.gd): starting an
  // action does not prevent the unit from being eligible to shoot.
  if (cus11eConservaiActive(sp, unit)) {
    sp.log(`${unitName} started action '${actionName}' (CONSERVAI: the unit can still shoot this phase; cannot charge; ${ends})`);
    changes.push(...sp.mirrorActionToAttachedGroup(unitId, changes));
    return createResult(true, changes);
  }
  // 16.01: starting an action in the Shooting phase gives up shooting.
  sp.L.units_that_shot.push(unitId);
  changes.push({ op: 'set', path: `units.${unitId}.flags.has_shot`, value: true });
  clearActiveIf(sp, unitId);
  // 19.01: an Attached unit is one unit — its attached CHARACTER(s) /
  // bodyguard gave up shooting with it.
  changes.push(...sp.mirrorActionToAttachedGroup(unitId, changes));
  sp.log(`${unitName} started action '${actionName}' (16.01: gives up shooting, cannot charge; ${ends})`);
  return createResult(true, changes);
}

// ── secondary-mission action options ─────────────────────────────────────

/**
 * _get_secondary_action_options (ShootingPhase.gd:2782-2914): what
 * PERFORM_SECONDARY_ACTION offers the unit from where it stands,
 * [{action_name, location, description, mission_id, vp_value[, objective_id | terrain_id]}].
 */
export function secondaryActionOptions(sp: ShootingPhase, unitId: string): Dict[] {
  const player = sp.currentPlayer();
  const options: Dict[] = [];

  const actionMissions = getActionMissionsForPlayer(sp.state, player);
  if (actionMissions.length === 0) {
    sp.debug(`ShootingPhase: _get_secondary_action_options - no action missions for player ${player}`);
    return options;
  }
  sp.debug(`ShootingPhase: _get_secondary_action_options - ${actionMissions.length} action missions for player ${player}`);

  const unit = sp.getUnit(unitId);
  if (isEmpty(unit)) {
    sp.debug(`ShootingPhase: _get_secondary_action_options - unit ${unitId} is empty`);
    return options;
  }

  const sm = secondaryMissions(sp.ctx);
  const opponent = player === 1 ? 2 : 1;
  const opponentZone = sm._get_deployment_zone_polygon(sp.ctx, sp.state, opponent);
  const size = dictOf(dictOf(sp.state.board).size);
  const boardWidth = Number(size.width ?? 44);
  const boardHeight = Number(size.height ?? 60);
  const centerPx = { x: inchesToPx(boardWidth / 2.0), y: inchesToPx(boardHeight / 2.0) };

  for (const mission of actionMissions as Dict[]) {
    const missionId = gdStr(mission.id ?? '');
    const actionInfo = dictOf(mission.action);
    const actionName = gdStr(actionInfo.name ?? '');

    switch (missionId) {
      case 'establish_locus': {
        // Check if unit is in opponent zone (5 VP) or within 6" of center (3 VP)
        const inOppZone = opponentZone.length > 0 && sm._is_unit_wholly_in_zone(sp.ctx, sp.state, unit, opponentZone);
        const nearCenter = sm._has_model_within_range(sp.ctx, sp.state, unit, centerPx, inchesToPx(6.0));

        if (inOppZone) {
          options.push({ action_name: actionName, location: 'opponent_zone', description: 'Establish Locus in opponent zone (5 VP)', mission_id: missionId, vp_value: 5 });
        } else if (nearCenter) {
          options.push({ action_name: actionName, location: 'center', description: 'Establish Locus near center (3 VP)', mission_id: missionId, vp_value: 3 });
        }
        break;
      }

      case 'deploy_teleport_homer': {
        const inOppZone = opponentZone.length > 0 && sm._is_unit_wholly_in_zone(sp.ctx, sp.state, unit, opponentZone);

        if (inOppZone) {
          options.push({ action_name: actionName, location: 'opponent_zone', description: 'Deploy Homer in opponent zone (5 VP)', mission_id: missionId, vp_value: 5 });
        } else {
          // Can deploy homer anywhere (3 VP)
          options.push({ action_name: actionName, location: 'other', description: 'Deploy Teleport Homer (3 VP)', mission_id: missionId, vp_value: 3 });
        }
        break;
      }

      case 'cleanse': {
        // Check if unit has a model within objective control range (3" + 20mm marker base)
        // 11e: only NON-HOME objectives can be cleansed; prefer one not
        // already cleansed this turn (each Cleanse targets one objective).
        const objectives = arrOf(dictOf(sp.state.board).objectives);
        const controlRadius = inchesToPx(3.78740157);
        sp.debug(gdFormat('ShootingPhase: Cleanse check - %d objectives, control_radius=%.1fpx, unit=%s', [objectives.length, controlRadius, unitId]));
        let foundCleanse = false;
        for (const obj of objectives as Dict[]) {
          const objPos = obj.position;
          if (isZeroPosition(objPos)) {
            sp.debug('ShootingPhase: Cleanse - skipping objective with zero position');
            continue;
          }
          const objId = obj.id ?? 'unknown';
          if (isHomeObjective(obj)) {
            sp.debug(`ShootingPhase: Cleanse - ${gdStr(objId)} is a home objective (11e: non-home only)`);
            continue;
          }
          if (sp.objectiveCleansedThisTurn(player, gdStr(objId))) {
            sp.debug(`ShootingPhase: Cleanse - ${gdStr(objId)} already cleansed this turn`);
            continue;
          }
          const inRange = sm._unit_in_objective_range(sp.ctx, sp.state, unit, obj);
          sp.debug(`ShootingPhase: Cleanse - obj ${gdStr(objId)} at ${gdStr(objPos)}, in_range=${gdStr(inRange)}`);
          if (inRange) {
            const objLabel = friendlyObjectiveName(gdStr(objId));
            options.push({ action_name: actionName, location: 'objective', description: `Cleanse ${objLabel} (2-5 VP)`, mission_id: missionId, vp_value: 2, objective_id: objId });
            foundCleanse = true;
            break; // One cleanse per unit
          }
        }
        if (!foundCleanse) sp.debug(`ShootingPhase: Cleanse - no objective in range for unit ${unitId}`);
        break;
      }

      case 'plunder': {
        // 11e Plunder: one unit within a terrain area outside your
        // territory; once per turn; flat 5 VP at end of your turn.
        if (sp.plunderDoneThisTurn(player)) {
          sp.debug('ShootingPhase: Plunder - already performed this turn (once per turn)');
          continue;
        }
        const terrain = sp.plunderTerrainForUnit(unitId, player);
        if (isEmpty(terrain)) {
          sp.debug(`ShootingPhase: Plunder - ${unitId} is not within an eligible terrain area`);
          continue;
        }
        const terrainLabel = gdCapitalize(gdStr(terrain.id ?? 'terrain').replaceAll('_', ' '));
        options.push({ action_name: actionName, location: 'terrain', description: `Plunder ${terrainLabel} (5 VP)`, mission_id: missionId, vp_value: 5, terrain_id: terrain.id ?? '' });
        break;
      }
    }
  }

  return options;
}

/**
 * unit_has_shooting_phase_activity (ShootingPhase.gd:4936-4962): whether the
 * unit belongs in the default 'Select Shooter' list (an eligible target, or a
 * secondary mission action from where it stands).
 */
export function unitHasShootingPhaseActivity(sp: ShootingPhase, unitId: string): boolean {
  const unit = sp.getUnit(unitId);
  if (isEmpty(unit)) return false;
  // Gate: the unit must at least be able to participate this phase.
  if (!sp.canUnitPerformAction(unit)) return false;
  // Can it shoot at something right now?
  if (sp.hasEligibleTargets(unitId)) return true;
  // Does it have a mission action available at its current position?
  if (secondaryActionOptions(sp, unitId).length > 0) return true;
  return false;
}
