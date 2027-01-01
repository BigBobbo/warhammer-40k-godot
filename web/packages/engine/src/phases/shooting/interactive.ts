// ShootingPhase.gd's interactive (player) resolution path, 11th edition:
// ASSIGN_TARGET / CLEAR_* / CONFIRM_TARGETS (1497-1836), RESOLVE_SHOOTING
// (1837-2148), RESOLVE_WEAPON_SEQUENCE / _resolve_next_weapon /
// _finish_weapon_resolution (3823-4405), the staged hit/wound pauses with
// Command Re-roll (4413-4786), APPLY_SAVES (7054-7794) and the engine's
// ALLOCATE_SAVES variant (the defender's dice rolled by the engine instead
// of the UI overlay, port-inventory §6 N19), CONTINUE_SEQUENCE (7801-7893),
// COMPLETE_SHOOTING_FOR_UNIT (6711-6813), CANCEL_WEAPON_ORDER (1165-1219).
//
// Functions take the dispatch's ShootingPhase (`sp`); its members are sp.L.
// Differences from Godot, on purpose:
//   * FAST ROLL's call_deferred("_auto_continue_next_weapon") (4316, 7621) is
//     an explicit continuation: the result carries
//     `continuation: {type: 'CONTINUE_SEQUENCE'}` and the caller dispatches it
//     (the engine has no frames; port-inventory §6 N14).
//   * The staged pause payloads are also written to phase_state.attack.pending
//     (src/attack/pause.ts) so a save mid-attack keeps them.
//   * The 10e save summaries (per-wound WoundAllocationOverlay, apply_save_damage)
//     are not ported (plan §10.1): an APPLY_SAVES summary without
//     is_allocation_11e raises UnportedRuleError.
//   * NetworkManager.is_networked() is ctx.seats.networked.

import { expandGunCopies, gunOf, gunsLeft } from '../../rules/gun-copies.ts';
import { emitVerboseCombatLog } from './combat-log.ts';
import { gameLogEntry } from '../../core/game-log.ts';
import type { Change } from '../../core/diff.ts';
import type { Action, ProcessResult, Validation } from '../../core/registry.ts';
import { str as gdStr, gdFormat } from '../../compat/format.ts';
import { godotDefectOn } from '../../engine/defects.ts';
import { getWeaponProfile } from '../../weapons/catalog.ts';
import { weaponDataHasExtraAttacks } from '../../weapons/keywords.ts';
import { generateWeaponId } from '../../data/loadout/stamping.ts';
import { getShootingType } from '../../rules/shootingtypes/index.ts';
import { modelsOnAnotherProfile, validateShoot } from '../../validate/shoot.ts';
import { resolveShootHits, resolveShootUntilWounds, resolveShootWounds } from '../../attack/ranged.ts';
import { rerollHitDie, rerollWoundDie, stagedDieAlreadyRerolled } from '../../attack/reroll.ts';
import { pauseAfterHits, pauseAfterWounds } from '../../attack/pause.ts';
import type { AttackPending } from '../../attack/pause.ts';
import { resolveHazardousCheck } from '../../damage/hazardous.ts';
import { normalizeAllocation11eDice } from '../../damage/allocation-11e.ts';
import { resolveAllocateSaves } from '../../damage/allocate-saves.ts';
import type { AllocateSavesPayload } from '../../damage/allocate-saves.ts';
import { checkBodyguardDestroyed } from '../../rules/attachments.ts';
import { executeCommandReroll, isCommandRerollAvailable } from '../../stratagems/core/shooting-command.ts';
import { canUseStratagem } from '../../stratagems/validate.ts';
import { useStratagem } from '../../stratagems/use.ts';
import { FLAG_COUNTS_AS_10 } from '../../effects/vocabulary.ts';
import { findFactionStratagemByName, usageCount } from '../../stratagems/registry.ts';
import { loadRng, saveRng } from '../base.ts';
import { unported } from '../unported.ts';
import { bigBoomsMortalWounds, bigBoomsOnAssignment } from '../../codex/orks/phases/shooting.ts';
import { consumeWindowDiffs, openStratagemWindows } from '../../engine/windows/index.ts';
import { applySetDiffsToBoard, createResult, unitsWorkBoard } from './phase.ts';
import type { Dict, ShootingPhase } from './phase.ts';
import { cloneStructured } from '../../core/structured-clone.ts';
import { godotDefect } from '../../engine/defects.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOf = (v: unknown): Dict => (isDict(v) ? v : {});
const arrOf = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const truthy = (v: unknown): boolean => v !== null && v !== undefined && v !== false && v !== 0 && v !== '';
const dup = <T>(v: T): T => cloneStructured(v);
const hasKey = (o: unknown, k: string): boolean => isDict(o) && Object.prototype.hasOwnProperty.call(o, k);
const gdInt = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
};
const payloadOf = (a: Dict): Dict => dictOf(a.payload);

/** RulesEngine.get_weapon_profile(weapon_id) (no board). */
// GODOT DEFECT Y4-15 (copied): with no board the datasheet weapon is not found, so the staged pause / sequence names
// show the weapon id. Fixed (switch off): read the profile off the live board (the datasheet name).
function weaponProfile(sp: ShootingPhase, weaponId: string): Dict {
  return dictOf(getWeaponProfile(weaponId, godotDefect(sp.ctx, 'Y4-15') ? {} : sp.state, sp.env.tables));
}

function weaponName(sp: ShootingPhase, weaponId: string): string {
  return gdStr(weaponProfile(sp, weaponId).name ?? weaponId);
}

/** RulesEngine.get_weapon_profile(weapon_id).name with no board: the live GameState (an enhancement's weapon, e.g. Da Krunch, is on the unit). */
function liveWeaponName(sp: ShootingPhase, weaponId: string): string {
  return gdStr(dictOf(getWeaponProfile(weaponId, sp.state, sp.env.tables)).name ?? weaponId);
}

function unitMetaName(sp: ShootingPhase, unitId: string): string {
  return gdStr(dictOf(sp.getUnit(unitId).meta).name ?? unitId);
}

/** The staged pause payload in phase_state.attack.pending (null clears it). */
function setAttackPause(sp: ShootingPhase, pending: AttackPending | null): void {
  sp.applyNow([{ op: 'set', path: 'phase_state.attack', value: { pending: pending === null ? null : dup(pending) } }], 'phase_local');
}

// ── assignment (ShootingPhase.gd:814-935, 1497-1603) ───────────────────

/** _validate_assign_target (ShootingPhase.gd:814): the 11e shooting-type gate, then RulesEngine.validate_shoot. */
export function validateAssignTarget(sp: ShootingPhase, action: Action): Validation {
  const L = sp.L;
  const p = payloadOf(action);
  const weaponId = gdStr(p.weapon_id ?? '');
  const targetUnitId = gdStr(p.target_unit_id ?? '');
  const modelIds = arrOf(p.model_ids);
  if (L.active_shooter_id === '') return { valid: false, errors: ['No shooter selected'] };
  if (weaponId === '' || targetUnitId === '') return { valid: false, errors: ['Missing weapon_id or target_unit_id'] };
  const shooter = sp.getUnit(L.active_shooter_id);
  if (L.active_shooting_type !== '') {
    const st = getShootingType(L.active_shooting_type);
    if (st !== null) {
      const wprofile = dictOf(getWeaponProfile(weaponId, sp.state, sp.env.tables));
      const w = st.weaponAllowed(wprofile, shooter, sp.state, sp.targeting);
      if (!w.allowed) return { valid: false, errors: [w.reason] };
      const t = st.targetAllowed(L.active_shooter_id, targetUnitId, wprofile, sp.state, sp.targeting);
      if (!t.allowed) return { valid: false, errors: [t.reason] };
    }
  }
  // (MA-25 pistol exclusivity: 10e only, edition < 11.)
  // GODOT DEFECT GUN-TWICE (copied): two profiles of one gun may both be named. Fixed (04.01.03): one profile of a gun per model.
  if (modelIds.length > 0 && !godotDefectOn(sp.state, 'GUN-TWICE') && modelsOnAnotherProfile(L.pending_assignments as Dict[], weaponId, modelIds, L.active_shooter_id, sp.state).length === modelIds.length) {
    return { valid: false, errors: ['Another profile of this weapon is already assigned — a weapon fires one profile (clear it first)'] };
  }
  const shootAction = { type: 'SHOOT', actor_unit_id: L.active_shooter_id, payload: { assignments: [{ weapon_id: weaponId, target_unit_id: targetUnitId, model_ids: modelIds }] } };
  return validateShoot(shootAction, sp.state, sp.targeting);
}

/** _validate_confirm_targets (ShootingPhase.gd:899): the same 11e gate over every pending assignment. */
export function validateConfirmTargets(sp: ShootingPhase): Validation {
  const L = sp.L;
  if (L.pending_assignments.length === 0) return { valid: false, errors: ['No targets assigned'] };
  const shooter = sp.getUnit(L.active_shooter_id);
  if (L.active_shooting_type !== '') {
    const st = getShootingType(L.active_shooting_type);
    if (st !== null) {
      for (const a of L.pending_assignments as Dict[]) {
        const wprofile = dictOf(getWeaponProfile(gdStr(a.weapon_id ?? ''), sp.state, sp.env.tables));
        const w = st.weaponAllowed(wprofile, shooter, sp.state, sp.targeting);
        if (!w.allowed) return { valid: false, errors: [w.reason] };
        const t = st.targetAllowed(L.active_shooter_id, gdStr(a.target_unit_id ?? ''), wprofile, sp.state, sp.targeting);
        if (!t.allowed) return { valid: false, errors: [t.reason] };
      }
      return { valid: true, errors: [] };
    }
  }
  // 10e legacy engagement check: unreachable at 11e (active_shooting_type is set by every 11e selection).
  return { valid: true, errors: [] };
}

/**
 * The ids of the (weapon, target) assignment after this ASSIGN_TARGET, one per gun; null when none of the models has a
 * second copy. A gun aimed anywhere else (this weapon at another target, another profile of it) is not free.
 */
function assignGunCopies(sp: ShootingPhase, shooterId: string, weaponId: string, targetId: string, modelIds: readonly string[], counted: boolean): string[] | null {
  const left = new Map(modelIds.map((m) => [m, gunsLeft(sp.state, shooterId, m, weaponId)]));
  if ([...left.values()].every((n) => n <= 1)) return null;
  const gun = gunOf(weaponId, sp.state);
  const here = (a: Dict): boolean => a.weapon_id === weaponId && a.target_unit_id === targetId;
  const pending = L_pending(sp);
  const before = pending.filter(here).flatMap((a) => arrOf(a.model_ids).map(gdStr));
  const elsewhere = pending.filter((a) => !here(a) && gunOf(gdStr(a.weapon_id ?? ''), sp.state) === gun).flatMap((a) => arrOf(a.model_ids).map(gdStr));
  const count = (ids: readonly string[], m: string): number => ids.filter((x) => x === m).length;
  return [...new Set([...before, ...modelIds])].flatMap((m) => {
    const free = Math.max(0, gunsLeft(sp.state, shooterId, m, weaponId) - count(elsewhere, m));
    const asked = !left.has(m) ? 0 : counted ? count(modelIds, m) : free;
    return Array<string>(Math.min(free, count(before, m) + asked)).fill(m);
  });
}
const L_pending = (sp: ShootingPhase): Dict[] => sp.L.pending_assignments as Dict[];

/** _process_assign_target (ShootingPhase.gd:1497). */
export function processAssignTarget(sp: ShootingPhase, action: Action): ProcessResult {
  const L = sp.L;
  const p = payloadOf(action);
  const weaponId = gdStr(p.weapon_id ?? '');
  const targetUnitId = gdStr(p.target_unit_id ?? '');
  const modelIds = arrOf(p.model_ids);
  const already: unknown[] = [];
  for (const a of L.pending_assignments as Dict[]) {
    if ((a.weapon_id ?? '') === weaponId && (a.target_unit_id ?? '') !== targetUnitId) {
      for (const mid of arrOf(a.model_ids)) if (!already.includes(mid)) already.push(mid);
    }
  }
  // GODOT DEFECT GUN-TWICE (copied): two profiles of one gun may both be named. Fixed (04.01.03): one profile of a gun per model.
  if (!godotDefectOn(sp.state, 'GUN-TWICE')) already.push(...modelsOnAnotherProfile(L.pending_assignments as Dict[], weaponId, modelIds, L.active_shooter_id, sp.state));
  let filtered = modelIds.filter((mid) => !already.includes(mid));
  let existingIndex = -1;
  for (let i = 0; i < L.pending_assignments.length; i++) {
    const a = L.pending_assignments[i] as Dict;
    if ((a.weapon_id ?? '') === weaponId && (a.target_unit_id ?? '') === targetUnitId) {
      existingIndex = i;
      break;
    }
  }
  // GODOT DEFECT GUN-COPIES (copied): one gun of a kind per model. Fixed (04.01 / 04.02): each copy is selected and aimed
  // on its own, so the pending ids list one per gun: `counted` payloads say how many, others mean every free copy.
  const guns = godotDefectOn(sp.state, 'GUN-COPIES') ? null : assignGunCopies(sp, L.active_shooter_id, weaponId, targetUnitId, modelIds.map(gdStr), truthy(p.counted ?? false));
  if (guns !== null) filtered = guns;
  if (existingIndex >= 0) {
    const existing = L.pending_assignments[existingIndex] as Dict;
    const combined = [...arrOf(existing.model_ids)];
    if (guns === null) for (const mid of filtered) if (!combined.includes(mid)) combined.push(mid);
    existing.model_ids = guns ?? combined;
    if (guns !== null) existing.counted = true;
    if (hasKey(p, 'lethal_hits_choice')) existing.lethal_hits_choice = gdStr(p.lethal_hits_choice ?? '');
    if (hasKey(p, 'devastating_wounds_choice')) existing.devastating_wounds_choice = gdStr(p.devastating_wounds_choice ?? '');
  } else {
    L.pending_assignments.push({
      weapon_id: weaponId,
      target_unit_id: targetUnitId,
      model_ids: filtered,
      ...(guns !== null ? { counted: true } : {}),
      lethal_hits_choice: gdStr(p.lethal_hits_choice ?? ''),
      devastating_wounds_choice: gdStr(p.devastating_wounds_choice ?? ''),
    });
  }
  sp.log(`Assigned ${weaponId} × ${filtered.length} to target ${targetUnitId}`);
  // Issue #386 Big Booms (Ork supa-kannon): Ork one-off.
  // UnitAbilityManager.roll_big_booms_concussive_wave (ShootingPhase.gd:1553-1574): codex/orks/phases/shooting.ts.
  const bb = bigBoomsOnAssignment({ ctx: sp.ctx, state: sp.state }, action as Dict, L.active_shooter_id, weaponId, targetUnitId);
  for (const l of bb.log) sp.log(l);
  if (bb.pending !== null) L._big_booms_pending.push(bb.pending);
  return createResult(true, []);
}

