// Core turn end (checklist 2.16): the End of Turn hooks Godot's PhaseManager
// registers itself (PhaseManager.gd:70-71, 557-645), the flag-reset diffs of
// ScoringPhase (ScoringPhase.gd:823-954), the end-of-Round-3 reserves
// destruction (:955-1040), and the ONE winner function
// (ScoringPhase._determine_winner == PhaseManager._determine_vp_winner ==
// MissionManager.get_vp_summary totals; Main._determine_vp_winner is not ported).

import type { Change } from '../../core/diff.ts';
import type { EngineContext, State, TurnEndingHook } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { UnitStatus } from '../../state/schema.ts';
import { enforceCoherency11e, oneGroup } from '../../rules/coherency.ts';
import { checkBodyguardDestroyed } from '../../rules/attachments.ts';
import { recordUnitDestroyed } from '../../missions/kills.ts';
import { checkAndReportUnitDestroyedTx } from '../../missions/secondary/events.ts';
import { completeActions11e } from '../../missions/primary/index.ts';
import { godotDefect } from '../../engine/defects.ts';

type Dict = { [key: string]: any };

const units = (state: State): Dict => (state.units ?? {}) as Dict;
const flagsOf = (u: Dict): Dict => (u.flags !== null && typeof u.flags === 'object' && !Array.isArray(u.flags) ? u.flags : {});

/**
 * Published leader text: when the bodyguard is destroyed its leaders become separate units. So a leader whose bodyguard was just removed for coherency (03.03) is one too.
 * GODOT DEFECT LEADER-LEFT-BEHIND: Godot leaves it attached to the dead unit, so it cannot be picked to move, charge or fight again.
 */
export function freeLeaders(ctx: EngineContext, state: State, unitIds: readonly string[], batch: string, tx: Tx): Change[] {
  // GODOT DEFECT LEADER-LEFT-BEHIND
  if (godotDefect(ctx, 'LEADER-LEFT-BEHIND')) return [];
  return unitIds.flatMap((id) => {
    const { diffs } = checkBodyguardDestroyed({ ctx, state }, id);
    if (diffs.length > 0) tx.apply(batch, diffs);
    return diffs;
  });
}

/** PhaseManager._enforce_coherency_11e (ISS-042): auto-remove the most isolated offenders, no on-death triggers. */
export function enforceCoherencyHook(ctx: EngineContext, state: State, _player: number, tx: Tx): void {
  const r = enforceCoherency11e(units(state), oneGroup(state));
  // Godot applies one batch per removal; the net state is the same.
  tx.apply('turn_ending_hook', r.diffs);
  for (const u of r.removed) {
    ctx.logger.info(`[PhaseManager] ISS-042: ${u.unit_id} out of coherency at End of Turn — removed ${JSON.stringify(u.removed)} (destroyed, no on-death triggers per 03.03)`);
  }
  freeLeaders(ctx, state, r.removed.map((u) => u.unit_id), 'turn_ending_hook', tx);
}

/**
 * The two End of Turn hooks PhaseManager._ready registers (in this order, both
 * non-mission rules): coherency enforcement, then 16.01 action completion.
 * Put them in ctx.turnEndingHooks (replay/engine-context.ts does).
 */
export const CORE_TURN_ENDING_HOOKS: readonly TurnEndingHook[] = Object.freeze([
  { name: '_enforce_coherency_11e', missionRule: false, run: (ctx: EngineContext, state: State, player: number, tx: Tx) => enforceCoherencyHook(ctx, state, player, tx) },
  { name: '_complete_actions_11e', missionRule: false, run: (ctx: EngineContext, state: State, player: number, tx: Tx) => void completeActions11e(ctx, state, tx, player) },
]);

/** ScoringPhase._create_flag_reset_changes: flags_to_reset of the player whose turn starts (embarked units skipped). */
export const FLAGS_TO_RESET: readonly string[] = [
  'moved', 'advanced', 'fell_back', 'remained_stationary',
  'cannot_shoot', 'cannot_charge', 'cannot_move',
  'has_shot', 'has_fought', 'charged_this_turn', 'fights_first',
  'has_been_charged', 'move_cap_inches',
  'is_engaged', 'fight_priority',
  'burned_objective',
  'performed_ritual',
  'performed_terraform',
  'turbo_boosted', 'effect_advance_and_shoot',
  'da_jump_used_this_turn', 'awaiting_da_jump_placement',
  'heroic_intervention',
  'cannot_start_action',
];

export function flagResetChanges(ctx: EngineContext, state: State, player: number): Change[] {
  const out: Change[] = [];
  const all = units(state);
  let resetCount = 0;
  for (const unitId of Object.keys(all)) {
    const unit = all[unitId];
    if ((unit.owner ?? 0) != player) continue;
    if (unit.embarked_in !== null && unit.embarked_in !== undefined) continue;
    const flags = flagsOf(unit);
    if (Object.keys(flags).length === 0) continue;
    const reset: string[] = [];
    for (const flag of FLAGS_TO_RESET) {
      if (Object.hasOwn(flags, flag)) {
        out.push({ op: 'remove', path: `units.${unitId}.flags.${flag}` });
        reset.push(flag);
      }
    }
    if (reset.length > 0) {
      resetCount += 1;
      ctx.logger.info(`ScoringPhase:   Reset flags for ${String(unit.meta?.name ?? unitId)}: ${JSON.stringify(reset)}`);
    }
  }
  ctx.logger.info(resetCount > 0 ? `ScoringPhase: Resetting flags for ${resetCount} units owned by player ${player}` : `ScoringPhase: No flags to reset for player ${player} units`);
  return out;
}

