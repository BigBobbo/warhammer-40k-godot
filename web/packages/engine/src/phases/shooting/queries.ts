// Read-only queries of phases/ShootingPhase.gd (11th edition), statement for
// statement, as functions over the dispatch's ShootingPhase:
//   get_available_actions (6201-6404), get_phase_shooting_summary (6009-6055),
//   get_current_shooting_state (6435), has_unit_acted_this_phase (6097, with
//   BasePhase._t09_unit_flag / _t09_is_active_players, BasePhase.gd:355-366),
//   validate_loaded_state (6461-6483).
//
// Ported elsewhere (not duplicated here): the option lists get_available_actions
// reads (_get_secondary_action_options, _get_burn_objective_options,
// _get_ritual_action_options, _get_terraform_action_options) in
// ./actions-11e.ts; weapon_order_cancel_block_reason, _wo_stratagem_usage_mark,
// _record_completed_weapons_to_phase_log, _append_phase_shooting_entry and
// _get_last_weapon_result in ./interactive.ts.
//
// DebugLogger -> sp.debug, log_phase_message -> sp.log.

import { str as gdStr } from '../../compat/format.ts';
import { publishedMissions } from '../../missions/primary/published.ts';
import { burnObjectiveOptions, ritualActionOptions, secondaryActionOptions, startable11eActions, terraformActionOptions } from './actions-11e.ts';
import type { Dict, ShootingPhase } from './phase.ts';
import { REACTIVE_LOCKED_ACTIONS, atSequentialPause, sequenceUnderway } from './phase.ts';
import { cloneStructured } from '../../core/structured-clone.ts';
import { godotDefect } from '../../engine/defects.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOf = (v: unknown): Dict => (isDict(v) ? v : {});
const arrOf = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const hasKey = (o: unknown, k: string): boolean => isDict(o) && Object.prototype.hasOwnProperty.call(o, k);
const gdInt = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
};
/** Godot truthiness (bool(), `if v`). */
const gdBool = (v: unknown): boolean => {
  if (v === null || v === undefined || v === false || v === 0 || v === '') return false;
  if (Array.isArray(v)) return v.length > 0;
  if (isDict(v)) return Object.keys(v).length > 0;
  return true;
};
/** Dictionary.get(key, default). */
const getOr = <T = unknown>(d: unknown, k: string, def: T): T => (hasKey(d, k) ? ((d as Dict)[k] as T) : def);

/** unit.get("meta", {}).get("display_name", unit.get("meta", {}).get("name", unit_id)). */
function displayName(unit: Dict, unitId: string): string {
  const meta = dictOf(getOr(unit, 'meta', {}));
  return gdStr(getOr(meta, 'display_name', getOr(meta, 'name', unitId)));
}

/** unit.get("meta", {}).get("name", unit_id). */
function metaName(unit: Dict, unitId: string): string {
  return gdStr(getOr(dictOf(getOr(unit, 'meta', {})), 'name', unitId));
}

/** get_available_actions (ShootingPhase.gd:6201-6404). */
export function availableActions(sp: ShootingPhase): Dict[] {
  const all = availableActionsAll(sp);
  // GODOT DEFECT Y4-20 (copied): offered while the defender's reactive window is open. Fixed: not offered until it closes.
  if (godotDefect(sp.ctx, 'Y4-20') || !sp.L.awaiting_reactive_stratagem) return all;
  return all.filter((a) => !REACTIVE_LOCKED_ACTIONS.includes(gdStr(a.type ?? '')));
}