/** _process_clear_assignment (ShootingPhase.gd:1579). */
export function processClearAssignment(sp: ShootingPhase, action: Action): ProcessResult {
  const L = sp.L;
  const p = payloadOf(action);
  const weaponId = gdStr(p.weapon_id ?? '');
  const targetUnitId = gdStr(p.target_unit_id ?? '');
  if (targetUnitId !== '') {
    L.pending_assignments = (L.pending_assignments as Dict[]).filter((a) => !(a.weapon_id === weaponId && a.target_unit_id === targetUnitId));
    sp.log(`Cleared assignment for ${weaponId} → ${targetUnitId}`);
  } else {
    L.pending_assignments = (L.pending_assignments as Dict[]).filter((a) => a.weapon_id !== weaponId);
    sp.log(`Cleared all assignments for ${weaponId}`);
  }
  return createResult(true, []);
}

/** _wo_stratagem_usage_mark (ShootingPhase.gd:1196). */
export function woStratagemUsageMark(sp: ShootingPhase): number[] {
  return [usageCount(sp.state, 1), usageCount(sp.state, 2)];
}

/** _process_confirm_targets (ShootingPhase.gd:1604). */
export function processConfirmTargets(sp: ShootingPhase, action: Action): ProcessResult {
  const L = sp.L;
  L._wo_declared_assignments = dup(L.pending_assignments);
  L._wo_usage_mark = woStratagemUsageMark(sp);
  L._wo_lock_reason = '';
  const merged = new Map<string, Dict>();
  for (const assignment of expandGunCopies(L.pending_assignments as Dict[], L.active_shooter_id, sp.state)) {
    const key = gdStr(assignment.weapon_id ?? '') + '_' + gdStr(assignment.target_unit_id ?? '');
    if (merged.has(key)) {
      const existing = merged.get(key)!;
      const ids = arrOf(existing.model_ids);
      for (const mid of arrOf(assignment.model_ids)) if (assignment.counted || !ids.includes(mid)) ids.push(mid);
      existing.model_ids = ids;
      if (hasKey(assignment, 'modifiers')) existing.modifiers = assignment.modifiers ?? {};
    } else merged.set(key, dup(assignment));
  }
  L.confirmed_assignments = [...merged.values()];
  L.pending_assignments = [];
  autoInjectExtraAttacksWeaponsShooting(sp);
  sp.emit('shooting_begun', { unit_id: L.active_shooter_id });
  sp.log('Confirmed targets, ready to resolve shooting');
  // Codex: Orks (11e) Unpredictable Genius (WP-O34): hook; Hop Splat pauses for a pick.
  const ug = sp.ork11eUgOnTargetsConfirmed(L.active_shooter_id, gdInt(payloadOf(action).rng_seed ?? -1), false);
  if (ug.applied) L._wo_lock_reason = 'Unpredictable Genius has already been rolled against these targets';
  const ugDiffs = [...(ug.diffs as Change[])];
  if (arrOf(ug.hop_splat_options).length > 0) {
    // OrkDetachments11e.hop_splat_window_entry (ShootingPhase.gd:1665-1669): pause for the pick; resume _ork11e_resume_after_hop_splat.
    const entry = sp.ctx.codex.first('hop_splat_window_entry', { ctx: sp.ctx, state: sp.state }, L.active_shooter_id, gdStr(ug.target ?? ''), arrOf(ug.hop_splat_options)) as Dict;
    const w = sp.w;
    if (openStratagemWindows(w, [entry as never], '_ork11e_resume_after_hop_splat', (entry.ctx ?? {}) as Dict)) return createResult(true, [...ugDiffs, ...consumeWindowDiffs(w)]);
    ugDiffs.push(...consumeWindowDiffs(w));
  }
  return sp.mergeFront(ugDiffs, confirmTargetsTail(sp));
}

/** _confirm_targets_tail (ShootingPhase.gd:1690). */
export function confirmTargetsTail(sp: ShootingPhase): ProcessResult {
  const L = sp.L;
  const reactive = sp.checkReactiveStratagems();
  if (truthy(reactive.has_opportunities)) {
    L.awaiting_reactive_stratagem = true;
    L.resolution_state = { phase: 'awaiting_reactive_stratagem', assignments: dup(L.confirmed_assignments) };
    sp.log('Opponent may use reactive stratagems...');
    sp.emit('reactive_stratagem_opportunity', { defending_player: reactive.defending_player, available_stratagems: reactive.available_stratagems, target_unit_ids: reactive.target_unit_ids });
    return createResult(true, [], 'Awaiting defender stratagem decision', {
      reactive_stratagem_opportunity: true,
      defending_player: reactive.defending_player,
      available_stratagems: reactive.available_stratagems,
      target_unit_ids: reactive.target_unit_ids,
    });
  }
  return continueAfterReactiveStratagems(sp);
}

/** _continue_after_reactive_stratagems (ShootingPhase.gd:1730). */
export function continueAfterReactiveStratagems(sp: ShootingPhase): ProcessResult {
  const L = sp.L;
  const unique = new Set<string>();
  for (const a of L.confirmed_assignments as Dict[]) unique.add(gdStr(a.weapon_id ?? ''));
  const weaponCount = unique.size;
  sp.debug(`ShootingPhase: Merged and confirmed ${L.confirmed_assignments.length} assignments with ${weaponCount} unique weapon types`);
  const showRollDialog = weaponCount >= 2 || (weaponCount === 1 && !sp.ctx.seats.networked);
  if (showRollDialog) {
    if (weaponCount >= 2) sp.log('Multiple weapon types detected - awaiting weapon order selection');
    else sp.log('Single weapon - awaiting step-by-step roll dialog');
    sp.emit('weapon_order_required', { assignments: dup(L.confirmed_assignments) });
    L.resolution_state = { phase: 'awaiting_weapon_order', assignments: dup(L.confirmed_assignments) };
    return createResult(true, [], 'Awaiting weapon order selection', { weapon_order_required: true, confirmed_assignments: dup(L.confirmed_assignments) });
  }
  // Single weapon type (networked): one-shot resolution.
  L.resolution_state = { current_assignment: 0, phase: 'ready', mode: '' };
  const initial = createResult(true, []);
  const rr = processResolveShooting(sp, {});
  if (rr.success) {
    (initial.changes as Change[]).push(...((rr.changes ?? []) as Change[]));
    initial.dice = rr.dice ?? [];
    initial.log_text = rr.log_text ?? '';
    if (hasKey(rr, 'save_data_list')) initial.save_data_list = rr.save_data_list ?? [];
    if (hasKey(rr, 'sequential_pause')) {
      initial.sequential_pause = rr.sequential_pause ?? false;
      initial.remaining_weapons = rr.remaining_weapons ?? [];
      initial.last_weapon_result = rr.last_weapon_result ?? {};
      initial.current_weapon_index = rr.current_weapon_index ?? 0;
      initial.total_weapons = rr.total_weapons ?? 1;
    }
  }
  return initial;
}

/** _auto_inject_extra_attacks_weapons_shooting (ShootingPhase.gd:5002). */
export function autoInjectExtraAttacksWeaponsShooting(sp: ShootingPhase): void {
  const L = sp.L;
  if (L.active_shooter_id === '') return;
  const unit = sp.getUnit(L.active_shooter_id);
  if (Object.keys(unit).length === 0) return;
  const ea = arrOf(dictOf(unit.meta).weapons).filter((w: Dict) => gdStr(w.type ?? '').toLowerCase() !== 'melee' && weaponDataHasExtraAttacks(w));
  if (ea.length === 0) return;
  const assigned = new Set((L.confirmed_assignments as Dict[]).map((a) => gdStr(a.weapon_id ?? '')));
  const defaultTarget = L.confirmed_assignments.length > 0 ? gdStr((L.confirmed_assignments[0] as Dict).target_unit_id ?? '') : '';
  for (const w of ea as Dict[]) {
    const name = gdStr(w.name ?? 'Unknown');
    const wid = generateWeaponId(name, gdStr(w.type ?? ''));
    if (assigned.has(wid)) {
      sp.debug(`[ShootingPhase] T3-3: Extra Attacks weapon '${name}' already assigned, skipping`);
      continue;
    }
    if (defaultTarget === '') {
      sp.debug(`[ShootingPhase] T3-3: No target available for Extra Attacks weapon '${name}'`);
      continue;
    }
    L.confirmed_assignments.push({ weapon_id: wid, target_unit_id: defaultTarget, model_ids: [] });
    sp.debug(`[ShootingPhase] T3-3: Auto-injected Extra Attacks weapon '${name}' → '${defaultTarget}'`);
  }
  sp.log(`T3-3: Extra Attacks weapons auto-included for ${L.active_shooter_id}`);
}

// ── weapon order cancel (ShootingPhase.gd:1165-1219) ──────────────────

/** weapon_order_cancel_block_reason (ShootingPhase.gd:1181). */
export function weaponOrderCancelBlockReason(sp: ShootingPhase): string {
  const L = sp.L;
  if (L._wo_lock_reason !== '') return L._wo_lock_reason;
  if (L._wo_declared_assignments.length === 0 || L._wo_usage_mark.length !== 2) return 'the declared targets were not recorded for this step';
  const now = woStratagemUsageMark(sp);
  const defender = sp.currentPlayer() === 1 ? 2 : 1;
  if (gdInt(now[defender - 1]) !== gdInt(L._wo_usage_mark[defender - 1])) return 'the opponent has already used a stratagem against these targets';
  if (now[0] !== gdInt(L._wo_usage_mark[0]) || now[1] !== gdInt(L._wo_usage_mark[1])) return 'a stratagem has been used since the targets were declared';
  return '';
}

export function validateCancelWeaponOrder(sp: ShootingPhase): Validation {
  if (sp.L.active_shooter_id === '') return { valid: false, errors: ['No active shooter'] };
  if (gdStr(dictOf(sp.L.resolution_state).phase ?? '') !== 'awaiting_weapon_order') return { valid: false, errors: ['There is no weapon order waiting to be cancelled'] };
  const reason = weaponOrderCancelBlockReason(sp);
  if (reason !== '') return { valid: false, errors: ['Targets are locked in: ' + reason] };
  return { valid: true, errors: [] };
}

/** _process_cancel_weapon_order (ShootingPhase.gd:1204). */
export function processCancelWeaponOrder(sp: ShootingPhase): ProcessResult {
  const L = sp.L;
  const shooter = L.active_shooter_id;
  L.pending_assignments = dup(L._wo_declared_assignments);
  L.confirmed_assignments = [];
  L.resolution_state = {};
  L._wo_declared_assignments = [];
  L._wo_usage_mark = [];
  L._wo_lock_reason = '';
  sp.log(`Weapon order cancelled — back to target selection with ${L.pending_assignments.length} assignment(s); nothing was rolled`);
  sp.emit('weapon_order_cancelled', { shooter_id: shooter });
  return createResult(true, [], '', { weapon_order_cancelled: true, pending_assignments: dup(L.pending_assignments) });
}

// ── RESOLVE_SHOOTING (ShootingPhase.gd:1837) ──────────────────────────

/** _extract hit/wound data blocks the way _process_resolve_shooting does (hit_roll/to_hit, auto_hit, wound_roll/to_wound). */
function hitWoundData(diceData: Dict[]): { hit: Dict; wound: Dict } {
  let hit: Dict = {};
  let wound: Dict = {};
  for (const db of diceData) {
    const c = db.context ?? '';
    if (c === 'hit_roll' || c === 'to_hit') hit = { rolls: db.rolls_raw ?? [], modified_rolls: db.rolls_modified ?? [], successes: db.successes ?? 0, total: arrOf(db.rolls_raw).length, rerolls: db.rerolls ?? [], threshold: db.threshold ?? '' };
    else if (c === 'auto_hit') hit = { rolls: [], modified_rolls: [], successes: db.successes ?? 0, total: db.total_attacks ?? 0, rerolls: [], threshold: 'auto', torrent: true };
    else if (c === 'wound_roll' || c === 'to_wound') wound = { rolls: db.rolls_raw ?? [], modified_rolls: db.rolls_modified ?? [], successes: db.successes ?? 0, total: arrOf(db.rolls_raw).length, threshold: db.threshold ?? '' };
  }
  return { hit, wound };
}