/** ScoringPhase.ENDED_TURN_FLAGS: "this turn" charge/fight flags cleared for the player whose turn ENDED (embarked included). */
export const ENDED_TURN_FLAGS: readonly string[] = ['charged_this_turn', 'fights_first', 'heroic_intervention', 'has_been_charged', 'has_fought'];

export function endedTurnFlagResetChanges(ctx: EngineContext, state: State, player: number): Change[] {
  const out: Change[] = [];
  const all = units(state);
  for (const unitId of Object.keys(all)) {
    const unit = all[unitId];
    if (Math.trunc(Number(unit.owner ?? 0)) !== player) continue;
    const flags = flagsOf(unit);
    if (Object.keys(flags).length === 0) continue;
    const cleared: string[] = [];
    for (const flag of ENDED_TURN_FLAGS) {
      if (Object.hasOwn(flags, flag)) {
        out.push({ op: 'remove', path: `units.${unitId}.flags.${flag}` });
        cleared.push(flag);
      }
    }
    if (cleared.length > 0) ctx.logger.info(`ScoringPhase:   End of P${player}'s turn — cleared ${JSON.stringify(cleared)} on ${unitId}`);
  }
  return out;
}

/** ScoringPhase._create_disembark_marker_reset_changes: every unit's disembark markers. */
export function disembarkMarkerResetChanges(ctx: EngineContext, state: State): Change[] {
  const out: Change[] = [];
  const all = units(state);
  for (const unitId of Object.keys(all)) {
    const unit = all[unitId];
    if (truthyGd(unit.disembarked_this_phase)) {
      out.push({ op: 'set', path: `units.${unitId}.disembarked_this_phase`, value: false });
      ctx.logger.info(`ScoringPhase:   End of turn — ${unitId} may embark again (disembark marker cleared)`);
    }
    if (Object.hasOwn(flagsOf(unit), 'disembarked_this_turn')) out.push({ op: 'remove', path: `units.${unitId}.flags.disembarked_this_turn` });
  }
  return out;
}

function truthyGd(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === '') return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object') return Object.keys(v as object).length > 0;
  return true;
}

/**
 * ScoringPhase._destroy_remaining_reserves (P1-37, end of Round 3): units still
 * IN_RESERVES (not repositioned, 20.04) and units embarked in them are marked
 * dead. Returns the alive=false diffs (the END_SCORING result); the mission
 * reports are made now, as Godot makes them inside the call.
 */
export function destroyRemainingReserves(ctx: EngineContext, state: State, tx: Tx): Change[] {
  const changes: Change[] = [];
  const all = units(state);
  const ids: string[] = [];
  for (const unitId of Object.keys(all)) {
    const unit = all[unitId];
    if ((unit.status ?? -1) == UnitStatus.IN_RESERVES) {
      if (truthyGd(flagsOf(unit).repositioned_to_reserves ?? false)) continue;
      ids.push(unitId);
    }
  }
  for (const unitId of Object.keys(all)) {
    const e = all[unitId].embarked_in;
    if (e !== null && e !== undefined && ids.includes(String(e)) && !ids.includes(unitId)) ids.push(unitId);
  }
  const names: { [p: number]: string[] } = { 1: [], 2: [] };
  for (const unitId of ids) {
    const unit = all[unitId];
    const owner = Math.trunc(Number(unit.owner ?? 0));
    const unitName = String(unit.meta?.name ?? unitId);
    ctx.logger.info(`ScoringPhase: P1-37 — Destroying reserves unit '${unitName}' (player ${owner}) — not arrived by end of Round 3`);
    const models = (unit.models ?? []) as Dict[];
    const dead: Change[] = [];
    for (let i = 0; i < models.length; i++) {
      if (truthyGd(models[i].alive ?? true)) dead.push({ op: 'set', path: `units.${unitId}.models.${i}.alive`, value: false });
    }
    (names[owner] ??= []).push(unitName);
    // GODOT DEFECT Y1-1: the alive=false diffs are only returned (applied with
    // the END_SCORING result), so SecondaryMissionManager.check_and_report_unit_destroyed
    // still sees every model alive here and records nothing: kill-based
    // secondaries never count reserves destroyed at the end of Round 3.
    // Fixed (20.04: these units ARE destroyed): the diffs are applied now, before the report, so the
    // SMM records the unit (units_destroyed_this_turn) as Godot records any other destroyed unit.
    if (godotDefect(ctx, 'Y1-1')) changes.push(...dead);
    else tx.apply('mid_action', dead); // GODOT DEFECT Y1-1 fixed
    checkAndReportUnitDestroyedTx(ctx, state, tx, unitId);
    const destroyedBy = owner === 1 ? 2 : 1;
    tx.apply('mid_action', recordUnitDestroyed(state, destroyedBy));
  }
  const total = (names[1]?.length ?? 0) + (names[2]?.length ?? 0);
  ctx.logger.info(total > 0 ? `ScoringPhase: P1-37 — Total ${total} reserves unit(s) destroyed at end of Round 3` : 'ScoringPhase: P1-37 — No reserves units remaining at end of Round 3');
  return changes;
}

export { determineVpWinner } from '../../missions/hooks.ts';