function availableActionsAll(sp: ShootingPhase): Dict[] {
  const L = sp.L;
  const actions: Dict[] = [];
  const currentPlayer = sp.currentPlayer();
  const units = sp.unitsForPlayer(currentPlayer);

  // DEFENDER CONTROL LOCK: an attack is in flight and the defender owes saves
  // for it. The ONLY legal next action is that batch's APPLY_SAVES.
  if (arrOf(L.pending_save_data).length > 0) {
    actions.push({ type: 'APPLY_SAVES', description: 'Apply pending saves' });
    return actions;
  }

  // If we have an active shooter with pending assignments
  if (L.active_shooter_id !== '' && arrOf(L.pending_assignments).length > 0) {
    actions.push({ type: 'CONFIRM_TARGETS', description: 'Confirm target assignments' });
    actions.push({ type: 'CLEAR_ALL_ASSIGNMENTS', description: 'Clear all assignments' });
  }

  // If we have confirmed assignments ready to resolve
  if (arrOf(L.confirmed_assignments).length > 0) {
    // GODOT DEFECT Y4-13 (copied; fix plan .llm/defect-fix-plan.md): RESOLVE_SHOOTING offered and accepted at the sequential pause.
    // Fixed: not offered there (04.03: each weapon makes its attacks once; 15.02 is the only re-roll of a resolved attack).
    // GODOT DEFECT Y4-16 (copied): offered mid-sequence too (the staged hit / wound pause). Fixed: not while a sequence is under way.
    if ((godotDefect(sp.ctx, 'Y4-13') || !atSequentialPause(L)) && (godotDefect(sp.ctx, 'Y4-16') || !sequenceUnderway(L))) actions.push({ type: 'RESOLVE_SHOOTING', actor_unit_id: L.active_shooter_id, description: 'Resolve shooting' });
  }

  // SWIFT AS THE EAGLE pending — offer use/decline (defender's choice)
  if (gdBool(L.awaiting_swift_as_eagle) && L.swift_as_eagle_pending_unit !== '') {
    const saeUnit = sp.getUnit(L.swift_as_eagle_pending_unit);
    const saeName = Object.keys(saeUnit).length > 0 ? metaName(saeUnit, L.swift_as_eagle_pending_unit) : L.swift_as_eagle_pending_unit;
    const saePlayer = gdInt(getOr(saeUnit, 'owner', 0));
    actions.push({
      type: 'USE_SWIFT_AS_THE_EAGLE',
      actor_unit_id: L.swift_as_eagle_pending_unit,
      player: saePlayer,
      description: `${gdStr(L.swift_as_eagle_pending_strat)} — ${saeName} makes a Normal move of up to ${gdInt(L.swift_as_eagle_move_inches)}"`,
    });
    actions.push({
      type: 'DECLINE_SWIFT_AS_THE_EAGLE',
      actor_unit_id: L.swift_as_eagle_pending_unit,
      player: saePlayer,
      description: `Decline ${gdStr(L.swift_as_eagle_pending_strat)} — ${saeName}`,
    });
    return actions;
  }

  // P1-12: Throat Slittas pending — offer use/decline
  if (L.throat_slittas_pending_unit !== '') {
    const tsUnit = sp.getUnit(L.throat_slittas_pending_unit);
    const tsName = Object.keys(tsUnit).length > 0 ? metaName(tsUnit, L.throat_slittas_pending_unit) : L.throat_slittas_pending_unit;
    actions.push({ type: 'USE_THROAT_SLITTAS', actor_unit_id: L.throat_slittas_pending_unit, description: `Activate Throat Slittas — ${tsName} deals mortal wounds` });
    actions.push({ type: 'DECLINE_THROAT_SLITTAS', actor_unit_id: L.throat_slittas_pending_unit, description: `Decline Throat Slittas — ${tsName} shoots normally` });
    // When Throat Slittas is pending, only these actions should be available
    actions.push({ type: 'END_SHOOTING', description: 'End Shooting Phase' });
    return actions;
  }

  // Sequential mode: continue or complete (safety net for AI)
  const rs = dictOf(L.resolution_state);
  if (['sequential', 'sequential_staged', 'fast'].includes(gdStr(getOr(rs, 'mode', '')))) {
    const idx = gdInt(getOr(rs, 'current_index', 0));
    const order = arrOf(getOr(rs, 'weapon_order', []));
    if (idx < order.length) {
      actions.push({ type: 'CONTINUE_SEQUENCE', description: 'Continue to next weapon' });
    } else if (L.active_shooter_id !== '') {
      // GODOT DEFECT Y4-9 (copied; fix plan .llm/defect-fix-plan.md): COMPLETE_SHOOTING_FOR_UNIT can be listed twice.
      actions.push({ type: 'COMPLETE_SHOOTING_FOR_UNIT', actor_unit_id: L.active_shooter_id, description: 'Complete shooting for unit' });
    }
  }

  // Single weapon completed but awaiting confirmation (safety net for AI)
  // GODOT DEFECT Y4-9 fixed (switch off): not when the sequential branch above already listed it.
  const listed = actions.some((x) => x.type === 'COMPLETE_SHOOTING_FOR_UNIT');
  if (gdStr(getOr(rs, 'phase', '')) === 'awaiting_confirmation' && L.active_shooter_id !== '' && (godotDefect(sp.ctx, 'Y4-9') || !listed)) {
    actions.push({ type: 'COMPLETE_SHOOTING_FOR_UNIT', actor_unit_id: L.active_shooter_id, description: 'Complete shooting for unit' });
  }

  // Units that can shoot
  for (const [unitId, unit] of units) {
    // 19.01: an attached CHARACTER is selected through its bodyguard.
    if (sp.shootingActorFor(unitId) !== unitId) continue;
    if (sp.canUnitShoot(unit) && !arrOf(L.units_that_shot).includes(unitId)) {
      // P3-96 (SHOOT-7): only SELECT_SHOOTER / SKIP_UNIT need an eligible target.
      const hasTargets = sp.hasEligibleTargets(unitId);
      if (hasTargets) {
        actions.push({ type: 'SELECT_SHOOTER', actor_unit_id: unitId, description: `Select ${displayName(unit, unitId)} for shooting` });
        actions.push({ type: 'SKIP_UNIT', actor_unit_id: unitId, description: `Skip shooting for ${displayName(unit, unitId)}` });
      }

      // Check if unit qualifies for a secondary action
      for (const opt of secondaryActionOptions(sp, unitId) as Dict[]) {
        actions.push({
          type: 'PERFORM_SECONDARY_ACTION',
          actor_unit_id: unitId,
          payload: {
            action_name: opt.action_name,
            location: opt.location,
            mission_id: opt.mission_id,
            vp_value: getOr(opt, 'vp_value', 0),
          },
          description: `${displayName(unit, unitId)}: ${gdStr(opt.description)}`,
        });
      }

      // Check if unit can burn an objective (Scorched Earth mission)
      for (const burnOpt of burnObjectiveOptions(sp, unitId) as Dict[]) {
        actions.push({
          type: 'BURN_OBJECTIVE',
          actor_unit_id: unitId,
          objective_id: burnOpt.objective_id,
          burn_vp: burnOpt.burn_vp,
          description: `${metaName(unit, unitId)}: Burn ${gdStr(burnOpt.objective_id)} (+${gdInt(burnOpt.burn_vp)} VP end-of-game)`,
        });
      }

      // Check if unit can perform a ritual action (The Ritual mission)
      for (const ritualOpt of ritualActionOptions(sp, unitId)) {
        actions.push({
          type: 'PERFORM_RITUAL_ACTION',
          actor_unit_id: unitId,
          objective_id: ritualOpt.objective_id,
          description: `${metaName(unit, unitId)}: Perform Ritual at ${gdStr(ritualOpt.objective_id)} (create new objective)`,
        });
      }

      // Check if unit can perform a terraform action (Terraform mission)
      for (const tfOpt of terraformActionOptions(sp, unitId)) {
        let tfDesc = `Terraform ${gdStr(tfOpt.objective_id)}`;
        if (gdBool(getOr(tfOpt, 'is_flip', false))) tfDesc = `Flip ${gdStr(tfOpt.objective_id)} (opponent's terraform)`;
        actions.push({
          type: 'PERFORM_TERRAFORM_ACTION',
          actor_unit_id: unitId,
          objective_id: tfOpt.objective_id,
          is_flip: getOr(tfOpt, 'is_flip', false),
          description: `${metaName(unit, unitId)}: ${tfDesc}`,
        });
      }
    }
  }

  // GODOT DEFECT MISSION-CARDS fixed: the mission cards' actions, one offer per target (Godot offered them to nobody but
  // the player with a shooter selected, and paid the cards without them). 16.01 does not ask for a gun.
  if (publishedMissions(sp.state) && L.active_shooter_id === '') {
    for (const [unitId, unit] of units) {
      if (sp.shootingActorFor(unitId) !== unitId || arrOf(L.units_that_shot).includes(unitId) || sp.attachedGroupHasShot(unitId)) continue;
      for (const s of startable11eActions(sp, unitId)) {
        for (const t of arrOf(s.targets) as Dict[]) {
          actions.push({
            type: 'START_ACTION',
            actor_unit_id: unitId,
            payload: { action_id: s.id, target_id: t.id, action_name: s.name, vp_value: t.vp_value, vp_later: t.vp_later, on_track: t.on_track },
            description: `${displayName(unit, unitId)}: ${gdStr(s.name)} \u2014 ${gdStr(t.label)}`,
          });
        }
      }
    }
  }

  // Always can end phase
  actions.push({ type: 'END_SHOOTING', description: 'End Shooting Phase' });
  return actions;
}