/** _process_resolve_shooting (ShootingPhase.gd:1837). */
export function processResolveShooting(sp: ShootingPhase, action: Dict): ProcessResult {
  const L = sp.L;
  const rs = L.resolution_state as Dict;
  let rsWeaponName = '';
  let rsTargetName = '';
  if (L.confirmed_assignments.length > 0) {
    const first = L.confirmed_assignments[0] as Dict;
    const wid = gdStr(first.weapon_id ?? '');
    rsWeaponName = weaponName(sp, wid);
    const tid = gdStr(first.target_unit_id ?? '');
    rsTargetName = gdStr(dictOf(dictOf(dictOf(sp.state.units)[tid]).meta).name ?? tid);
    // VERBOSE COMBAT LOG: the combat header before resolution (ShootingPhase.gd:1841-1852)
    const shooterName = gdStr(dictOf(dictOf(dictOf(sp.state.units)[L.active_shooter_id]).meta).name ?? L.active_shooter_id);
    gameLogEntry(sp.ctx, 'combat_header', `P${sp.currentPlayer()}: ${shooterName} shoots at ${rsTargetName} with ${liveWeaponName(sp, wid)}`);
  }
  const resolutionStart = { context: 'resolution_start', message: rsWeaponName !== '' ? `${rsWeaponName} → ${rsTargetName}` : 'Beginning attack resolution...' };
  sp.emit('dice_rolled', resolutionStart);
  const rsSeed = gdInt(payloadOf(action).rng_seed ?? -1);
  const shootAction = { type: 'SHOOT', actor_unit_id: L.active_shooter_id, payload: { assignments: L.confirmed_assignments, rng_seed: rsSeed, shooting_type: L.active_shooting_type } };
  const rng = sp.rngService(rsSeed);
  // GODOT DEFECT Y4-17: fixed, the non-staged RESOLVE_SHOOTING (no player pick) applies the auto single hit re-roll.
  const result = resolveShootUntilWounds(sp.env, shootAction, sp.state, rng, !godotDefect(sp.ctx, 'Y4-17'));
  if (!result.success) return createResult(false, [], result.log_text || 'Shooting failed');
  const oneShot = arrOf(result.one_shot_diffs) as Change[];
  const diceData: Dict[] = [resolutionStart, ...result.dice];
  for (const db of result.dice) {
    L.dice_log.push(db);
    sp.emit('dice_rolled', db);
  }
  sp.log(result.log_text || 'Attack rolls complete');
  emitVerboseCombatLog(sp.ctx, sp.state, diceData, [], 0, 'shooting_hits'); // ShootingPhase.gd:1901
  const { hit, wound } = hitWoundData(diceData);
  rs.last_weapon_dice_data = diceData;
  rs.last_weapon_hit_data = hit;
  rs.last_weapon_wound_data = wound;
  const resolveHits = gdInt(hit.successes ?? 0);
  if (resolveHits > 0 && L.confirmed_assignments.length > 0) {
    const tid = gdStr((L.confirmed_assignments[0] as Dict).target_unit_id ?? '');
    if (tid !== '') L._targets_hit_by_shooter[tid] = gdInt(L._targets_hit_by_shooter[tid] ?? 0) + resolveHits;
  }
  const saveDataList = result.save_data_list;
  if (saveDataList.length === 0) {
    const hazOnMiss: Change[] = [];
    const hws = arrOf(result.hazardous_weapons);
    if (hws.length > 0) {
      const hazRng = sp.rngService(rsSeed);
      for (const hw of hws) {
        const hr = resolveHazardousCheck({ ctx: sp.ctx, state: sp.state }, L.active_shooter_id, gdStr(hw.weapon_id ?? ''), gdInt(hw.models_that_fired ?? 0), sp.state, hazRng, sp.env.tables);
        if (hr.hazardous_triggered) hazOnMiss.push(...hr.diffs);
        for (const hd of hr.dice) {
          L.dice_log.push(hd);
          diceData.push(hd);
        }
        if (hr.log_text) sp.log(hr.log_text);
        logHazardToGameLog(sp, hr as unknown as Dict);
      }
    }
    const mode = gdStr(rs.mode ?? '');
    if (mode !== 'sequential' && L.active_shooter_id !== '') {
      let last: Dict = {};
      if (L.confirmed_assignments.length > 0) {
        const a = L.confirmed_assignments[0] as Dict;
        const wid = gdStr(a.weapon_id ?? '');
        const tid = gdStr(a.target_unit_id ?? '');
        const tunit = sp.getUnit(tid);
        const mh = dictOf(rs.last_weapon_hit_data);
        const mw = dictOf(rs.last_weapon_wound_data);
        const hits = gdInt(mh.successes ?? 0);
        const total = gdInt(mh.total ?? 0);
        const tm = dictOf(tunit.meta);
        last = { weapon_id: wid, weapon_name: weaponName(sp, wid), target_unit_id: tid, target_unit_name: tm.display_name ?? tm.name ?? tid, hits, wounds: 0, saves_failed: 0, casualties: 0, total_attacks: total, dice_rolls: diceData, hit_data: mh, wound_data: mw };
        if (hits > 0 && tid !== '') L._targets_hit_by_shooter[tid] = gdInt(L._targets_hit_by_shooter[tid] ?? 0) + hits;
        if (!hasKey(rs, 'completed_weapons')) rs.completed_weapons = [];
        rs.completed_weapons.push({ weapon_id: wid, target_unit_id: tid, target_unit_name: tm.display_name ?? tm.name ?? tid, wounds: 0, casualties: 0, hits, total_attacks: total, saves_failed: 0, dice_rolls: diceData, hit_data: mh, wound_data: mw });
      }
      // GODOT DEFECT (fixed here, Y4-14): Godot never sets resolution_state.phase =
      // "awaiting_confirmation" (the only reader is get_available_actions' "safety net for AI"
      // offer of COMPLETE_SHOOTING_FOR_UNIT, ShootingPhase.gd:6306), so at this pause nothing but
      // RESOLVE_SHOOTING (Y4-13) is offered and a driver without Godot's UI re-sends it, re-rolling.
      // Godot's UI leaves the pause through next_weapon_confirmation_required's dialog, whose
      // "Complete Shooting" dispatches COMPLETE_SHOOTING_FOR_UNIT (ShootingController.gd:3999):
      // marking the pause makes the engine offer exactly that. Not hashed (phase_state).
      rs.phase = 'awaiting_confirmation';
      sp.emit('next_weapon_confirmation_required', { remaining_weapons: [], current_index: 0, last_weapon_result: last });
      return createResult(true, [...hazOnMiss, ...oneShot], 'Single weapon missed - awaiting confirmation', {
        sequential_pause: true,
        remaining_weapons: [],
        last_weapon_result: last,
        current_weapon_index: 0,
        total_weapons: 1,
        dice: diceData,
      });
    }
    const shooterId = L.active_shooter_id;
    const changes: Change[] = [{ op: 'set', path: `units.${L.active_shooter_id}.flags.has_shot`, value: true }, sp.hiddenShotStamp(L.active_shooter_id), ...hazOnMiss, ...oneShot];
    L.units_that_shot.push(L.active_shooter_id);
    recordCompletedWeaponsToPhaseLog(sp, shooterId);
    L.active_shooter_id = '';
    L.confirmed_assignments = [];
    L.resolution_state = {};
    sp.emit('shooting_resolved', { shooter_id: shooterId, target_unit_id: '', casualties: 0 });
    return createResult(true, changes, 'No wounds caused', { dice: diceData });
  }
  L.pending_save_data = saveDataList;
  L.pending_hazardous_weapons = arrOf(result.hazardous_weapons);
  L.pending_one_shot_diffs = oneShot;
  stampSaveBroadcastId(saveDataList, generateSaveBroadcastId(sp));
  sp.emit('saves_required', { save_data_list: dup(saveDataList), decider: sp.defendingPlayerForSaveData(saveDataList) });
  sp.log('Awaiting defender to make saves...');
  return createResult(true, [], 'Awaiting save resolution', { dice: diceData, save_data_list: dup(saveDataList) });
}

/** _generate_save_broadcast_id (ShootingPhase.gd:4801): a per-phase counter instead of the static counter + wall clock. */
export function generateSaveBroadcastId(sp: ShootingPhase): string {
  const n = gdInt(sp.L._save_broadcast_counter ?? 0) + 1;
  sp.L._save_broadcast_counter = n;
  return `sbid-${n}`;
}

/** _stamp_save_broadcast_id (ShootingPhase.gd:4805). */
export function stampSaveBroadcastId(list: Dict[], id: string): void {
  for (const sd of list) if (gdStr(sd.save_broadcast_id ?? '') === '') sd.save_broadcast_id = id;
}

/** _log_hazard_to_game_log (ShootingPhase.gd:7905): GameEventLog entry (an event here). */
export function logHazardToGameLog(sp: ShootingPhase, haz: Dict): void {
  const line = gdStr(haz.game_log_text ?? '');
  if (line === '') return;
  const owner = gdInt(sp.getUnit(sp.L.active_shooter_id).owner ?? sp.currentPlayer());
  sp.emit('game_log_entry', { player: owner, text: line });
  sp.log(`[LV2-G1] Game Log: P${owner}: ${line}`);
}

// ── phase log (ShootingPhase.gd:5966-6081) ────────────────────────────

/** _record_completed_weapons_to_phase_log (ShootingPhase.gd:5966). */
export function recordCompletedWeaponsToPhaseLog(sp: ShootingPhase, shooterId: string): void {
  if (shooterId === '') return;
  const completed = arrOf(dictOf(sp.L.resolution_state).completed_weapons);
  if (completed.length === 0) return;
  const shooterName = unitMetaName(sp, shooterId);
  for (const e of completed as Dict[]) {
    const wid = gdStr(e.weapon_id ?? '');
    sp.L.phase_shooting_log.push({
      shooter_unit_id: shooterId,
      shooter_unit_name: shooterName,
      weapon_id: wid,
      weapon_name: weaponName(sp, wid),
      target_unit_id: e.target_unit_id ?? '',
      target_unit_name: e.target_unit_name ?? 'Unknown',
      hits: e.hits ?? 0,
      total_attacks: e.total_attacks ?? 0,
      wounds: e.wounds ?? 0,
      saves_failed: e.saves_failed ?? 0,
      casualties: e.casualties ?? 0,
      skipped_target_destroyed: e.skipped_target_destroyed ?? false,
    });
  }
}

/** _append_phase_shooting_entry (ShootingPhase.gd:5997). */
export function appendPhaseShootingEntry(sp: ShootingPhase, entry: Dict): void {
  sp.L.phase_shooting_log.push(entry);
}

/** _get_last_weapon_result (ShootingPhase.gd:6057). */
export function lastWeaponResult(sp: ShootingPhase): Dict {
  const completed = arrOf(dictOf(sp.L.resolution_state).completed_weapons);
  if (completed.length === 0) return {};
  const last = completed[completed.length - 1] as Dict;
  const wid = gdStr(last.weapon_id ?? '');
  return {
    weapon_id: last.weapon_id ?? '',
    weapon_name: weaponProfile(sp, wid).name ?? (last.weapon_id ?? 'Unknown'),
    target_unit_id: last.target_unit_id ?? '',
    target_unit_name: last.target_unit_name ?? 'Unknown',
    hits: last.hits ?? 0,
    wounds: last.wounds ?? 0,
    saves_failed: last.saves_failed ?? 0,
    casualties: last.casualties ?? 0,
    dice_rolls: last.dice_rolls ?? [],
    total_attacks: last.total_attacks ?? 0,
    hit_data: last.hit_data ?? {},
    wound_data: last.wound_data ?? {},
    skipped: last.skipped ?? false,
    skip_reason: last.skip_reason ?? '',
  };
}

// ── RESOLVE_WEAPON_SEQUENCE (ShootingPhase.gd:3823-4405) ─────────────

export function validateResolveWeaponSequence(sp: ShootingPhase, action: Action): Validation {
  if (arrOf(payloadOf(action).weapon_order).length === 0) return { valid: false, errors: ['Missing weapon_order in payload'] };
  if (sp.L.active_shooter_id === '') return { valid: false, errors: ['No active shooter'] };
  return { valid: true, errors: [] };
}

/** _process_resolve_weapon_sequence (ShootingPhase.gd:3823). */
export function processResolveWeaponSequence(sp: ShootingPhase, action: Action): ProcessResult {
  const L = sp.L;
  const p = payloadOf(action);
  const weaponOrder = arrOf(p.weapon_order);
  const fastRoll = truthy(p.fast_roll ?? false);
  const isReorder = truthy(p.is_reorder ?? false);
  const rs = L.resolution_state as Dict;
  if (isReorder && ['sequential', 'sequential_staged'].includes(gdStr(rs.mode ?? ''))) {
    const currentIndex = gdInt(rs.current_index ?? 0);
    const existing = arrOf(rs.weapon_order);
    rs.weapon_order = [...existing.slice(0, currentIndex), ...weaponOrder];
    rs.phase = 'ready';
    return resolveNextWeapon(sp);
  }
  L.confirmed_assignments = expandGunCopies(dup(weaponOrder) as Dict[], L.active_shooter_id, sp.state);
  if (fastRoll) {
    if (!sp.ctx.seats.networked) {
      sp.log('Fast rolling all weapons (sequential, no pauses)');
      L.resolution_state = { mode: 'sequential_staged', auto_continue: true, weapon_order: weaponOrder, current_index: 0, completed_weapons: [], awaiting_saves: false, stage: '' };
      return resolveNextWeapon(sp);
    }
    sp.log('Fast rolling all weapons');
    L.resolution_state = { mode: 'fast', weapon_order: weaponOrder, current_assignment: 0, current_index: 0, completed_weapons: [], awaiting_saves: false, phase: 'ready' };
    return processResolveShooting(sp, {});
  }
  const seqMode = sp.ctx.seats.networked ? 'sequential' : 'sequential_staged';
  sp.log(`Starting sequential weapon resolution (${seqMode})`);
  L.resolution_state = { mode: seqMode, weapon_order: weaponOrder, current_index: 0, completed_weapons: [], awaiting_saves: false, stage: '' };
  return resolveNextWeapon(sp);
}

function skippedEntry(sp: ShootingPhase, assignment: Dict): Dict {
  const wid = gdStr(assignment.weapon_id ?? '');
  const tid = gdStr(assignment.target_unit_id ?? '');
  const tname = unitMetaName(sp, tid);
  sp.log(`Skipped ${weaponName(sp, wid)} — target ${tname} destroyed`);
  return { weapon_id: wid, target_unit_id: tid, target_unit_name: tname, wounds: 0, casualties: 0, hits: 0, total_attacks: 0, saves_failed: 0, dice_rolls: [], hit_data: {}, wound_data: {}, skipped_target_destroyed: true };
}

/** The shooter is done: has_shot (+ the HIDDEN stamp when `stamp`), phase log, state cleared. */
function finishShooter(sp: ShootingPhase, changes: Change[], stamp: boolean, extraClear: boolean, casualties = 0): void {
  const L = sp.L;
  const shooterId = L.active_shooter_id;
  changes.push({ op: 'set', path: `units.${shooterId}.flags.has_shot`, value: true });
  if (stamp) changes.push(sp.hiddenShotStamp(shooterId));
  L.units_that_shot.push(shooterId);
  recordCompletedWeaponsToPhaseLog(sp, shooterId);
  L.active_shooter_id = '';
  L.confirmed_assignments = [];
  L.resolution_state = {};
  if (extraClear) {
    L.pending_save_data = [];
    L._targets_hit_by_shooter = {};
  }
  sp.emit('shooting_resolved', { shooter_id: shooterId, target_unit_id: '', casualties });
}

/** _resolve_next_weapon (ShootingPhase.gd:3947). */
export function resolveNextWeapon(sp: ShootingPhase): ProcessResult {
  const L = sp.L;
  const rs = L.resolution_state as Dict;
  let currentIndex = gdInt(rs.current_index ?? 0);
  const weaponOrder = arrOf(rs.weapon_order);
  if (currentIndex >= weaponOrder.length) {
    sp.log('All weapons resolved sequentially');
    const changes: Change[] = [];
    finishShooter(sp, changes, true, false);
    return createResult(true, changes, 'Sequential weapon resolution complete');
  }
  while (currentIndex < weaponOrder.length) {
    const next = weaponOrder[currentIndex] as Dict;
    const nextTarget = gdStr(next.target_unit_id ?? '');
    if (nextTarget === '' || !sp.isUnitDestroyed(nextTarget)) break;
    arrOf(rs.completed_weapons).push(skippedEntry(sp, next));
    currentIndex += 1;
    rs.current_index = currentIndex;
  }
  if (currentIndex >= weaponOrder.length) {
    sp.log('All weapons resolved sequentially');
    // GODOT DEFECT (copied, Y4-2): this "all remaining targets destroyed" branch sets has_shot but no 13.09 HIDDEN stamp.
    // Fixed (switch off): stamp it like every other completion (13.09: the unit made ranged attacks this turn).
    const changes: Change[] = [];
    finishShooter(sp, changes, !godotDefect(sp.ctx, 'Y4-2'), false);
    return createResult(true, changes, 'Sequential weapon resolution complete (remaining targets destroyed)');
  }
  const current = weaponOrder[currentIndex] as Dict;
  const weaponId = gdStr(current.weapon_id ?? '');
  if (gdStr(rs.mode ?? '') === 'sequential_staged') return stagedRollHits(sp, current, weaponId, currentIndex);
  // VERBOSE COMBAT LOG: the weapon's header before resolution (ShootingPhase.gd:4057-4066)
  {
    const shooterName = gdStr(dictOf(dictOf(dictOf(sp.state.units)[L.active_shooter_id]).meta).name ?? L.active_shooter_id);
    const tid = gdStr(current.target_unit_id ?? '');
    gameLogEntry(sp.ctx, 'combat_header', `P${sp.currentPlayer()}: ${shooterName} → ${gdStr(dictOf(sp.getUnit(tid).meta).name ?? tid)} with ${liveWeaponName(sp, weaponId)} (weapon ${currentIndex + 1}/${weaponOrder.length})`);
  }
  const progress = {
    context: 'weapon_progress',
    message: `Resolving weapon ${currentIndex + 1} of ${weaponOrder.length}`,
    target_unit_id: current.target_unit_id ?? '',
    current_index: currentIndex,
    total_weapons: weaponOrder.length,
  };
  sp.emit('dice_rolled', progress);
  const shootAction = { type: 'SHOOT', actor_unit_id: L.active_shooter_id, payload: { assignments: [current], shooting_type: L.active_shooting_type } };
  const rng = sp.ctx.seeds.make();
  const result = resolveShootUntilWounds(sp.env, shootAction, sp.state, rng);
  if (!result.success) return createResult(false, [], result.log_text || 'Weapon resolution failed');
  L.pending_one_shot_diffs.push(...arrOf(result.one_shot_diffs));
  const diceData: Dict[] = [progress, ...result.dice];
  for (const db of result.dice) {
    L.dice_log.push(db);
    sp.emit('dice_rolled', db);
  }
  sp.log(result.log_text || 'Weapon attacks complete');
  emitVerboseCombatLog(sp.ctx, sp.state, diceData, [], 0, 'sequential_hits'); // ShootingPhase.gd:4116
  let hitData: Dict = {};
  let woundData: Dict = {};
  for (const db of diceData) {
    const c = db.context ?? '';
    if (c === 'hit_roll') hitData = { rolls: db.rolls_raw ?? [], modified_rolls: db.rolls_modified ?? [], successes: db.successes ?? 0, total: arrOf(db.rolls_raw).length, rerolls: db.rerolls ?? [], threshold: db.threshold ?? '' };
    else if (c === 'wound_roll') woundData = { rolls: db.rolls_raw ?? [], modified_rolls: db.rolls_modified ?? [], successes: db.successes ?? 0, total: arrOf(db.rolls_raw).length, threshold: db.threshold ?? '' };
  }
  const targetName = unitMetaName(sp, gdStr(current.target_unit_id ?? ''));
  rs.last_weapon_dice_data = diceData;
  rs.last_weapon_hit_data = hitData;
  rs.last_weapon_wound_data = woundData;
  rs.last_weapon_target_name = targetName;
  rs.last_weapon_target_id = current.target_unit_id;
  return finishWeaponResolution(sp, current, weaponId, currentIndex, diceData, hitData, woundData, targetName, result.save_data_list, result.log_text, arrOf(result.hazardous_weapons));
}

/** _finish_weapon_resolution (ShootingPhase.gd:4161). */
export function finishWeaponResolution(sp: ShootingPhase, current: Dict, weaponId: string, currentIndex: number, diceData: Dict[], hitData: Dict, woundData: Dict, targetName: string, saveDataList: Dict[], logText: string, hazardousWeapons: Dict[]): ProcessResult {
  const L = sp.L;
  const rs = L.resolution_state as Dict;
  const weaponOrder = arrOf(rs.weapon_order);
  if (saveDataList.length === 0) {
    const seqHits = gdInt(hitData.successes ?? 0);
    if (seqHits > 0) {
      const tid = gdStr(current.target_unit_id ?? '');
      L._targets_hit_by_shooter[tid] = gdInt(L._targets_hit_by_shooter[tid] ?? 0) + seqHits;
    }
    arrOf(rs.completed_weapons).push({ weapon_id: weaponId, target_unit_id: current.target_unit_id, target_unit_name: targetName, wounds: 0, casualties: 0, hits: hitData.successes ?? 0, total_attacks: hitData.total ?? 0, saves_failed: 0, dice_rolls: diceData, hit_data: hitData, wound_data: woundData });
    rs.current_index = gdInt(rs.current_index ?? 0) + 1;
    // GODOT DEFECT (copied, Y4-3): a weapon that caused no wounds never runs its HAZARDOUS check on
    // this sequential path (hazardous_weapons is dropped; only the saves path resolves pending_hazardous_weapons).
    // Fixed (switch off): 24.15 makes the hazard rolls whatever the attacks did, so roll them now, as the
    // saves path does after this weapon's saves.
    const hazNoWounds: Change[] = [];
    if (!godotDefect(sp.ctx, 'Y4-3') && hazardousWeapons.length > 0) {
      const hazRng = sp.rngService(-1);
      for (const hw of hazardousWeapons) {
        const hr = resolveHazardousCheck({ ctx: sp.ctx, state: sp.state }, L.active_shooter_id, gdStr(hw.weapon_id ?? ''), gdInt(hw.models_that_fired ?? 0), sp.state, hazRng, sp.env.tables);
        if (hr.hazardous_triggered) hazNoWounds.push(...hr.diffs);
        for (const hd of hr.dice) {
          L.dice_log.push(hd);
          diceData.push(hd);
          sp.emit('dice_rolled', hd);
        }
        if (hr.log_text) sp.log(hr.log_text);
        logHazardToGameLog(sp, hr as unknown as Dict);
      }
      if (hazNoWounds.length > 0) sp.emit('shooting_damage_applied', { shooter_id: L.active_shooter_id, diffs: dup(hazNoWounds) });
    }
    const remaining: Dict[] = [];
    for (let i = gdInt(rs.current_index); i < weaponOrder.length; i++) {
      const w = weaponOrder[i] as Dict;
      const t = gdStr(w.target_unit_id ?? '');
      if (t !== '' && sp.isUnitDestroyed(t)) continue;
      remaining.push(w);
    }
    let destroyedAhead = false;
    for (let i = gdInt(rs.current_index); i < weaponOrder.length; i++) {
      const t = gdStr((weaponOrder[i] as Dict).target_unit_id ?? '');
      if (t !== '' && sp.isUnitDestroyed(t)) {
        destroyedAhead = true;
        break;
      }
    }
    if (remaining.length === 0 && destroyedAhead) {
      const auto: Change[] = [...hazNoWounds];
      if (L.pending_one_shot_diffs.length > 0) {
        auto.push(...(L.pending_one_shot_diffs as Change[]));
        L.pending_one_shot_diffs = [];
      }
      for (let i = gdInt(rs.current_index); i < weaponOrder.length; i++) arrOf(rs.completed_weapons).push(skippedEntry(sp, weaponOrder[i] as Dict));
      // GODOT DEFECT (copied, Y4-2): no 13.09 HIDDEN stamp on this branch. Fixed (switch off): stamp it.
      finishShooter(sp, auto, !godotDefect(sp.ctx, 'Y4-2'), true);
      return createResult(true, auto, 'Sequential weapon resolution complete (remaining targets destroyed)', { dice: diceData, log_text: logText });
    }
    if (truthy(rs.auto_continue ?? false) && remaining.length > 0) {
      const fast: Change[] = [...hazNoWounds];
      if (L.pending_one_shot_diffs.length > 0) {
        fast.push(...(L.pending_one_shot_diffs as Change[]));
        L.pending_one_shot_diffs = [];
      }
      return createResult(true, fast, `Weapon ${currentIndex + 1} complete (no wounds) — fast-rolling next weapon`, { dice: diceData, log_text: logText, continuation: { type: 'CONTINUE_SEQUENCE' } });
    }
    const last = lastWeaponResult(sp);
    sp.emit('next_weapon_confirmation_required', { remaining_weapons: dup(remaining), current_index: rs.current_index, last_weapon_result: last });
    const missChanges: Change[] = [...hazNoWounds];
    if (L.pending_one_shot_diffs.length > 0) {
      missChanges.push(...(L.pending_one_shot_diffs as Change[]));
      L.pending_one_shot_diffs = [];
    }
    return createResult(true, missChanges, `Weapon ${currentIndex + 1} complete (0 hits) - awaiting confirmation`, {
      sequential_pause: true,
      current_weapon_index: rs.current_index,
      total_weapons: weaponOrder.length,
      weapons_remaining: weaponOrder.length - gdInt(rs.current_index),
      remaining_weapons: remaining,
      last_weapon_result: last,
      dice: diceData,
      log_text: logText,
    });
  }
  L.pending_save_data = saveDataList;
  rs.awaiting_saves = true;
  L.pending_hazardous_weapons = hazardousWeapons;
  for (const sd of saveDataList) sd.sequence_context = { current_weapon: currentIndex + 1, total_weapons: weaponOrder.length, weapon_name: weaponName(sp, weaponId) };
  stampSaveBroadcastId(saveDataList, generateSaveBroadcastId(sp));
  sp.emit('saves_required', { save_data_list: dup(saveDataList), decider: sp.defendingPlayerForSaveData(saveDataList) });
  sp.log(`Awaiting defender to make saves for weapon ${currentIndex + 1} of ${weaponOrder.length}...`);
  return createResult(true, [], 'Awaiting save resolution', { dice: diceData, save_data_list: dup(saveDataList), log_text: logText });
}