/** get_phase_shooting_summary's per-target bucket. */
export interface ShootingSummaryBucket {
  target_unit_id: string;
  target_unit_name: unknown;
  hits: number;
  total_attacks: number;
  wounds: number;
  saves_failed: number;
  casualties: number;
  shooters: unknown[];
}

/** get_phase_shooting_summary's result. */
export interface ShootingSummary {
  by_target: { [targetUnitId: string]: ShootingSummaryBucket };
  totals: { hits: number; total_attacks: number; wounds: number; saves_failed: number; casualties: number };
  shooters_count: number;
  targets_count: number;
  weapon_entries: number;
  raw_entries: Dict[];
}

/** get_phase_shooting_summary (ShootingPhase.gd:6009-6055): T5-UX9 phase_shooting_log per target unit. */
export function phaseShootingSummary(sp: ShootingPhase): ShootingSummary {
  const log = arrOf(sp.L.phase_shooting_log) as Dict[];
  const byTarget: { [id: string]: ShootingSummaryBucket } = {};
  const totals = { hits: 0, total_attacks: 0, wounds: 0, saves_failed: 0, casualties: 0 };
  const shooterSet: { [id: string]: boolean } = {};
  for (const entry of log) {
    const tid = getOr<unknown>(entry, 'target_unit_id', '');
    if (tid === '') continue;
    const key = gdStr(tid);
    if (!hasKey(byTarget, key)) {
      byTarget[key] = {
        target_unit_id: key,
        target_unit_name: getOr(entry, 'target_unit_name', tid),
        hits: 0,
        total_attacks: 0,
        wounds: 0,
        saves_failed: 0,
        casualties: 0,
        shooters: [],
      };
    }
    const bucket = byTarget[key];
    bucket.hits += gdInt(getOr(entry, 'hits', 0));
    bucket.total_attacks += gdInt(getOr(entry, 'total_attacks', 0));
    bucket.wounds += gdInt(getOr(entry, 'wounds', 0));
    bucket.saves_failed += gdInt(getOr(entry, 'saves_failed', 0));
    bucket.casualties += gdInt(getOr(entry, 'casualties', 0));
    const sname = getOr<unknown>(entry, 'shooter_unit_name', '');
    if (sname !== '' && !bucket.shooters.includes(sname)) bucket.shooters.push(sname);

    totals.hits += gdInt(getOr(entry, 'hits', 0));
    totals.total_attacks += gdInt(getOr(entry, 'total_attacks', 0));
    totals.wounds += gdInt(getOr(entry, 'wounds', 0));
    totals.saves_failed += gdInt(getOr(entry, 'saves_failed', 0));
    totals.casualties += gdInt(getOr(entry, 'casualties', 0));

    const sid = getOr<unknown>(entry, 'shooter_unit_id', '');
    if (sid !== '') shooterSet[gdStr(sid)] = true;
  }
  return {
    by_target: byTarget,
    totals,
    shooters_count: Object.keys(shooterSet).length,
    targets_count: Object.keys(byTarget).length,
    weapon_entries: log.length,
    raw_entries: cloneStructured(log),
  };
}