// ── staged hits / wounds + Command Re-roll (ShootingPhase.gd:4413-4786) ──

/** _shooting_reroll_available (ShootingPhase.gd:4413). */
export function shootingRerollAvailable(sp: ShootingPhase, stage = ''): boolean {
  if (stage !== '' && cus11ePrimeTargetReroll(sp, stage)) return true;
  return isCommandRerollAvailable(sp.ctx, sp.state, sp.currentPlayer(), sp.L.active_shooter_id).available;
}

/** _cus11e_prime_target_reroll (ShootingPhase.gd:4428): CustodesCodex11e.single_reroll_available (codex hook). */
export function cus11ePrimeTargetReroll(sp: ShootingPhase, stage: string): boolean {
  if (sp.L.active_shooter_id === '') return false;
  const st = stage.startsWith('hit') ? 'hit' : 'wound';
  return sp.ctx.codex.any('single_reroll_available', { ctx: sp.ctx, state: sp.state }, sp.getUnit(sp.L.active_shooter_id) as never, st as never);
}

/** _cus11e_reroll_label (ShootingPhase.gd:4434): the staged dock's re-roll row label (PRIME TARGET), '' when none. */
export function cus11eRerollLabel(sp: ShootingPhase, stage: string): string {
  if (cus11ePrimeTargetReroll(sp, stage)) return `PRIME TARGET (free) — click a ${stage === 'hits' ? 'hit' : 'wound'} die to re-roll it:`;
  return '';
}

/** _extract_staged_hit_wound (ShootingPhase.gd:4439). */
export function extractStagedHitWound(diceData: Dict[]): [Dict, Dict] {
  let hit: Dict = {};
  let wound: Dict = {};
  for (const db of diceData) {
    const c = db.context ?? '';
    if (c === 'to_hit' || c === 'auto_hit') hit = { rolls: db.rolls_raw ?? [], modified_rolls: db.rolls_modified ?? [], successes: db.successes ?? 0, total: arrOf(db.rolls_raw).length, rerolls: db.rerolls ?? [], threshold: db.threshold ?? '' };
    else if (c === 'to_wound') wound = { rolls: db.rolls_raw ?? [], successes: db.successes ?? 0, total: arrOf(db.rolls_raw).length, threshold: db.threshold ?? '' };
  }
  return [hit, wound];
}

/** _staged_roll_hits (ShootingPhase.gd:4464). */
export function stagedRollHits(sp: ShootingPhase, current: Dict, weaponId: string, currentIndex: number): ProcessResult {
  const L = sp.L;
  const rs = L.resolution_state as Dict;
  const weaponOrder = arrOf(rs.weapon_order);
  const wname = weaponName(sp, weaponId);
  const tid = gdStr(current.target_unit_id ?? '');
  const targetName = gdStr(dictOf(sp.getUnit(tid).meta).name ?? tid);
  // GameEventLog.add_combat_header (ShootingPhase.gd:4465-4474)
  const shooterName = gdStr(dictOf(dictOf(dictOf(sp.state.units)[L.active_shooter_id]).meta).name ?? L.active_shooter_id);
  gameLogEntry(sp.ctx, 'combat_header', `P${sp.currentPlayer()}: ${shooterName} → ${targetName} with ${liveWeaponName(sp, weaponId)} (weapon ${currentIndex + 1}/${weaponOrder.length})`);
  const progress = { context: 'weapon_progress', message: `Weapon ${currentIndex + 1} of ${weaponOrder.length} — ${wname} → ${targetName}`, weapon_name: wname, target_name: targetName, target_unit_id: tid, current_index: currentIndex, total_weapons: weaponOrder.length, stage: 'hits' };
  sp.emit('dice_rolled', progress);
  const shootAction = { type: 'SHOOT', actor_unit_id: L.active_shooter_id, payload: { assignments: [current], shooting_type: L.active_shooting_type } };
  const rng = sp.ctx.seeds.make();
  const hres = resolveShootHits(sp.env, shootAction, sp.state, rng);
  if (!truthy(hres.success ?? false)) return createResult(false, [], gdStr(hres.log_text ?? 'Hit resolution failed'));
  L.pending_one_shot_diffs.push(...arrOf(hres.one_shot_diffs));
  const diceData: Dict[] = [progress];
  for (const db of arrOf(hres.dice)) {
    L.dice_log.push(db);
    sp.emit('dice_rolled', db);
    diceData.push(db);
  }
  sp.log(gdStr(hres.log_text ?? ''));
  emitVerboseCombatLog(sp.ctx, sp.state, diceData, [], 0, 'sequential_hits'); // ShootingPhase.gd:4505
  rs.stage = 'hits_pending';
  rs.staged_hit_context = hres.hit_context ?? {};
  rs.staged_assignment = current;
  rs.staged_weapon_id = weaponId;
  rs.staged_weapon_name = wname;
  rs.staged_target_name = targetName;
  rs.staged_hazardous = hres.hazardous_weapons ?? [];
  rs.staged_dice = diceData;
  rs.staged_wound_context = {};
  rs.staged_save_data_list = [];
  setAttackPause(sp, pauseAfterHits(hres, false));
  if (truthy(rs.auto_continue ?? false)) return stagedContinueToWounds(sp, false);
  const hc = dictOf(hres.hit_context);
  const canReroll = shootingRerollAvailable(sp, 'hits') && !truthy(hc.is_torrent ?? false) && !truthy(hc.no_hit_rerolls ?? false) && arrOf(hc.hit_rolls).length > 0;
  sp.emit('shooting_stage_paused', {
    stage: 'hits', weapon_name: wname, target_name: targetName, current_index: currentIndex, total_weapons: weaponOrder.length, reroll_available: canReroll,
    reroll_label: cus11eRerollLabel(sp, 'hits'), hit_rolls: hc.hit_rolls ?? [], modified_rolls: hc.modified_rolls ?? [], die_evals: hc.hit_evals ?? [], hits: hc.hits ?? 0,
    threshold: gdStr(hc.hit_threshold_display ?? gdStr(hc.bs ?? 4) + '+'), modifier_ledger: hc.modifier_ledger ?? [],
  });
  sp.log(`Weapon ${currentIndex + 1} of ${weaponOrder.length} hit roll complete — awaiting attacker to continue to wound roll`);
  return createResult(true, [], `Weapon ${currentIndex + 1} hits rolled — awaiting continue`, {
    staged_pause: 'hits', current_weapon_index: currentIndex, total_weapons: weaponOrder.length, weapon_name: wname, target_name: targetName, reroll_available: canReroll, hit_rolls: hc.hit_rolls ?? [], hits: hc.hits ?? 0, dice: diceData,
  });
}

/** _staged_continue_to_wounds (ShootingPhase.gd:4561). */
export function stagedContinueToWounds(sp: ShootingPhase, pause = true): ProcessResult {
  const L = sp.L;
  const rs = L.resolution_state as Dict;
  if (gdStr(rs.stage ?? '') !== 'hits_pending') return createResult(false, [], 'Not awaiting continue-to-wounds');
  const hitContext = dictOf(rs.staged_hit_context);
  const current = dictOf(rs.staged_assignment);
  const weaponId = gdStr(rs.staged_weapon_id ?? '');
  const targetName = gdStr(rs.staged_target_name ?? '');
  const currentIndex = gdInt(rs.current_index ?? 0);
  const weaponOrder = arrOf(rs.weapon_order);
  const rng = sp.ctx.seeds.make();
  if (Object.keys(hitContext).length === 0) sp.debug(`ShootingPhase: staged wound roll of ${weaponId} with an empty hit_context (no eligible model) — Godot logs a SCRIPT ERROR (RulesEngine.gd:3096) and resolves it as no wounds`);
  const wres = resolveShootWounds(sp.env, hitContext, sp.state, rng);
  L.pending_one_shot_diffs.push(...arrOf(wres.one_shot_diffs));
  sp.ork11eNoteHits(gdStr(hitContext.target_unit_id ?? ''), gdInt(hitContext.hits ?? 0));
  const diceData: Dict[] = [...arrOf(rs.staged_dice)];
  for (const db of arrOf(wres.dice)) {
    L.dice_log.push(db);
    sp.emit('dice_rolled', db);
    diceData.push(db);
  }
  rs.staged_dice = diceData;
  sp.log(gdStr(wres.log_text ?? ''));
  // GROT SHIELDS intercepts at the wound stage: the staged flow logged only the hit roll (ShootingPhase.gd:4586-4593).
  {
    const gs = (arrOf(wres.dice) as Dict[]).filter((db) => gdStr(db.context ?? '') === 'grot_shields');
    if (gs.length > 0) emitVerboseCombatLog(sp.ctx, sp.state, gs, [], 0, 'sequential_wounds');
  }
  const saveDataList = arrOf(wres.save_data_list);
  rs.staged_wound_context = wres.wound_context ?? {};
  rs.staged_save_data_list = saveDataList;
  const [hitData, woundData] = extractStagedHitWound(diceData);
  rs.last_weapon_dice_data = diceData;
  rs.last_weapon_hit_data = hitData;
  rs.last_weapon_wound_data = woundData;
  rs.last_weapon_target_name = targetName;
  rs.last_weapon_target_id = current.target_unit_id ?? '';
  if (saveDataList.length === 0) {
    rs.stage = '';
    setAttackPause(sp, null);
    return finishWeaponResolution(sp, current, weaponId, currentIndex, diceData, hitData, woundData, targetName, [], gdStr(wres.log_text ?? ''), arrOf(rs.staged_hazardous));
  }
  rs.stage = 'wounds_pending';
  setAttackPause(sp, pauseAfterWounds(wres, false, hitContext));
  if (!pause) return stagedContinueToSaves(sp);
  const wc = dictOf(rs.staged_wound_context);
  const canReroll = shootingRerollAvailable(sp, 'wounds') && arrOf(wc.wound_evals).length > 0;
  const wounds = saveDataList.length > 0 ? (saveDataList[0].wounds_to_save ?? 0) : 0;
  sp.emit('shooting_stage_paused', { stage: 'wounds', current_index: currentIndex, total_weapons: weaponOrder.length, reroll_available: canReroll, reroll_label: cus11eRerollLabel(sp, 'wounds'), wound_rolls: wc.wound_rolls ?? [], die_evals: wc.wound_evals ?? [], wounds, target_name: targetName, threshold: gdStr(wc.wound_threshold ?? 4) + '+', modifier_ledger: wc.modifier_ledger ?? [] });
  sp.log(`Weapon ${currentIndex + 1} of ${weaponOrder.length} wound roll complete — awaiting attacker to continue to saving throws`);
  return createResult(true, [], `Weapon ${currentIndex + 1} wounds rolled — awaiting continue to saves`, { staged_pause: 'wounds', current_weapon_index: currentIndex, total_weapons: weaponOrder.length, reroll_available: canReroll, wounds, dice: diceData });
}

/** _staged_continue_to_saves (ShootingPhase.gd:4643). */
export function stagedContinueToSaves(sp: ShootingPhase): ProcessResult {
  const rs = sp.L.resolution_state as Dict;
  if (gdStr(rs.stage ?? '') !== 'wounds_pending') return createResult(false, [], 'Not awaiting continue-to-saves');
  const current = dictOf(rs.staged_assignment);
  const weaponId = gdStr(rs.staged_weapon_id ?? '');
  const targetName = gdStr(rs.staged_target_name ?? '');
  const currentIndex = gdInt(rs.current_index ?? 0);
  const diceData = arrOf(rs.staged_dice);
  const saveDataList = arrOf(rs.staged_save_data_list);
  const [hit, wound] = extractStagedHitWound(diceData);
  rs.stage = '';
  setAttackPause(sp, { stage: 'saves', save_data: dup(saveDataList) });
  return finishWeaponResolution(sp, current, weaponId, currentIndex, diceData, hit, wound, targetName, saveDataList, '', arrOf(rs.staged_hazardous));
}

/** _replace_staged_dice_block (ShootingPhase.gd:4657). */
function replaceStagedDiceBlock(rs: Dict, context: string, block: Dict): void {
  const dd = arrOf(rs.staged_dice);
  for (let i = 0; i < dd.length; i++) {
    if ((dd[i].context ?? '') === context) {
      dd[i] = block;
      return;
    }
  }
  dd.push(block);
}

/**
 * The staged hit / wound pause read back from resolution_state, as the last shooting_stage_paused
 * announced it (Godot's ResolutionDockBase keeps that signal's info; a board reloading the state has
 * only the state): null when the shot is not paused. reroll_available is the same gate the pause
 * applied (_staged_roll_hits / _staged_continue_to_wounds), on the current state, so a Command
 * Re-roll spent at this pause (CP, once per phase) or a PRIME TARGET used reads false.
 */
export function stagedPauseInfo(sp: ShootingPhase): Dict | null {
  const rs = dictOf(sp.L.resolution_state);
  const stage = gdStr(rs.stage ?? '');
  if (stage !== 'hits_pending' && stage !== 'wounds_pending') return null;
  const base = { weapon_name: gdStr(rs.staged_weapon_name ?? ''), target_name: gdStr(rs.staged_target_name ?? ''), current_index: gdInt(rs.current_index ?? 0), total_weapons: arrOf(rs.weapon_order).length, shooter_id: sp.L.active_shooter_id };
  if (stage === 'hits_pending') {
    const hc = dictOf(rs.staged_hit_context);
    const canReroll = shootingRerollAvailable(sp, 'hits') && !truthy(hc.is_torrent ?? false) && !truthy(hc.no_hit_rerolls ?? false) && arrOf(hc.hit_rolls).length > 0;
    return { stage: 'hits', ...base, reroll_available: canReroll, reroll_label: cus11eRerollLabel(sp, 'hits'), hit_rolls: hc.hit_rolls ?? [], modified_rolls: hc.modified_rolls ?? [], die_evals: hc.hit_evals ?? [], hits: hc.hits ?? 0, threshold: gdStr(hc.hit_threshold_display ?? gdStr(hc.bs ?? 4) + '+'), modifier_ledger: hc.modifier_ledger ?? [] };
  }
  const wc = dictOf(rs.staged_wound_context);
  const saveDataList = arrOf(rs.staged_save_data_list);
  const canReroll = shootingRerollAvailable(sp, 'wounds') && arrOf(wc.wound_evals).length > 0;
  return { stage: 'wounds', ...base, reroll_available: canReroll, reroll_label: cus11eRerollLabel(sp, 'wounds'), wound_rolls: wc.wound_rolls ?? [], die_evals: wc.wound_evals ?? [], wounds: saveDataList.length > 0 ? (saveDataList[0].wounds_to_save ?? 0) : 0, threshold: gdStr(wc.wound_threshold ?? 4) + '+', modifier_ledger: wc.modifier_ledger ?? [] };
}

/** _validate_staged_continue (ShootingPhase.gd:4756). */
export function validateStagedContinue(sp: ShootingPhase, action: Action): Validation {
  const rs = sp.L.resolution_state as Dict;
  const t = gdStr(action.type ?? '');
  const stage = gdStr(rs.stage ?? '');
  if (t === 'CONTINUE_TO_WOUNDS' && stage !== 'hits_pending') return { valid: false, errors: ['Not awaiting continue-to-wounds'] };
  if (t === 'CONTINUE_TO_SAVES' && stage !== 'wounds_pending') return { valid: false, errors: ['Not awaiting continue-to-saves'] };
  if (t === 'USE_SHOOTING_REROLL') {
    const s = gdStr(payloadOf(action).stage ?? '');
    const expected = s === 'hits' ? 'hits_pending' : s === 'wounds' ? 'wounds_pending' : '';
    if (expected === '' || stage !== expected) return { valid: false, errors: ['No re-roll available at this stage'] };
  }
  if (t === 'FAST_FINISH_SHOOTING' && stage !== 'hits_pending' && stage !== 'wounds_pending') return { valid: false, errors: ['Nothing to fast-finish'] };
  return { valid: true, errors: [] };
}

/** _process_use_shooting_reroll (ShootingPhase.gd:4665). */
export function processUseShootingReroll(sp: ShootingPhase, action: Action): ProcessResult {
  const L = sp.L;
  const rs = L.resolution_state as Dict;
  const p = payloadOf(action);
  const stage = gdStr(p.stage ?? '');
  const dieIndex = gdInt(p.die_index ?? -1);
  const expected = stage === 'hits' ? 'hits_pending' : stage === 'wounds' ? 'wounds_pending' : '';
  if (expected === '' || gdStr(rs.stage ?? '') !== expected) return createResult(false, [], 'No re-roll available at this stage');
  const rrCtx = dictOf(stage === 'hits' ? rs.staged_hit_context : rs.staged_wound_context);
  if (stagedDieAlreadyRerolled(rrCtx, stage, dieIndex)) return createResult(false, [], 'That die has already been re-rolled — a dice can never be re-rolled more than once');
  if (stage === 'hits' && truthy(rrCtx.is_torrent ?? false)) return createResult(false, [], 'Torrent weapons make no hit roll to re-roll');
  if (stage === 'hits' && truthy(rrCtx.no_hit_rerolls ?? false)) return createResult(false, [], 'Indirect shooting: hit rolls cannot be re-rolled (10.07)');
  let source = 'Command Re-roll (1 CP)';
  let ptDiffs: Change[] = [];
  if (cus11ePrimeTargetReroll(sp, stage)) {
    ptDiffs = sp.ctx.codex.concat('single_reroll_spend_diffs', { ctx: sp.ctx, state: sp.state }, L.active_shooter_id as never, (stage === 'hits' ? 'hit' : 'wound') as never) as Change[];
    sp.applyNow(ptDiffs);
    source = 'PRIME TARGET (free)';
    sp.emit('game_log_entry', { player: sp.currentPlayer(), text: `PRIME TARGET: ${L.active_shooter_id} re-rolls one ${stage === 'hits' ? 'hit' : 'wound'} roll` });
  } else {
    const r = executeCommandReroll(sp.ctx, sp.state, sp.tx, sp.currentPlayer(), L.active_shooter_id, { roll_type: stage + '_roll' });
    if (!truthy(r.success ?? false)) return createResult(false, [], gdStr(r.reason ?? r.error ?? 'Cannot use Command Re-roll'));
  }
  const rng = sp.ctx.seeds.make();
  if (stage === 'hits') {
    const rr = rerollHitDie(dictOf(rs.staged_hit_context), dieIndex, rng);
    if (!truthy(rr.success ?? false)) return createResult(false, [], gdStr(rr.error ?? 'Re-roll failed'));
    sp.emit('dice_rolled', { context: 'reroll_note', message: gdFormat('%s: hit die %d → %d', [source, rr.old_display ?? rr.old_value ?? 0, rr.new_display ?? rr.new_value ?? 0]) });
    sp.emit('dice_rolled', rr.dice_block ?? {});
    replaceStagedDiceBlock(rs, 'to_hit', dictOf(rr.dice_block));
    // Godot reroll_hit_die updates the hit_context dict in place (the same object as resolution_state.staged_hit_context).
    if (isDict(rr.hit_context)) rs.staged_hit_context = rr.hit_context;
    const uhc = dictOf(rr.hit_context);
    setAttackPause(sp, pauseAfterHits({ hit_context: uhc }, false));
    sp.emit('shooting_stage_paused', { stage: 'hits', reroll_available: false, hit_rolls: uhc.hit_rolls ?? [], modified_rolls: uhc.modified_rolls ?? [], die_evals: uhc.hit_evals ?? [], hits: uhc.hits ?? 0, modifier_ledger: uhc.modifier_ledger ?? [] });
    return createResult(true, ptDiffs, 'Hit die re-rolled', { staged_pause: 'hits', reroll_used: true, reroll_available: false, dice_block: rr.dice_block ?? {}, hits: uhc.hits ?? 0 });
  }
  const rr = rerollWoundDie(sp.env, dictOf(rs.staged_wound_context), dieIndex, sp.state, rng);
  if (!truthy(rr.success ?? false)) return createResult(false, [], gdStr(rr.error ?? 'Re-roll failed'));
  const newWounds = gdInt(rr.wounds_caused ?? 0);
  rs.staged_save_data_list = newWounds > 0 ? [rr.save_data ?? {}] : [];
  if (isDict(rr.wound_context)) rs.staged_wound_context = rr.wound_context;
  sp.emit('dice_rolled', { context: 'reroll_note', message: gdFormat('%s: wound die %d → %d', [source, rr.old_value ?? 0, rr.new_value ?? 0]) });
  sp.emit('dice_rolled', rr.dice_block ?? {});
  replaceStagedDiceBlock(rs, 'to_wound', dictOf(rr.dice_block));
  setAttackPause(sp, pauseAfterWounds({ wound_context: rs.staged_wound_context, save_data_list: rs.staged_save_data_list }, false, dictOf(rs.staged_hit_context)));
  const wc = dictOf(rr.wound_context);
  sp.emit('shooting_stage_paused', { stage: 'wounds', reroll_available: false, wound_rolls: wc.wound_rolls ?? [], die_evals: wc.wound_evals ?? [], wounds: newWounds, modifier_ledger: wc.modifier_ledger ?? [] });
  return createResult(true, ptDiffs, 'Wound die re-rolled', { staged_pause: 'wounds', reroll_used: true, reroll_available: false, dice_block: rr.dice_block ?? {}, wounds: newWounds });
}

/** _process_fast_finish_shooting (ShootingPhase.gd:4774). */
export function processFastFinishShooting(sp: ShootingPhase): ProcessResult {
  const rs = sp.L.resolution_state as Dict;
  if (gdStr(rs.mode ?? '') !== 'sequential_staged') return createResult(false, [], 'Not in staged resolution');
  const stage = gdStr(rs.stage ?? '');
  if (stage === 'hits_pending') return stagedContinueToWounds(sp, false);
  if (stage === 'wounds_pending') return stagedContinueToSaves(sp);
  return createResult(false, [], 'Nothing to fast-finish');
}

// ── saves (ShootingPhase.gd:3380-3512, 6682-6691, 7054-7794) ─────────

export function validateApplySaves(sp: ShootingPhase, action: Action): Validation {
  if (sp.L.pending_save_data.length === 0) return { valid: false, errors: ['No pending saves to apply'] };
  if (!hasKey(payloadOf(action), 'save_results_list')) return { valid: false, errors: ['Missing save_results_list in payload'] };
  return { valid: true, errors: [] };
}

/**
 * ALLOCATE_SAVES (engine action replacing the overlay's dice): one
 * AllocateSavesPayload per pending batch (payload.batches) or the payload
 * itself for the first batch; resolved by src/damage/allocate-saves.ts on a
 * working copy of the board (later batches see earlier ones), then applied
 * exactly as APPLY_SAVES applies the overlay's summaries.
 */
export function allocateSavesSummaries(sp: ShootingPhase, action: Action): { ok: boolean; errors: string[]; summaries: Dict[] } {
  const L = sp.L;
  const p = payloadOf(action);
  const pending = L.pending_save_data as Dict[];
  const aiAtomic = gdStr(dictOf(L.resolution_state).mode ?? '') === 'ai_atomic';
  const batches: AllocateSavesPayload[] = Array.isArray(p.batches) ? (p.batches as AllocateSavesPayload[]) : [p as AllocateSavesPayload];
  const count = aiAtomic ? 1 : Math.min(pending.length, batches.length);
  if (count === 0) return { ok: false, errors: ['No pending saves to allocate'], summaries: [] };
  const rng = sp.ctx.seeds.forAction(action);
  const work = unitsWorkBoard(sp.state);
  const out: Dict[] = [];
  for (let i = 0; i < count; i++) {
    const sd = pending[i];
    const defender = gdInt(dictOf(dictOf(work.units)[gdStr(sd.target_unit_id ?? '')]).owner ?? 0);
    const dice = sp.ctx.seeds.forGun(rng, 'saves', gdStr(sd.shooter_unit_id ?? ''), gdStr(sd.weapon_name ?? ''), gdStr(sd.target_unit_id ?? ''));
    const r = resolveAllocateSaves({ ctx: sp.ctx, state: work }, sd, defender, batches[i] ?? {}, work, dice, { commandRerollAvailable: isCommandRerollAvailable(sp.ctx, sp.state, defender, gdStr(sd.target_unit_id ?? '')).available });
    if (!r.success || r.batch === null) return { ok: false, errors: r.errors, summaries: [] };
    applySetDiffsToBoard(work, r.diffs);
    const summary: Dict = { ...dup(r.batch), diffs: dup(r.diffs) };
    if (r.session?.command_reroll) summary.command_reroll = dup(r.session.command_reroll);
    out.push(summary);
  }
  return { ok: true, errors: [], summaries: out };
}

export function validateAllocateSaves(sp: ShootingPhase, action: Action): Validation {
  if (sp.L.pending_save_data.length === 0) return { valid: false, errors: ['No pending saves to apply'] };
  // Dry run on a copy of the seed source state: a validation must not draw.
  return { valid: true, errors: [] };
}

export function processAllocateSaves(sp: ShootingPhase, action: Action): ProcessResult {
  const r = allocateSavesSummaries(sp, action);
  if (!r.ok) return createResult(false, [], r.errors.join(', '));
  return processApplySaves(sp, { type: 'APPLY_SAVES', payload: { save_results_list: r.summaries, rng_seed: payloadOf(action).rng_seed ?? -1 } });
}

/** _apply_defender_save_command_reroll (ShootingPhase.gd:7054). */
export function applyDefenderSaveCommandReroll(sp: ShootingPhase, summary: Dict, saveData: Dict): Change[] {
  const cr = dictOf(summary.command_reroll);
  if (!truthy(cr.used ?? false)) return [];
  const player = gdInt(cr.player ?? 0);
  const tid = gdStr(saveData.target_unit_id ?? summary.target_unit_id ?? '');
  const tname = unitMetaName(sp, tid);
  const r = executeCommandReroll(sp.ctx, sp.state, sp.tx, player, tid, { roll_type: 'save_roll', original_rolls: [gdInt(cr.original ?? 0)], unit_name: tname });
  if (!truthy(r.success ?? false)) {
    sp.ctx.logger.warn(`ShootingPhase: defender save Command Re-roll could not be paid: ${gdStr(r.error ?? 'unknown')}`);
    sp.log(`⚠ Save Command Re-roll by player ${player} could not be paid (${gdStr(r.error ?? '')})`);
    return [];
  }
  sp.log(`Player ${player} used COMMAND RE-ROLL on a save for ${tname} (${gdInt(cr.original ?? 0)} → ${gdInt(cr.new ?? 0)})`);
  return arrOf(r.diffs) as Change[];
}