/** get_current_shooting_state (ShootingPhase.gd:6435): the members by reference, like Godot. */
export function currentShootingState(sp: ShootingPhase): Dict {
  const L = sp.L;
  return {
    active_shooter_id: L.active_shooter_id,
    pending_assignments: L.pending_assignments,
    confirmed_assignments: L.confirmed_assignments,
    units_that_shot: L.units_that_shot,
    eligible_targets: {}, // Will be populated when targets are queried
  };
}

/** BasePhase._t09_unit_flag (BasePhase.gd:355): flags[flag] truthy (false for a missing unit / non-dict flags). */
function t09UnitFlag(sp: ShootingPhase, unitId: string, flag: string): boolean {
  const flags = getOr<unknown>(sp.getUnit(unitId), 'flags', {});
  if (!isDict(flags)) return false;
  return gdBool(getOr(flags, flag, false));
}

/** BasePhase._t09_is_active_players (BasePhase.gd:362). */
function t09IsActivePlayers(sp: ShootingPhase, unitId: string): boolean {
  const unit = sp.getUnit(unitId);
  return Object.keys(unit).length > 0 && gdInt(getOr(unit, 'owner', 0)) === sp.currentPlayer();
}

/**
 * has_unit_acted_this_phase (ShootingPhase.gd:6097, T09): flags.has_shot on one
 * of the active player's units (Overwatch sets has_shot on the opponent's).
 */
export function hasUnitActedThisPhase(sp: ShootingPhase, unitId: string): boolean {
  return t09IsActivePlayers(sp, unitId) && t09UnitFlag(sp, unitId, 'has_shot');
}

/**
 * validate_loaded_state (ShootingPhase.gd:6461-6483): clears an invalid
 * active_shooter_id (a member write, like Godot) and reports consistency.
 */
export function validateLoadedState(sp: ShootingPhase): boolean {
  const L = sp.L;
  // Check if active shooter is valid
  if (L.active_shooter_id !== '') {
    const shooter = sp.getUnit(L.active_shooter_id);
    if (Object.keys(shooter).length === 0) {
      sp.debug(`WARNING: Invalid active shooter after load: ${L.active_shooter_id}`);
      L.active_shooter_id = '';
      return false;
    }
    if (!sp.canUnitShoot(shooter)) {
      sp.debug(`WARNING: Active shooter cannot shoot after load: ${L.active_shooter_id}`);
      L.active_shooter_id = '';
      return false;
    }
  }
  // Validate assignments reference valid units and weapons
  for (const assignment of arrOf(L.pending_assignments)) {
    // GODOT DEFECT (copied): `assignment.target_unit_id` on a Dictionary without
    // the key is a Godot runtime error; here it reads as "" (a missing unit).
    const tid = gdStr(dictOf(assignment).target_unit_id ?? '');
    const target = sp.getUnit(tid);
    if (Object.keys(target).length === 0) {
      sp.debug(`WARNING: Invalid target in assignments: ${tid}`);
      return false;
    }
  }
  return true;
}