/** _process_apply_saves (ShootingPhase.gd:7078). */
export function processApplySaves(sp: ShootingPhase, action: Action): ProcessResult {
  const L = sp.L;
  if (gdStr(dictOf(L.resolution_state).mode ?? '') === 'ai_atomic') return processApplySavesAiAtomic(sp, action);
  const pasSeed = gdInt(payloadOf(action).rng_seed ?? -1);
  const results = arrOf(payloadOf(action).save_results_list) as Dict[];
  const allDiffs: Change[] = [];
  let totalCasualties = 0;
  const saveDiceBlocks: Dict[] = [];
  const saveLogParts: string[] = [];
  const shooterName = gdStr(dictOf(dictOf(dictOf(sp.state.units)[L.active_shooter_id]).meta).name ?? L.active_shooter_id);
  for (let i = 0; i < results.length; i++) {
    if (i >= L.pending_save_data.length) break;
    const summary = results[i];
    const sd = L.pending_save_data[i] as Dict;
    if (!truthy(summary.is_allocation_11e ?? false)) return unported('10e (plan §10.1)', 'ShootingPhase._process_apply_saves 10e save summary (apply_save_damage)');
    allDiffs.push(...(arrOf(summary.diffs) as Change[]));
    allDiffs.push(...applyDefenderSaveCommandReroll(sp, summary, sd));
    const cas = gdInt(summary.casualties ?? 0);
    totalCasualties += cas;
    const tid = gdStr(sd.target_unit_id ?? summary.target_unit_id ?? '');
    if (cas > 0 && tid !== '') sp.applyNow(checkBodyguardDestroyed({ ctx: sp.ctx, state: sp.state }, tid).diffs);
    for (const blk of normalizeAllocation11eDice(summary, { target_unit_name: sd.target_unit_name ?? tid, weapon_name: sd.weapon_name ?? '' })) {
      saveDiceBlocks.push(blk);
      L.dice_log.push(blk);
      sp.emit('dice_rolled', blk);
    }
    sp.log(`${gdStr(sd.target_unit_name ?? tid)}: ${gdInt(summary.saves_passed ?? 0)} saves passed, ${gdInt(summary.saves_failed ?? 0)} failed → ${cas} casualties (11e allocation)`);
    saveLogParts.push(`${shooterName} → ${gdStr(sd.target_unit_name ?? tid)}: 11e allocation, order ${gdStr(summary.order_used ?? [])}`);
  }
  const hazardLogged: Dict[] = [];
  if (L.pending_hazardous_weapons.length > 0) {
    const hazRng = sp.rngService(pasSeed);
    for (const hw of L.pending_hazardous_weapons as Dict[]) {
      const hr = resolveHazardousCheck({ ctx: sp.ctx, state: sp.state }, L.active_shooter_id, gdStr(hw.weapon_id ?? ''), gdInt(hw.models_that_fired ?? 0), sp.state, hazRng, sp.env.tables);
      if (hr.hazardous_triggered) allDiffs.push(...hr.diffs);
      for (const hd of hr.dice) {
        L.dice_log.push(hd);
        saveDiceBlocks.push(hd);
        sp.emit('dice_rolled', hd);
      }
      if (hr.log_text) sp.log(hr.log_text);
      hazardLogged.push(hr as unknown as Dict);
    }
    L.pending_hazardous_weapons = [];
  }
  if (L.pending_one_shot_diffs.length > 0) {
    allDiffs.push(...(L.pending_one_shot_diffs as Change[]));
    L.pending_one_shot_diffs = [];
  }
  if (allDiffs.length > 0) sp.emit('shooting_damage_applied', { shooter_id: L.active_shooter_id, diffs: dup(allDiffs) });
  const saveLogText = saveLogParts.join(', ');
  emitVerboseCombatLog(sp.ctx, sp.state, [], saveDiceBlocks, totalCasualties, 'shooting_saves'); // ShootingPhase.gd:7389
  for (const h of hazardLogged) logHazardToGameLog(sp, h);
  setAttackPause(sp, null);
  const rs = L.resolution_state as Dict;
  const mode = gdStr(rs.mode ?? '');
  const isSequential = mode === 'sequential' || mode === 'sequential_staged' || mode === 'fast';
  if (isSequential) {
    const currentIndex = gdInt(rs.current_index ?? 0);
    const weaponOrder = arrOf(rs.weapon_order);
    if (currentIndex < weaponOrder.length) {
      const weaponId = gdStr((weaponOrder[currentIndex] as Dict).weapon_id ?? '');
      let savesFailed = 0;
      for (const r of results) savesFailed += gdInt(r.saves_failed ?? 0);
      const diceData = arrOf(rs.last_weapon_dice_data);
      const hitData = dictOf(rs.last_weapon_hit_data);
      const woundData = dictOf(rs.last_weapon_wound_data);
      const targetName = rs.last_weapon_target_name ?? 'Unknown';
      const targetId = gdStr(rs.last_weapon_target_id ?? '');
      let hits = gdInt(hitData.successes ?? 0);
      let totalAttacks = gdInt(hitData.total ?? 0);
      if (hits === 0 && diceData.length > 0) {
        for (const de of diceData) {
          if (isDict(de) && (de.context ?? '') === 'auto_hit') {
            hits += gdInt(de.successes ?? 0);
            totalAttacks += gdInt(de.total_attacks ?? 0);
          }
        }
      }
      if (hits > 0 && targetId !== '') L._targets_hit_by_shooter[targetId] = gdInt(L._targets_hit_by_shooter[targetId] ?? 0) + hits;
      arrOf(rs.completed_weapons).push({
        weapon_id: weaponId, target_unit_id: targetId, target_unit_name: targetName,
        wounds: L.pending_save_data.length > 0 ? ((L.pending_save_data[0] as Dict).wounds_to_save ?? 0) : 0,
        casualties: totalCasualties, hits, total_attacks: totalAttacks, saves_failed: savesFailed, dice_rolls: diceData, hit_data: hitData, wound_data: woundData,
      });
      rs.current_index = currentIndex + 1;
      rs.awaiting_saves = false;
      L.pending_save_data = [];
      // Targets destroyed by THIS batch: the diffs are not applied yet, so count the alive=false diffs per unit.
      const killed: { [uid: string]: number } = {};
      for (const d of allDiffs) {
        const dp = gdStr(d.path ?? '');
        if (dp.endsWith('.alive') && d.value === false) {
          const parts = dp.split('.');
          if (parts.length >= 2 && parts[0] === 'units') killed[parts[1]] = (killed[parts[1]] ?? 0) + 1;
        }
      }
      const destroyedByDiffs = new Set<string>();
      for (const uid of Object.keys(killed)) {
        let alive = 0;
        for (const m of arrOf(sp.getUnit(uid).models)) if (truthy(m.alive ?? true)) alive += 1;
        if (alive > 0 && alive <= killed[uid]) destroyedByDiffs.add(uid);
      }
      const remaining: Dict[] = [];
      for (let i = gdInt(rs.current_index); i < weaponOrder.length; i++) {
        const w = weaponOrder[i] as Dict;
        if (destroyedByDiffs.has(gdStr(w.target_unit_id ?? ''))) continue;
        remaining.push(w);
      }
      if (remaining.length === 0 && destroyedByDiffs.size > 0) {
        for (let i = gdInt(rs.current_index); i < weaponOrder.length; i++) arrOf(rs.completed_weapons).push(skippedEntry(sp, weaponOrder[i] as Dict));
        finishShooter(sp, allDiffs, true, true, totalCasualties);
        return createResult(true, allDiffs, 'Sequential weapon resolution complete (remaining targets destroyed)', { dice: saveDiceBlocks, log_text: saveLogText });
      }
      if (truthy(rs.auto_continue ?? false) && remaining.length > 0) {
        return createResult(true, allDiffs, `Weapon ${currentIndex + 1} complete — fast-rolling next weapon`, { dice: saveDiceBlocks, log_text: saveLogText, continuation: { type: 'CONTINUE_SEQUENCE' } });
      }
      const last = lastWeaponResult(sp);
      sp.emit('next_weapon_confirmation_required', { remaining_weapons: dup(remaining), current_index: rs.current_index, last_weapon_result: last });
      return createResult(true, allDiffs, `Weapon ${currentIndex + 1} complete - awaiting confirmation`, {
        sequential_pause: true,
        current_weapon_index: rs.current_index,
        total_weapons: weaponOrder.length,
        dice: saveDiceBlocks,
        weapons_remaining: weaponOrder.length - gdInt(rs.current_index),
        remaining_weapons: remaining,
        last_weapon_result: last,
        log_text: saveLogText,
      });
    }
  }
  let last: Dict = {};
  if (L.confirmed_assignments.length > 0) {
    const a = L.confirmed_assignments[0] as Dict;
    const wid = gdStr(a.weapon_id ?? '');
    const tid = gdStr(a.target_unit_id ?? '');
    const tunit = sp.getUnit(tid);
    let savesFailed = 0;
    for (const r of results) savesFailed += gdInt(r.saves_failed ?? 0);
    const dd = arrOf(rs.last_weapon_dice_data);
    const hd = dictOf(rs.last_weapon_hit_data);
    const wd = dictOf(rs.last_weapon_wound_data);
    let hits = gdInt(hd.successes ?? 0);
    let total = gdInt(hd.total ?? 0);
    if (hits === 0 && dd.length > 0) {
      for (const de of dd) {
        if (isDict(de) && (de.context ?? '') === 'auto_hit') {
          hits += gdInt(de.successes ?? 0);
          total += gdInt(de.total_attacks ?? 0);
        }
      }
    }
    const wounds = L.pending_save_data.length > 0 ? ((L.pending_save_data[0] as Dict).wounds_to_save ?? 0) : 0;
    const tname = dictOf(tunit.meta).name ?? tid;
    last = { weapon_id: wid, weapon_name: weaponName(sp, wid), target_unit_id: tid, target_unit_name: tname, hits, wounds, saves_failed: savesFailed, casualties: totalCasualties, total_attacks: total, dice_rolls: dd, hit_data: hd, wound_data: wd };
    if (hits > 0 && tid !== '') L._targets_hit_by_shooter[tid] = gdInt(L._targets_hit_by_shooter[tid] ?? 0) + hits;
    if (!hasKey(rs, 'completed_weapons')) rs.completed_weapons = [];
    rs.completed_weapons.push({ weapon_id: wid, target_unit_id: tid, target_unit_name: tname, wounds, casualties: totalCasualties, hits, total_attacks: total, saves_failed: savesFailed, dice_rolls: dd, hit_data: hd, wound_data: wd });
  }
  L.pending_save_data = [];
  sp.emit('next_weapon_confirmation_required', { remaining_weapons: [], current_index: 0, last_weapon_result: last });
  return createResult(true, allDiffs, 'Single weapon complete - awaiting confirmation', {
    sequential_pause: true,
    remaining_weapons: [],
    last_weapon_result: last,
    current_weapon_index: 0,
    total_weapons: 1,
    dice: saveDiceBlocks,
    log_text: saveLogText,
  });
}

// ── the AI atomic SHOOT's human-defender saves (ShootingPhase.gd:3380-3512) ──

/** _begin_ai_interactive_saves (ShootingPhase.gd:3380). */
export function beginAiInteractiveSaves(sp: ShootingPhase, unitId: string, psSeed: number, result: Dict, allDice: Dict[]): ProcessResult {
  const L = sp.L;
  const all = arrOf(result.save_data_list) as Dict[];
  L.pending_save_data = all;
  L.resolution_state = {
    mode: 'ai_atomic',
    phase: 'awaiting_saves',
    ai_ctx: { unit_id: unitId, rng_seed: psSeed, all_dice: allDice, hazardous_weapons: result.hazardous_weapons ?? [], one_shot_diffs: result.one_shot_diffs ?? [], save_data_list_full: dup(all), accumulated_changes: [], total_casualties: 0 },
  };
  const first = L.pending_save_data[0] as Dict;
  const saveDataList = [first];
  stampSaveBroadcastId(saveDataList, generateSaveBroadcastId(sp));
  sp.log(`AI attack: awaiting defender saves (${gdStr(first.weapon_name ?? '')} vs ${gdStr(first.target_unit_name ?? '')})...`);
  sp.emit('saves_required', { save_data_list: dup(saveDataList), decider: sp.defendingPlayerForSaveData(saveDataList) });
  return createResult(true, [], 'Awaiting defender save resolution', { dice: allDice, save_data_list: dup(saveDataList) });
}

/** _process_apply_saves_ai_atomic (ShootingPhase.gd:3419). */
export function processApplySavesAiAtomic(sp: ShootingPhase, action: Action): ProcessResult {
  const L = sp.L;
  const results = arrOf(payloadOf(action).save_results_list) as Dict[];
  if (L.pending_save_data.length === 0) return createResult(false, [], 'No pending AI save data');
  if (results.length === 0) return createResult(false, [], 'Missing save_results_list');
  const rs = L.resolution_state as Dict;
  const ctx = dictOf(rs.ai_ctx);
  const sd = L.pending_save_data[0] as Dict;
  const summary = results[0];
  const thisDiffs: Change[] = [];
  let thisCas = 0;
  const tid = gdStr(sd.target_unit_id ?? summary.target_unit_id ?? '');
  if (!truthy(summary.is_allocation_11e ?? false)) return unported('10e (plan §10.1)', 'ShootingPhase._process_apply_saves_ai_atomic 10e save summary (apply_save_damage)');
  thisDiffs.push(...(arrOf(summary.diffs) as Change[]));
  thisDiffs.push(...applyDefenderSaveCommandReroll(sp, summary, sd));
  thisCas = gdInt(summary.casualties ?? 0);
  sp.log(`${gdStr(sd.target_unit_name ?? tid)}: ${gdInt(summary.saves_passed ?? 0)} saves passed, ${gdInt(summary.saves_failed ?? 0)} failed → ${thisCas} casualties (defender allocated)`);
  if (thisCas > 0 && tid !== '') sp.applyNow(checkBodyguardDestroyed({ ctx: sp.ctx, state: sp.state }, tid).diffs);
  for (const blk of normalizeAllocation11eDice(summary, { target_unit_name: sd.target_unit_name ?? tid, weapon_name: sd.weapon_name ?? '' })) {
    L.dice_log.push(blk);
    sp.emit('dice_rolled', blk);
  }
  if (thisDiffs.length > 0) sp.emit('shooting_damage_applied', { shooter_id: L.active_shooter_id, diffs: dup(thisDiffs) });
  L.pending_save_data.shift();
  ctx.accumulated_changes = [...arrOf(ctx.accumulated_changes), ...thisDiffs];
  ctx.total_casualties = gdInt(ctx.total_casualties ?? 0) + thisCas;
  rs.ai_ctx = ctx;
  if (L.pending_save_data.length > 0) {
    const next = L.pending_save_data[0] as Dict;
    const saveDataList = [next];
    stampSaveBroadcastId(saveDataList, generateSaveBroadcastId(sp));
    sp.log(`AI attack: awaiting defender saves (${gdStr(next.weapon_name ?? '')} vs ${gdStr(next.target_unit_name ?? '')})...`);
    sp.emit('saves_required', { save_data_list: dup(saveDataList), decider: sp.defendingPlayerForSaveData(saveDataList) });
    return createResult(true, thisDiffs, 'Awaiting defender save resolution (next batch)', { save_data_list: dup(saveDataList) });
  }
  return sp.finalizeAiShoot(gdStr(ctx.unit_id ?? L.active_shooter_id), gdInt(ctx.rng_seed ?? -1), dup(arrOf(ctx.accumulated_changes)) as Change[], arrOf(ctx.all_dice), gdInt(ctx.total_casualties ?? 0), arrOf(ctx.save_data_list_full), arrOf(ctx.hazardous_weapons), arrOf(ctx.one_shot_diffs) as Change[], true);
}

// ── CONTINUE_SEQUENCE / COMPLETE_SHOOTING_FOR_UNIT (ShootingPhase.gd:6693-6813, 7813) ──

export function validateContinueSequence(sp: ShootingPhase): Validation {
  const rs = sp.L.resolution_state as Dict;
  if (!['sequential', 'sequential_staged', 'fast'].includes(gdStr(rs.mode ?? ''))) return { valid: false, errors: ['Not in sequential mode'] };
  if (gdInt(rs.current_index ?? 0) >= arrOf(rs.weapon_order).length) return { valid: false, errors: ['No more weapons to resolve'] };
  return { valid: true, errors: [] };
}

/** _process_continue_sequence (ShootingPhase.gd:7813). */
export function processContinueSequence(sp: ShootingPhase, action: Action): ProcessResult {
  const rs = sp.L.resolution_state as Dict;
  const updated = arrOf(payloadOf(action).weapon_order);
  if (updated.length > 0) {
    const currentIndex = gdInt(rs.current_index ?? 0);
    const original = arrOf(rs.weapon_order);
    const order: Dict[] = [];
    for (let i = 0; i < currentIndex; i++) if (i < original.length) order.push(original[i]);
    order.push(...updated);
    rs.weapon_order = order;
  }
  return resolveNextWeapon(sp);
}

export function validateCompleteShootingForUnit(sp: ShootingPhase, action: Action): Validation {
  const unitId = gdStr(action.actor_unit_id ?? '');
  if (unitId === '') return { valid: false, errors: ['Missing actor_unit_id'] };
  if (unitId !== sp.L.active_shooter_id) return { valid: false, errors: ['Unit is not the active shooter'] };
  return { valid: true, errors: [] };
}

/** _process_complete_shooting_for_unit (ShootingPhase.gd:6722). */
export function processCompleteShootingForUnit(sp: ShootingPhase, action: Action): ProcessResult {
  const L = sp.L;
  const unitId = gdStr(action.actor_unit_id ?? '');
  sp.clearFiringDeckLoan(unitId);
  const changes: Change[] = [{ op: 'set', path: `units.${unitId}.flags.has_shot`, value: true }, sp.hiddenShotStamp(unitId)];
  // Issue #386 Big Booms (ShootingPhase.gd:6747-6759): D3 mortal wounds per struck unit.
  if (L._big_booms_pending.length > 0) {
    const bb = bigBoomsMortalWounds({ ctx: sp.ctx, state: sp.state }, action as Dict, L._big_booms_pending as Dict[]);
    changes.push(...bb.diffs);
    for (const l of bb.log) sp.log(l);
    L._big_booms_pending = [];
  }
  L.units_that_shot.push(unitId);
  const targeted: string[] = [];
  for (const ca of L.confirmed_assignments as Dict[]) {
    const tid = gdStr(ca.target_unit_id ?? '');
    if (tid !== '' && !targeted.includes(tid)) targeted.push(tid);
  }
  const shooterId = L.active_shooter_id;
  recordCompletedWeaponsToPhaseLog(sp, shooterId);
  for (const e of L.phase_shooting_log as Dict[]) {
    if ((e.shooter_unit_id ?? '') !== shooterId) continue;
    const tid = gdStr(e.target_unit_id ?? '');
    if (tid !== '' && !targeted.includes(tid)) targeted.push(tid);
  }
  L.active_shooter_id = '';
  L.confirmed_assignments = [];
  L.resolution_state = {};
  L.pending_save_data = [];
  L._targets_hit_by_shooter = {};
  sp.log(`Shooting complete for unit ${unitId}`);
  sp.emit('shooting_resolved', { shooter_id: shooterId, target_unit_id: '', casualties: 0 });
  const swift = checkSwiftAsTheEagle(sp, shooterId, targeted);
  if (truthy(swift.available)) {
    sp.applyNow(changes);
    L.awaiting_swift_as_eagle = true;
    L.swift_as_eagle_pending_unit = swift.unit_id;
    L.swift_as_eagle_move_inches = swift.move_inches;
    L.swift_as_eagle_pending_strat = gdStr(swift.strat_name ?? 'SWIFT AS THE EAGLE');
    sp.log(`${L.swift_as_eagle_pending_strat} available for ${gdStr(swift.unit_name)} — D6" Normal move (rolled ${gdInt(swift.move_inches)}")`);
    return createResult(true, changes, `${L.swift_as_eagle_pending_strat} available`, { swift_as_eagle_available: true, unit_id: swift.unit_id, move_inches: swift.move_inches, unit_name: swift.unit_name, strat_name: L.swift_as_eagle_pending_strat });
  }
  return createResult(true, changes, 'Shooting complete');
}

/**
 * _check_swift_as_the_eagle (ShootingPhase.gd:8183): the defender's SWIFT AS
 * THE EAGLE (Custodes) / GO GET 'EM! (Orks) faction stratagem after an enemy
 * shot at its unit; rolls the phase's persistent _rng (port-inventory §6 N6).
 */
export function checkSwiftAsTheEagle(sp: ShootingPhase, shooterId: string, targeted: string[]): Dict {
  const result: Dict = { available: false, unit_id: '', unit_name: '', move_inches: 0, strat_name: 'Swift as the Eagle' };
  if (targeted.length === 0) return result;
  const shooter = sp.getUnit(shooterId);
  if (Object.keys(shooter).length === 0) return result;
  const owner = gdInt(shooter.owner ?? 0);
  const defending = owner === 2 ? 1 : 2;
  for (const stratName of ['SWIFT AS THE EAGLE', "GO GET 'EM!"]) {
    let sid = findFactionStratagemByName(sp.ctx, sp.state, defending, stratName);
    if (sid === '') sid = findFactionStratagemByName(sp.ctx, sp.state, defending, stratName.replace("'", '\u2019'));
    if (sid === '') continue;
    if (!canUseStratagem(sp.ctx, sp.state, defending, sid).can_use) continue;
    for (const tid of targeted) {
      const unit = sp.getUnit(tid);
      if (Object.keys(unit).length === 0) continue;
      if (gdInt(unit.owner ?? 0) !== defending) continue;
      if (truthy(dictOf(unit.flags).battle_shocked ?? false)) continue;
      const kws = arrOf(dictOf(unit.meta).keywords).map((k) => gdStr(k).toUpperCase());
      const eligible = stratName === 'SWIFT AS THE EAGLE' ? kws.includes('ADEPTUS CUSTODES') && !kws.includes('VEHICLE') : kws.includes('BOYZ');
      if (!eligible) continue;
      if (!arrOf(unit.models).some((m: Dict) => truthy(m.alive ?? true))) continue;
      // The phase's persistent _rng (`_rng.randi_range`).
      const rng = sp.L._rng === null ? sp.ctx.seeds.make() : loadRng(sp.L._rng);
      let d6 = rng.randiRange(1, 6);
      if (stratName === "GO GET 'EM!" && unitCountsAs10(unit)) {
        const d6b = rng.randiRange(1, 6);
        sp.log(`GO GET 'EM!: 10+ models — rolled ${d6} and ${d6b}, using ${Math.max(d6, d6b)}`);
        d6 = Math.max(d6, d6b);
      }
      sp.L._rng = saveRng(rng);
      result.available = true;
      result.unit_id = tid;
      result.unit_name = dictOf(unit.meta).name ?? tid;
      result.move_inches = d6;
      result.strat_name = stratName;
      return result;
    }
  }
  return result;
}

/** FactionAbilityManager.unit_counts_as_10 (Green Tide): flags.effect_counts_as_10, or 10+ alive models. */
export function unitCountsAs10(unit: Dict): boolean {
  if (truthy(dictOf(unit.flags)[FLAG_COUNTS_AS_10] ?? false)) return true;
  return arrOf(unit.models).filter((m: Dict) => truthy(m.alive ?? true)).length >= 10;
}

/** _validate_use_swift_as_the_eagle / _validate_decline_swift_as_the_eagle (ShootingPhase.gd:8261, 8266). */
export function validateSwiftAsTheEagle(sp: ShootingPhase): Validation {
  if (!truthy(sp.L.awaiting_swift_as_eagle) || sp.L.swift_as_eagle_pending_unit === '') return { valid: false, errors: ['No Swift as the Eagle pending'] };
  return { valid: true, errors: [] };
}

/**
 * _process_use_swift_as_the_eagle (ShootingPhase.gd:8271): the owner's
 * StratagemManager.use_stratagem (CP + usage, applied in place by the
 * stratagem layer; its result is ignored, as Godot), then the move flags.
 */
export function processUseSwiftAsTheEagle(sp: ShootingPhase): ProcessResult {
  const L = sp.L;
  const unitId = L.swift_as_eagle_pending_unit;
  const moveInches = L.swift_as_eagle_move_inches;
  const unit = sp.getUnit(unitId);
  const unitName = gdStr(dictOf(unit.meta).name ?? unitId);
  const owner = gdInt(unit.owner ?? 0);
  let sid = findFactionStratagemByName(sp.ctx, sp.state, owner, L.swift_as_eagle_pending_strat);
  if (sid === '') sid = findFactionStratagemByName(sp.ctx, sp.state, owner, L.swift_as_eagle_pending_strat.replace("'", '\u2019'));
  if (sid !== '') useStratagem(sp.ctx, sp.state, sp.tx, owner, sid, unitId);
  const changes: Change[] = [
    { op: 'set', path: `units.${unitId}.flags.effect_swift_as_the_eagle`, value: true },
    { op: 'set', path: `units.${unitId}.flags.swift_eagle_move_remaining`, value: moveInches },
  ];
  sp.log(`SWIFT AS THE EAGLE: ${unitName} can make a Normal move of up to ${moveInches}" (D6 rolled ${moveInches})`);
  L.awaiting_swift_as_eagle = false;
  L.swift_as_eagle_pending_unit = '';
  L.swift_as_eagle_move_inches = 0;
  return createResult(true, changes, `Swift as the Eagle activated — ${moveInches}" move`);
}

/** _process_decline_swift_as_the_eagle (ShootingPhase.gd:8302). */
export function processDeclineSwiftAsTheEagle(sp: ShootingPhase): ProcessResult {
  const L = sp.L;
  const unitName = gdStr(dictOf(sp.getUnit(L.swift_as_eagle_pending_unit).meta).name ?? L.swift_as_eagle_pending_unit);
  sp.log(`SWIFT AS THE EAGLE: ${unitName} declines reactive move`);
  L.awaiting_swift_as_eagle = false;
  L.swift_as_eagle_pending_unit = '';
  L.swift_as_eagle_move_inches = 0;
  return createResult(true, [], 'Swift as the Eagle declined');
}
