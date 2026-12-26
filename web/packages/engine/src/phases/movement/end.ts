// MovementPhase.gd end of phase (checklist 2.12): END_MOVEMENT (09.02: every
// unselected unit remains stationary), the end-of-Movement RAPID INGRESS
// prompt (15.07), _complete_movement_phase (14.02.01 objective control, the
// codex end-of-Movement rules, the movement_phase_end windows of both
// players — FIRE OVERWATCH 15.08 — then phase_completed), and the FIRE
// OVERWATCH snap-shooting follow-up (15.09) through the attack pipeline
// (src/attack, 2.6). Lines 1088-1170, 2165-2710, 4922-4961, 5827-5947,
// 6020-6373.
//
// MissionManager.check_all_objectives() (phase_end = true) runs where Godot
// called it, inside the action (port-inventory §6 N14).

import type { Change } from '../../core/diff.ts';
import type { Action, ProcessResult } from '../../core/registry.ts';
import { completePhase } from '../../core/phase-machine.ts';
import { godotDefect } from '../../engine/defects.ts';
import { str as gdStr } from '../../compat/format.ts';
import { UnitStatus } from '../../state/schema.ts';
import { applyObjectiveCheck } from '../../missions/hooks.ts';
import { openStratagemWindowBothPlayers, finishWindowFollowup, consumeWindowResultExtra, consumeWindowDiffs } from '../../engine/windows/queue.ts';
import { base as windowBase, setBase, getPendingStratagemWindowDecider } from '../../engine/windows/state.ts';
import type { WindowEntry } from '../../engine/windows/state.ts';
import { canUseStratagem, fireOverwatchShooterReason11e } from '../../stratagems/validate.ts';
import { stratagemRules } from '../../stratagems/deps.ts';
import { useStratagem } from '../../stratagems/use.ts';
import { setOutOfPhaseActive } from '../../stratagems/effects.ts';
import { createAttackEnv } from '../../attack/env.ts';
import { buildSnapAssignments11e, snapShootingTargets11e } from '../../attack/overwatch.ts';
import { resolveShoot, resolveShootUntilWounds } from '../../attack/ranged.ts';
import { hazardGameLogLine, resolveHazardousCheck } from '../../damage/hazardous.ts';
import { normalizeAllocation11eDice } from '../../damage/allocation-11e.ts';
import { checkBodyguardDestroyed } from '../../rules/attachments.ts';
import { executeCommandReroll, isCommandRerollAvailable } from '../../stratagems/core/shooting-command.ts';
import { resolveAllocateSaves } from '../../damage/allocate-saves.ts';
import type { AllocateSavesPayload } from '../../damage/allocate-saves.ts';
import { applySetDiffsToBoard } from '../shooting/phase.ts';
import { getWeaponProfile } from '../../weapons/catalog.ts';
import { attachedUnitComponentIds, attachedUnitTargetId } from '../../rules/attached.ts';
import { getShootingType } from '../../rules/shootingtypes/index.ts';
import { loadoutOf } from '../../stratagems/live-rules.ts';
import { currentPlayer, getUnit, isEmpty, unitsForPlayer, isUnitDestroyedCheck } from '../base.ts';
import { unported } from '../unported.ts';
import { result, logPhase } from './context.ts';
import type { MCtx } from './context.ts';
import { activeMoves, appendDiceLog, ml, mlGet, setMl } from './local.ts';
import type { Dict } from './local.ts';
import { remainStationaryChanges, withEnemyEndedMove } from './moves.ts';
import { cloneStructured } from '../../core/structured-clone.ts';
import { gameLog } from '../../core/game-log.ts';

const truthy = (v: unknown): boolean => v !== null && v !== undefined && v !== false && v !== 0 && v !== '';
const gdInt = (v: unknown): number => Math.trunc(Number(v ?? 0)) || 0;

/** MovementPhase.get_units_requiring_selection (09.02). */
export function unitsRequiringSelection(m: MCtx, player: number): string[] {
  const out: string[] = [];
  const units = (m.state.units ?? {}) as Dict;
  const moves = activeMoves(m.state);
  for (const id of Object.keys(units)) {
    const u = units[id] as Dict;
    if (gdInt(u.owner) !== player) continue;
    if (isUnitDestroyedCheck(u)) continue;
    if (gdInt(u.status) !== UnitStatus.DEPLOYED) continue;
    if (u.embarked_in !== null && u.embarked_in !== undefined) continue;
    if (u.attached_to !== null && u.attached_to !== undefined && gdStr(u.attached_to) !== '') continue;
    if (((u.meta?.keywords ?? []) as unknown[]).includes('AIRCRAFT')) continue;
    if (truthy(u.flags?.moved ?? false) || truthy(u.flags?.movement_active ?? false)) continue;
    if (Object.prototype.hasOwnProperty.call(moves, id)) continue;
    out.push(id);
  }
  return out;
}

/** MovementPhase.get_end_movement_remain_stationary_changes. */
export function endMovementRemainStationaryChanges(m: MCtx, player: number): Change[] {
  const changes: Change[] = [];
  for (const id of unitsRequiringSelection(m, player)) {
    const u = getUnit(m.state, id);
    logPhase(m, () => `[09.02] ${gdStr(u.meta?.name ?? id)} was not selected to move — it remains stationary (09.04)`);
    changes.push(...remainStationaryChanges(m, id, u));
  }
  return changes;
}

/** MovementPhase._validate_end_movement. */
export function validateEndMovement(m: MCtx, _action: Action): Dict {
  const player = currentPlayer(m.state);
  const forced = m.ctx.codex.concat('pending_forced_ingress', { ctx: m.ctx, state: m.state }, player) as unknown[];
  if (forced.length > 0) return { valid: false, errors: [`${forced.map((x) => gdStr(getUnit(m.state, gdStr(x)).meta?.name ?? x)).join(', ')} must make an ingress move this phase (Archeotech Teleport-shunter) — set it up from reserves first`] };
  logPhase(m, '=== END_MOVEMENT VALIDATION START ===');
  const moves = activeMoves(m.state);
  for (const id of Object.keys(moves)) {
    const md = moves[id] as Dict;
    const unit = getUnit(m.state, id);
    if (!truthy(unit.flags?.moved ?? false)) {
      if ((md.staged_moves ?? []).length === 0 && (md.model_moves ?? []).length === 0) continue;
      logPhase(m, '=== END_MOVEMENT VALIDATION FAILED ===');
      return { valid: false, errors: ['There are active moves that need to be confirmed or reset'] };
    }
  }
  for (const [id, u] of unitsForPlayer(m.state, player)) {
    if (truthy(u.flags?.movement_active ?? false) && !truthy(u.flags?.moved ?? false)) {
      logPhase(m, () => `  → BLOCKING (via GameState): Unit ${id} has movement_active=true but moved=false`);
      return { valid: false, errors: ['There are active moves that need to be confirmed or reset'] };
    }
  }
  logPhase(m, '=== END_MOVEMENT VALIDATION PASSED ===');
  return { valid: true, errors: [] };
}

/** MovementPhase._process_end_movement. */
export function processEndMovement(m: MCtx, _action: Action): ProcessResult {
  logPhase(m, '=== PROCESSING END_MOVEMENT ===');
  const changes: Change[] = [];
  const player = currentPlayer(m.state);
  const rs = endMovementRemainStationaryChanges(m, player);
  if (rs.length > 0) {
    m.tx.apply('mid_action', rs);
    changes.push(...rs);
  }
  for (const [id, u] of unitsForPlayer(m.state, player)) {
    if (truthy(u.flags?.movement_active ?? false)) {
      logPhase(m, () => `Cleaning up stale movement_active flag for unit ${id}`);
      changes.push({ op: 'remove', path: `units.${id}.flags.movement_active` });
    }
  }
  return continueEndMovementRapidIngress(m, changes);
}

/** MovementPhase._continue_end_movement_rapid_ingress (T4-7, 15.07). */
export function continueEndMovementRapidIngress(m: MCtx, changes: Change[]): ProcessResult {
  const defender = currentPlayer(m.state) === 1 ? 2 : 1;
  if (gdInt(m.state.meta?.battle_round ?? 1) >= 2 && canUseStratagem(m.ctx, m.state, defender, 'rapid_ingress').can_use) {
    const eligible = rapidIngressEligibleUnits(m, defender);
    if (eligible.length > 0) {
      setMl(m.tx, '_awaiting_rapid_ingress', true);
      setMl(m.tx, '_rapid_ingress_player', defender);
      setMl(m.tx, '_rapid_ingress_eligible_units', eligible);
      logPhase(m, () => `RAPID INGRESS available for Player ${defender} (${eligible.length} eligible reserve units)`);
      m.tx.emit({ type: 'decision_required', kind: 'rapid_ingress', player: defender, data: { eligible_units: cloneStructured(eligible) } });
      return result(true, changes, '', { trigger_rapid_ingress: true, awaiting_rapid_ingress: true, rapid_ingress_player: defender, rapid_ingress_eligible_units: eligible });
    }
  }
  logPhase(m, 'Ending Movement Phase - emitting phase_completed signal');
  return completeMovementPhase(m, changes);
}

/** MovementPhase._get_rapid_ingress_eligible_units (15.07). */
export function rapidIngressEligibleUnits(m: MCtx, player: number): Dict[] {
  const out: Dict[] = [];
  const units = (m.state.units ?? {}) as Dict;
  for (const id of Object.keys(units)) {
    const u = units[id] as Dict;
    if (u.owner != player || u.status != UnitStatus.IN_RESERVES) continue;
    const att = u.attached_to;
    if (att !== null && att !== undefined && att !== '') continue;
    const reserveType = Object.prototype.hasOwnProperty.call(u, 'reserve_type') ? u.reserve_type : 'strategic_reserves';
    if (((u.meta?.keywords ?? []) as unknown[]).some((k) => gdStr(k).toUpperCase() === 'AIRCRAFT')) {
      logPhase(m, () => `[11e 15.07] ${id} is AIRCRAFT — not offered RAPID INGRESS`);
      continue;
    }
    if (u.embarked_in !== null && u.embarked_in !== undefined) continue;
    if (truthy(u.flags?.battle_shocked ?? false)) {
      logPhase(m, () => `[11e 15.07] ${id} is battle-shocked — not offered RAPID INGRESS`);
      continue;
    }
    // GODOT DEFECT AI4-RI-NULLPOS: Godot offers every IN_RESERVES unit, also one whose models are all dead (a reserve
    // unit destroyed for not arriving by the end of battle round 3 keeps status IN_RESERVES). Fixed behind the switch:
    // a unit with no alive model has nothing to set up and is not offered (Z2 g70 seq 439).
    if (!godotDefect(m.ctx, 'AI4-RI-NULLPOS') && !((u.models ?? []) as Dict[]).some((mo) => (mo.alive ?? true) !== false)) {
      logPhase(m, () => `[11e 15.07] ${id} has no models left — not offered RAPID INGRESS (AI4-RI-NULLPOS fixed)`);
      continue;
    }
    let name = gdStr(u.meta?.name ?? id);
    for (const cid of (u.attachment_data?.attached_characters ?? []) as unknown[]) {
      const cu = getUnit(m.state, gdStr(cid));
      if ((cu.status ?? 0) == UnitStatus.IN_RESERVES) name += ' + ' + gdStr(cu.meta?.name ?? cid);
    }
    out.push({ unit_id: id, unit_name: name, reserve_type: reserveType });
  }
  return out;
}

/**
 * MovementPhase._complete_movement_phase: every path that ends the phase.
 * Objective control first (14.02.01), the codex end-of-Movement rules, the
 * movement_phase_end windows (active player first), then phase_completed.
 */
export function completeMovementPhase(m: MCtx, changes: Change[]): ProcessResult {
  const out: Change[] = [...changes];
  if (!ml(m.state)._ork11e_phase_end_windows_done) {
    setMl(m.tx, '_ork11e_phase_end_windows_done', true);
    applyObjectiveCheck(m.ctx, m.state, m.tx, 'mid_action');
    // on_movement_phase_end: THIEVIN' SCAVENGERS (OrkAbilities11e), Vanguard Ambushers (SMDetachmentsA),
    // RAISE THE BANNER (SMAbilitiesB / SMAbilitiesC) — one hook, Godot's call order.
    const endDiffs = m.ctx.codex.each('on_movement_phase_end', { ctx: m.ctx, state: m.state }, currentPlayer(m.state));
    if (endDiffs.length > 0) {
      m.tx.apply('mid_action', endDiffs);
      out.push(...endDiffs);
    }
    const wctx = { phase: 'movement', engaged_at_phase_start: Object.keys(ml(m.state)._engagement_at_phase_start ?? {}) };
    if (openStratagemWindowBothPlayers(m.w, 'movement_phase_end', wctx, '_resume_after_movement_phase_end')) {
      logPhase(m, () => `Movement phase end waits for Player ${getPendingStratagemWindowDecider(m.state)}'s movement_phase_end stratagem decision`);
      out.push(...consumeWindowDiffs(m.w));
      const paused = result(true, out);
      mergeMissing(paused, consumeWindowResultExtra(m.w));
      return paused;
    }
    // out.append_array(consume_window_diffs()) (MovementPhase.gd:5847 / :5851): what the synchronous (AI) uses applied
    // goes into the result. GODOT DEFECT Z1-M1: phase_completed is emitted inside the action, so the phase exit
    // (StratagemManager.on_phase_end -> the codex clear) erases the effect flag before the result is applied again
    // after the transition; the flag a synchronous movement_phase_end use set (DUBIOUS RESTRAINT, IMPENETRABLE
    // BASTION) therefore stays. The pipeline re-applies the result the same way, so carrying the diffs is enough.
    // GODOT DEFECT Z1-M1 fixed: the uses' diffs are already applied (the tx); left out of the result, the phase exit's
    // clear holds.
    const syncDiffs = consumeWindowDiffs(m.w);
    if (godotDefect(m.ctx, 'Z1-M1')) out.push(...syncDiffs);
    const extra = consumeWindowResultExtra(m.w);
    out.push(...snapEndOfPhaseCleanup(m));
    applyObjectiveCheck(m.ctx, m.state, m.tx, 'mid_action');
    completePhase(m.ctx, m.state, m.tx);
    const r = result(true, out);
    mergeMissing(r, extra);
    return r;
  }
  completePhase(m.ctx, m.state, m.tx);
  return result(true, out);
}

function mergeMissing(r: ProcessResult, extra: Dict): void {
  for (const k of Object.keys(extra)) if (!Object.prototype.hasOwnProperty.call(r, k)) r[k] = extra[k];
}

/** Resume: movement_phase_end windows answered. */
export function resumeAfterMovementPhaseEnd(m: MCtx): ProcessResult {
  logPhase(m, 'movement_phase_end windows answered — ending the Movement phase');
  const cleanup = snapEndOfPhaseCleanup(m);
  applyObjectiveCheck(m.ctx, m.state, m.tx, 'mid_action');
  completePhase(m.ctx, m.state, m.tx);
  return result(true, cleanup);
}

/** MovementPhase._snap_end_of_phase_cleanup: lift the 15.09 AFTER SHOOTING action lock at the end of the phase. */
export function snapEndOfPhaseCleanup(m: MCtx): Change[] {
  const diffs: Change[] = [];
  for (const uid of (ml(m.state)._snap_after_shooting_units ?? []) as string[]) {
    if (!Object.prototype.hasOwnProperty.call(m.state.units ?? {}, uid)) continue;
    diffs.push({ op: 'set', path: `units.${uid}.flags.cannot_start_action`, value: false });
  }
  setMl(m.tx, '_snap_after_shooting_units', []);
  if (diffs.length > 0) {
    m.tx.apply('mid_action', diffs);
    logPhase(m, () => `[11e 15.09] end of phase — snap shooters may start actions again (${diffs.length} unit(s))`);
  }
  return diffs;
}

// ── FIRE OVERWATCH (15.08) snap-shooting follow-up (15.09) ─────────────

/** The defender allocates the snap shot's wounds itself: a human seat (ShootingPhase._should_pause_for_human_saves). */
function snapDefenderAllocates(m: MCtx, defender: number): boolean {
  if (defender <= 0) return false;
  if (m.ctx.seats.isAi(defender)) return false;
  if (m.ctx.seats.networked) return true;
  return !m.ctx.settings.autoAllocateWounds;
}

/** One FIRE OVERWATCH game-log line (GameEventLog is UI; the lines ride the result). */
function snapGameLog(m: MCtx, text: string): void {
  const lines = (m.w.run.resultExtra.fire_overwatch_log_lines ?? []) as string[];
  lines.push(text);
  m.w.run.resultExtra.fire_overwatch_log_lines = lines;
}

/** A deep copy of the state as GameState.create_snapshot() (the board resolve_shoot writes in place). */
function snapshotBoard(state: Dict): Dict {
  const { history: _h, phase_log: _p, ...rest } = state;
  return cloneStructured(rest);
}

/**
 * MovementPhase._resolve_snap_shooting_followup: the defender's unit snap-
 * shoots the chosen enemy unit. Returns true when the phase pauses for a
 * human defender's saves (05.03).
 */
export function resolveSnapShootingFollowup(m: MCtx, player: number, followup: Dict): boolean {
  const shooterId = gdStr(followup.shooter_unit_id ?? '');
  const targetId = gdStr(followup.target_unit_id ?? '');
  const source = gdStr(followup.source ?? 'FIRE OVERWATCH');
  const env = createAttackEnv(m.ctx, m.state, loadoutOf(m.ctx));
  const board = snapshotBoard(m.state);
  const reason = fireOverwatchShooterReason11e(m.ctx, board, stratagemRules(m.ctx), player, shooterId);
  const targetOk = snapShootingTargets11e(env, shooterId, board).some((t) => gdStr(t.unit_id ?? '') === targetId);
  if (reason !== '' || !targetOk) {
    m.ctx.logger.error(() => `[StratagemWindow] ${source}: snap shooting ${shooterId} -> ${targetId} refused (${reason !== '' ? reason : 'not a legal snap-shooting target (15.09)'})`);
    return false;
  }
  const shooterName = unitDisplayName(m, shooterId);
  const targetName = unitDisplayName(m, targetId);
  const assignments = buildSnapAssignments11e(env, shooterId, targetId, board);
  if (assignments.length === 0) {
    const msg = `${source}: ${shooterName} has no weapon that can see ${targetName} and has it in range — no attacks`;
    logPhase(m, msg);
    snapGameLog(m, msg);
    return false;
  }
  const names = assignments.map((a) => `${gdStr(getWeaponProfile(gdStr(a.weapon_id), board, { legacy: loadoutOf(m.ctx).legacy }).name ?? a.weapon_id)} x${(a.model_ids ?? []).length}`);
  logPhase(m, () => `[11e 15.09] ${source}: P${player} ${shooterName} snap-shoots ${targetName} with ${names.join(', ')}`);
  snapGameLog(m, '>>> FIRE OVERWATCH <<<');
  snapGameLog(m, `P${player}: ${shooterName} fires at ${targetName} (snap shooting — only unmodified 6s hit, no hit re-rolls)`);
  const headId = attachedUnitTargetId(shooterId, board);
  const defender = gdInt(getUnit(m.state, targetId).owner);
  const components = attachedUnitComponentIds(shooterId, board).map(String);
  const snap: Dict = { player, defender, shooter_id: shooterId, head_id: headId, target_id: targetId, source, shooter_name: shooterName, target_name: targetName, components, batches: [], index: 0, dice: [], diffs: [], hazardous_weapons: [], log_text: '' };
  setOutOfPhaseActive(m.state, m.tx, true, player, shooterId);
  const shootAction = { type: 'SHOOT', actor_unit_id: headId, payload: { assignments, overwatch: true, shooting_type: 'snap' } };
  if (snapDefenderAllocates(m, defender)) {
    // 05.03 SAVE ROLLS: "The opposing player resolves the following sequence" (create groups,
    // allocation order, save rolls) — the same interactive 11e allocation the Shooting phase
    // uses. Roll the hits and wounds now; the defender allocates each wound batch (APPLY_SAVES).
    const uw = resolveShootUntilWounds(env, shootAction, board, m.ctx.seeds.make()) as Dict;
    setOutOfPhaseActive(m.state, m.tx, false);
    const pre = cloneStructured((uw.one_shot_diffs ?? []) as Change[]);
    if (pre.length > 0) {
      m.tx.apply('window_followup', pre);
      m.w.run.syncDiffs.push(...pre);
    }
    snap.dice = cloneStructured((uw.dice ?? []) as Dict[]);
    snap.diffs = pre;
    snap.hazardous_weapons = cloneStructured((uw.hazardous_weapons ?? []) as Dict[]);
    snap.log_text = gdStr(uw.log_text ?? '');
    const batches = cloneStructured((uw.save_data_list ?? []) as Dict[]);
    snap.batches = batches;
    setMl(m.tx, '_snap_saves', snap);
    if (batches.length === 0) {
      logPhase(m, () => `[11e 15.09] ${source}: no wounds — nothing for Player ${defender} to allocate`);
      snapFinish(m);
      return false;
    }
    setMl(m.tx, 'pending_save_data', [cloneStructured(batches[0])]);
    m.w.run.resultExtra.save_data_list = [cloneStructured(batches[0])];
    m.w.run.resultExtra.fire_overwatch_awaiting_saves = true;
    logPhase(m, () => `[11e 05.03] ${source}: ${batches.length} wound batch(es) — Player ${defender} allocates the wounds`);
    m.tx.emit({ type: 'phase_signal', name: 'saves_required', data: { save_data_list: [cloneStructured(batches[0])], decider: defender } });
    return true;
  }
  const res = resolveShoot(env, shootAction, board, m.ctx.seeds.make());
  setOutOfPhaseActive(m.state, m.tx, false);
  const shotDiffs = (res.diffs ?? []) as Change[];
  if (shotDiffs.length > 0) m.tx.apply('window_followup', shotDiffs);
  m.w.run.syncDiffs.push(...shotDiffs);
  snap.dice = cloneStructured(res.dice ?? []);
  snap.diffs = cloneStructured(shotDiffs);
  snap.log_text = gdStr(res.log_text ?? '');
  setMl(m.tx, '_snap_saves', snap);
  snapFinish(m);
  return false;
}

function unitDisplayName(m: MCtx, unitId: string): string {
  const u = getUnit(m.state, unitId);
  return gdStr(u.meta?.display_name ?? u.meta?.name ?? unitId);
}

/** MovementPhase._snap_finish: 15.09 AFTER SHOOTING, the summary, the result extras, SENTINEL PROTOCOLS re-offer. */
export function snapFinish(m: MCtx): Change[] {
  const st = mlGet(m.state, '_snap_saves');
  setMl(m.tx, '_snap_saves', {});
  setMl(m.tx, 'pending_save_data', []);
  const out: Change[] = [];
  const dice = cloneStructured((st.dice ?? []) as Dict[]);
  // [HAZARDOUS] after the saves (the interactive path stops before them; resolve_shoot already
  // rolled it on the automatic path): on GameState.create_snapshot(), make_rng() per weapon.
  for (const hw of (st.hazardous_weapons ?? []) as Dict[]) {
    const haz = resolveHazardousCheck({ ctx: m.ctx, state: m.state }, gdStr(st.head_id ?? ''), gdStr(hw.weapon_id ?? ''), gdInt(hw.models_that_fired ?? 0), snapshotBoard(m.state), m.ctx.seeds.make(), { legacy: loadoutOf(m.ctx).legacy });
    if (haz.hazardous_triggered) out.push(...(haz.diffs as Change[]));
    dice.push(...(haz.dice as Dict[]));
  }
  const after = mlGet(m.state, '_snap_after_shooting_units') as string[];
  const snapType = getShootingType('snap')!;
  for (const gid of (st.components ?? []) as string[]) {
    out.push(...snapType.afterShootingEffects(gid));
    if (!after.includes(gid)) after.push(gid);
  }
  setMl(m.tx, '_snap_after_shooting_units', after);
  if (out.length > 0) m.tx.apply('window_followup', out);
  m.w.run.syncDiffs.push(...out);
  const allDiffs = [...((st.diffs ?? []) as Change[]), ...out];
  const shooterId = gdStr(st.shooter_id ?? '');
  const targetId = gdStr(st.target_id ?? '');
  // Through the recorder: every line also rides the result to the network client's Game Log (_snap_game_log).
  logOverwatchResultsToGameLog((text) => snapGameLog(m, text), dice, allDiffs, (st.components ?? []) as string[]);
  const summary = snapShootingSummary(gdStr(st.source ?? 'FIRE OVERWATCH'), gdStr(st.shooter_name ?? ''), gdStr(st.target_name ?? ''), dice, allDiffs, targetId, (st.components ?? []) as string[]);
  logPhase(m, summary);
  const log = mlGet(m.state, 'dice_log');
  log.push(...dice);
  setMl(m.tx, 'dice_log', log);
  const extra = m.w.run.resultExtra;
  extra.fire_overwatch_used = true;
  extra.fire_overwatch_unit_id = shooterId;
  extra.fire_overwatch_target_id = targetId;
  extra.fire_overwatch_summary = summary;
  extra.dice = dice;
  extra.log_text = gdStr(st.log_text ?? '');
  if (gdStr(st.source ?? 'FIRE OVERWATCH') === 'FIRE OVERWATCH') {
    const re = (m.ctx.codex.first('fire_overwatch_reoffer', { ctx: m.ctx, state: m.state }, gdInt(st.player), { phase: 'movement', engaged_at_phase_start: Object.keys(ml(m.state)._engagement_at_phase_start ?? {}) }) ?? {}) as Dict;
    if (Object.keys(re).length > 0) setBase(m.w, '_window_queue', [re as WindowEntry, ...(windowBase(m.state)._window_queue as WindowEntry[])]);
  }
  m.tx.emit({ type: 'phase_signal', name: 'overwatch_result', data: { shooter_unit_id: shooterId, target_unit_id: targetId } });
  return out;
}

/**
 * MovementPhase._log_overwatch_results_to_game_log: the snap shot's hit / wound / save rolls,
 * the shooter's own [HAZARDOUS] rolls and the outcome, one Game Log line each. own_unit_ids: the
 * shooting unit's components — their models lost to their own [HAZARDOUS] check are not casualties.
 */
function logOverwatchResultsToGameLog(add: (text: string) => void, dice: readonly Dict[], diffs: readonly Change[], ownUnitIds: readonly string[]): void {
  let totalHits = 0;
  let totalWounds = 0;
  let totalFailedSaves = 0;
  for (const db of dice) {
    const context = gdStr(db.context ?? '');
    const weaponName = gdStr(db.weapon_name ?? '');
    const rollsStr = ((db.rolls_raw ?? []) as unknown[]).map((r) => gdStr(r)).join(', ');
    const threshold = db.threshold ?? '';
    const successes = gdInt(db.successes ?? 0);
    if (context === 'overwatch_to_hit' || context === 'to_hit') {
      totalHits += successes;
      add(`  ${weaponName} - Hit rolls: [${rollsStr}] vs ${gdStr(threshold)} (${successes} hit${successes === 1 ? '' : 's'})`);
    } else if (context === 'to_wound') {
      totalWounds += successes;
      add(`  ${weaponName} - Wound rolls: [${rollsStr}] vs ${gdStr(threshold)} (${successes} wound${successes === 1 ? '' : 's'})`);
    } else if (context === 'save' || context === 'save_roll') {
      // 10e blocks carry "fails"; the 11e allocation batch (normalize_allocation_11e_dice) "failed".
      const fails = gdInt(db.fails ?? db.failed ?? 0);
      const sv = gdStr(threshold) !== '' ? gdStr(threshold) : gdStr(db.sv ?? '');
      totalFailedSaves += fails;
      add(`  Save roll: [${rollsStr}] vs ${sv} (${fails > 0 ? 'failed!' : 'saved'})`);
    }
  }
  // LV2-G1: the overwatching unit's own [HAZARDOUS] roll(s), same wording as the Shooting phase.
  for (let hi = 0; hi < dice.length; hi++) {
    if (gdStr(dice[hi].context ?? '') !== 'hazardous_check') continue;
    const line = hazardGameLogLine(dice.slice(hi, hi + 2));
    if (line !== '') add('  ' + line);
  }
  let totalCasualties = 0;
  for (const d of diffs) {
    const path = gdStr(d.path ?? '');
    if (!(path.endsWith('.alive') && (d as Dict).value === false)) continue;
    if (ownUnitIds.length > 0 && path.startsWith('units.') && ownUnitIds.includes(path.split('.')[1] ?? '')) continue;
    totalCasualties += 1;
  }
  if (totalCasualties > 0) add(`  >>> ${totalCasualties} model${totalCasualties === 1 ? '' : 's'} destroyed! <<<`);
  else if (totalFailedSaves > 0) add(`  Result: ${totalFailedSaves} failed save${totalFailedSaves === 1 ? '' : 's'} — damage dealt, no models destroyed`);
  else if (totalWounds > 0) add('  Result: All wounds saved - no casualties');
  else if (totalHits > 0) add('  Result: Hits failed to wound');
  else add('  Result: No hits (only unmodified 6s hit)');
}

/** MovementPhase._snap_shooting_summary. */
function snapShootingSummary(source: string, shooterName: string, targetName: string, dice: Dict[], diffs: readonly Change[], targetId: string, components: readonly string[]): string {
  let hits = 0;
  let wounds = 0;
  for (const db of dice) {
    const c = gdStr(db.context ?? '');
    if (['to_hit', 'overwatch_to_hit', 'hit_roll', 'auto_hit'].includes(c)) hits += gdInt(db.successes ?? 0);
    else if (['to_wound', 'wound_roll'].includes(c)) wounds += gdInt(db.successes ?? 0);
  }
  let killed = 0;
  let own = 0;
  for (const d of diffs) {
    const path = gdStr(d.path ?? '');
    if (!(path.endsWith('.alive') && (d as Dict).value === false)) continue;
    const owner = path.startsWith('units.') ? path.split('.')[1] : '';
    if (owner !== '' && components.includes(owner)) own += 1;
    else if (targetId === '' || owner === '' || owner === targetId) killed += 1;
  }
  let line = `${source}: ${shooterName} snap-shot ${targetName} — ${hits} hit(s), ${wounds} wound(s), ${killed} model(s) destroyed`;
  if (own > 0) line += ` (Hazardous: ${own} of ${shooterName}'s own model(s) lost)`;
  return line;
}

/** APPLY_SAVES validation while a snap shot waits for the defender. */
export function validateSnapApplySaves(m: MCtx, action: Action): Dict {
  const snap = ml(m.state)._snap_saves ?? {};
  const defender = gdInt(snap.defender);
  if (Object.prototype.hasOwnProperty.call(action, 'player') && gdInt(action.player) !== defender) return { valid: false, errors: [`Player ${defender} allocates the FIRE OVERWATCH wounds, not Player ${gdInt(action.player)}`] };
  const list = (action.payload as Dict | undefined)?.save_results_list;
  if (!Array.isArray(list) || list.length === 0) return { valid: false, errors: ['Missing save_results_list'] };
  if (list[0] === null || typeof list[0] !== 'object' || !truthy(list[0].is_allocation_11e ?? false)) return { valid: false, errors: ['FIRE OVERWATCH saves use the 11e allocation-group summary (05.03)'] };
  if (gdInt(snap.index) >= ((snap.batches ?? []) as unknown[]).length) return { valid: false, errors: ['No FIRE OVERWATCH save batch is waiting'] };
  return { valid: true, errors: [] };
}

/**
 * ALLOCATE_SAVES while a snap shot waits for the defender (port-only: the engine action Shooting
 * and Fight accept in place of the WoundAllocationOverlay's dice; Godot's MovementPhase takes only
 * the overlay's APPLY_SAVES). The waiting batch is allocated by damage/allocate-saves.ts on a copy
 * of the units, then applied exactly as that batch's APPLY_SAVES summary (processSnapApplySaves).
 * Payload: an AllocateSavesPayload, or { batches: [payload] } (only the waiting batch is used).
 */
export function validateSnapAllocateSaves(m: MCtx, action: Action): Dict {
  const snap = ml(m.state)._snap_saves ?? {};
  const defender = gdInt(snap.defender);
  if (Object.prototype.hasOwnProperty.call(action, 'player') && gdInt(action.player) !== defender) return { valid: false, errors: [`Player ${defender} allocates the FIRE OVERWATCH wounds, not Player ${gdInt(action.player)}`] };
  if (gdInt(snap.index) >= ((snap.batches ?? []) as unknown[]).length) return { valid: false, errors: ['No FIRE OVERWATCH save batch is waiting'] };
  return { valid: true, errors: [] };
}

export function processSnapAllocateSaves(m: MCtx, action: Action): ProcessResult {
  const snap = mlGet(m.state, '_snap_saves');
  const saveData = ((snap.batches ?? []) as Dict[])[gdInt(snap.index)];
  const defender = gdInt(snap.defender);
  const p = (action.payload ?? {}) as Dict;
  const payload = (Array.isArray(p.batches) ? (p.batches[0] ?? {}) : p) as AllocateSavesPayload;
  const work = { ...m.state, units: structuredClone(m.state.units ?? {}) };
  const targetId = gdStr(saveData.target_unit_id ?? snap.target_id ?? '');
  const r = resolveAllocateSaves({ ctx: m.ctx, state: work }, saveData as never, defender, payload, work, m.ctx.seeds.forAction(action), {
    commandRerollAvailable: isCommandRerollAvailable(m.ctx, m.state, defender, targetId).available,
  });
  if (!r.success || r.batch === null) return result(false, [], (r.errors ?? []).join(', '));
  applySetDiffsToBoard(work, r.diffs);
  const summary: Dict = { ...structuredClone(r.batch), diffs: structuredClone(r.diffs) };
  if (r.session?.command_reroll) summary.command_reroll = structuredClone(r.session.command_reroll);
  return processSnapApplySaves(m, { type: 'APPLY_SAVES', player: defender, payload: { save_results_list: [summary] } });
}

/**
 * MovementPhase._process_snap_apply_saves: one defender APPLY_SAVES for the snap shot — apply
 * the allocation-group summary's idempotent set-diffs, pay a save Command Re-roll, record the
 * save dice; then hand over the next batch or finish the shot and resume the window queue / phase.
 */
export function processSnapApplySaves(m: MCtx, action: Action): ProcessResult {
  const summary = ((action.payload as Dict).save_results_list as Dict[])[0];
  const snap = mlGet(m.state, '_snap_saves');
  const batches = (snap.batches ?? []) as Dict[];
  const idx = gdInt(snap.index);
  const saveData = batches[idx];
  const diffs = cloneStructured((summary.diffs ?? []) as Change[]);
  diffs.push(...snapSaveCommandReroll(m, summary, saveData));
  if (diffs.length > 0) m.tx.apply('mid_action', diffs);
  const targetId = gdStr(saveData.target_unit_id ?? snap.target_id ?? '');
  if (gdInt(summary.casualties ?? 0) > 0 && targetId !== '') {
    const bg = checkBodyguardDestroyed({ ctx: m.ctx, state: m.state }, targetId).diffs;
    if (bg.length > 0) m.tx.apply('mid_action', bg);
  }
  const saveBlocks = normalizeAllocation11eDice(summary, { target_unit_name: saveData.target_unit_name ?? targetId, weapon_name: saveData.weapon_name ?? '' });
  snap.dice = [...((snap.dice ?? []) as Dict[]), ...saveBlocks];
  snap.diffs = [...((snap.diffs ?? []) as Change[]), ...diffs];
  snap.index = idx + 1;
  setMl(m.tx, '_snap_saves', snap);
  const cas = gdInt(summary.casualties ?? 0);
  logPhase(m, () => `[11e 05.03] FIRE OVERWATCH saves (batch ${idx + 1}/${batches.length}): ${gdInt(summary.saves_passed ?? 0)} saved, ${gdInt(summary.saves_failed ?? 0)} failed, ${cas} casualt${cas === 1 ? 'y' : 'ies'} (order ${gdStr(summary.order_used ?? [])})`);
  if (idx + 1 < batches.length) {
    const next = batches[idx + 1];
    setMl(m.tx, 'pending_save_data', [cloneStructured(next)]);
    m.tx.emit({ type: 'phase_signal', name: 'saves_required', data: { save_data_list: [cloneStructured(next)], decider: gdInt(snap.defender) } });
    const cont = result(true, diffs);
    cont.save_data_list = [cloneStructured(next)];
    cont.dice = saveBlocks;
    return cont;
  }
  snapFinish(m);
  const done = finishWindowFollowup(m.w, diffs);
  const extra = consumeWindowResultExtra(m.w);
  for (const k of Object.keys(extra)) if (!Object.prototype.hasOwnProperty.call(done, k)) done[k] = extra[k];
  return done;
}

/** MovementPhase._snap_save_command_reroll: a defender-side save Command Re-roll from the overlay (15.02). */
function snapSaveCommandReroll(m: MCtx, summary: Dict, saveData: Dict): Change[] {
  const cr = (summary.command_reroll ?? {}) as Dict;
  if (cr === null || typeof cr !== 'object' || !truthy(cr.used ?? false)) return [];
  const targetUnitId = gdStr(saveData.target_unit_id ?? summary.target_unit_id ?? '');
  const r = executeCommandReroll(m.ctx, m.state, m.tx, gdInt(cr.player ?? 0), targetUnitId, {
    roll_type: 'save_roll',
    original_rolls: [gdInt(cr.original ?? 0)],
    unit_name: gdStr(getUnit(m.state, targetUnitId).meta?.name ?? targetUnitId),
  });
  if (!truthy(r.success ?? false)) {
    logPhase(m, () => `⚠ FIRE OVERWATCH save Command Re-roll by player ${gdInt(cr.player ?? 0)} could not be paid (${gdStr(r.error ?? '')})`);
    return [];
  }
  return (r.diffs ?? []) as Change[];
}

// ── RAPID INGRESS (15.07) ──────────────────────────────────────────────

/** The unit a USE_RAPID_INGRESS names. */
export function rapidIngressActionUnitId(action: Action): string {
  let uid = gdStr(action.unit_id ?? '');
  if (uid === '') uid = gdStr((action.payload as Dict | undefined)?.unit_id ?? action.actor_unit_id ?? '');
  return uid;
}

/** MovementPhase._validate_use_rapid_ingress. */
export function validateUseRapidIngress(m: MCtx, action: Action): Dict {
  const l = ml(m.state);
  if (!l._awaiting_rapid_ingress) return { valid: false, errors: ['Not awaiting Rapid Ingress decision'] };
  const unitId = rapidIngressActionUnitId(action);
  if (unitId === '') return { valid: false, errors: ['No unit specified for Rapid Ingress'] };
  const player = Object.prototype.hasOwnProperty.call(action, 'player') ? gdInt(action.player) : gdInt(l._rapid_ingress_player);
  const check = canUseStratagem(m.ctx, m.state, player, 'rapid_ingress');
  if (!check.can_use) return { valid: false, errors: [check.reason] };
  const unit = getUnit(m.state, unitId);
  if (isEmpty(unit)) return { valid: false, errors: ['Unit not found: ' + unitId] };
  if (gdInt(unit.owner) !== player) return { valid: false, errors: [`Unit does not belong to player ${player}`] };
  if ((unit.status ?? 0) != UnitStatus.IN_RESERVES) return { valid: false, errors: ['Unit is not in reserves'] };
  if (!((l._rapid_ingress_eligible_units ?? []) as Dict[]).some((r) => gdStr(r.unit_id ?? '') === unitId)) {
    return { valid: false, errors: [`RAPID INGRESS cannot target ${unitId} (15.07: one friendly unit in strategic reserves, excluding AIRCRAFT)`] };
  }
  return { valid: true, errors: [] };
}

/** The Rapid Ingress unit picked with USE_RAPID_INGRESS and not set up yet ('' when none). */
function pickedUnplacedRapidIngress(m: MCtx): string {
  const uid = gdStr(ml(m.state)._rapid_ingress_unit_id ?? '');
  return uid !== '' && Number(getUnit(m.state, uid).status ?? -1) === UnitStatus.IN_RESERVES ? uid : '';
}

/** MovementPhase._validate_decline_rapid_ingress. */
export function validateDeclineRapidIngress(m: MCtx): Dict {
  // GODOT DEFECT Y3-5: after USE (_awaiting_rapid_ingress false, the unit selected) DECLINE is refused and only a
  // valid placement clears the selection: a refused human set-up has no exit (test/movement-rapid-ingress-stuck.test.ts),
  // and a unit with no legal set-up anywhere deadlocks the game (Y1 cf_g01 seq 253). Fixed (15.07 / 20.04 / 15.01):
  // DECLINE also backs out of a picked, unplaced unit (processDeclineRapidIngress refunds the use).
  if (!ml(m.state)._awaiting_rapid_ingress) {
    if (!godotDefect(m.ctx, 'Y3-5') && pickedUnplacedRapidIngress(m) !== '') return { valid: true, errors: [] };
    return { valid: false, errors: ['Not awaiting Rapid Ingress decision'] };
  }
  return { valid: true, errors: [] };
}

/**
 * GODOT DEFECT Y3-5 fixed: take back a RAPID INGRESS use whose unit was never set up. The unit stays in reserves;
 * the CP it cost comes back (the use's STRATAGEM_USED cp_cost in the phase log, as Teleport Homer's refund writes
 * players.<p>.cp back up), and its usage record and active effect go, so the stratagem counts as not used.
 */
function takeBackRapidIngressUse(m: MCtx, player: number, unitId: string): void {
  const isIt = (e: Dict): boolean => /rapid_ingress/.test(gdStr(e.stratagem_id ?? '')) && gdStr(e.target_unit_id ?? '') === unitId && gdInt(e.player ?? player) === player;
  const log = (Array.isArray(m.state.phase_log) ? m.state.phase_log : []) as Dict[];
  const used = [...log].reverse().find((e) => gdStr(e.type ?? '') === 'STRATAGEM_USED' && isIt(e));
  const cost = used !== undefined ? gdInt(used.cp_cost ?? 1) : 1;
  const sm = ((m.state as Dict).stratagem_manager ?? {}) as Dict;
  const changes: Change[] = [];
  const hist = ((sm.usage_history ?? {}) as Dict)[String(player)];
  if (Array.isArray(hist)) {
    const turn = gdInt(m.state.meta?.battle_round ?? 0);
    let at = -1;
    for (let i = hist.length - 1; i >= 0 && at < 0; i--) if (isIt(hist[i] as Dict) && gdInt((hist[i] as Dict).turn ?? turn) === turn) at = i;
    if (at >= 0) changes.push({ op: 'set', path: `stratagem_manager.usage_history.${player}`, value: hist.filter((_e, i) => i !== at) } as Change);
  }
  if (Array.isArray(sm.active_effects) && (sm.active_effects as Dict[]).some(isIt)) changes.push({ op: 'set', path: 'stratagem_manager.active_effects', value: (sm.active_effects as Dict[]).filter((e) => !isIt(e)) } as Change);
  const cp = gdInt(m.state.players?.[String(player)]?.cp ?? 0);
  changes.push({ op: 'set', path: `players.${player}.cp`, value: cp + cost } as Change);
  m.tx.apply('mid_action', changes);
  const name = gdStr(getUnit(m.state, unitId).meta?.name ?? unitId);
  gameLog(m.ctx, player, `Rapid Ingress cancelled: ${name} stays in reserves (${cost} CP refunded)`);
  logPhase(m, () => `Player ${player} backs out of RAPID INGRESS — ${name} stays in reserves, ${cost} CP refunded (Y3-5 fixed)`);
}

/** MovementPhase._process_use_rapid_ingress: CP + usage; the placement follows (PLACE_RAPID_INGRESS_REINFORCEMENT). */
export function processUseRapidIngress(m: MCtx, action: Action): ProcessResult {
  const unitId = rapidIngressActionUnitId(action);
  const player = Object.prototype.hasOwnProperty.call(action, 'player') ? gdInt(action.player) : gdInt(ml(m.state)._rapid_ingress_player);
  const name = gdStr(getUnit(m.state, unitId).meta?.name ?? unitId);
  const r = useStratagem(m.ctx, m.state, m.tx, player, 'rapid_ingress', unitId);
  if (!r.success) return result(false, [], `Failed to use Rapid Ingress: ${gdStr(r.error ?? 'unknown')}`);
  logPhase(m, () => `Player ${player} uses RAPID INGRESS — ${name} selected to arrive from reserves!`);
  setMl(m.tx, '_rapid_ingress_unit_id', unitId);
  setMl(m.tx, '_awaiting_rapid_ingress', false);
  setMl(m.tx, '_rapid_ingress_eligible_units', []);
  return result(true, [], '', { rapid_ingress_used: true, rapid_ingress_unit_id: unitId, rapid_ingress_player: player });
}

/** MovementPhase._process_decline_rapid_ingress: then the phase ends. */
export function processDeclineRapidIngress(m: MCtx, action: Action): ProcessResult {
  const player = Object.prototype.hasOwnProperty.call(action, 'player') ? gdInt(action.player) : gdInt(ml(m.state)._rapid_ingress_player);
  // GODOT DEFECT Y3-5 fixed: a DECLINE after USE (validateDeclineRapidIngress) takes the use back first
  const picked = !ml(m.state)._awaiting_rapid_ingress ? pickedUnplacedRapidIngress(m) : '';
  if (picked !== '' && !godotDefect(m.ctx, 'Y3-5')) takeBackRapidIngressUse(m, gdInt(ml(m.state)._rapid_ingress_player ?? player), picked);
  logPhase(m, () => `Player ${player} declined RAPID INGRESS`);
  setMl(m.tx, '_awaiting_rapid_ingress', false);
  setMl(m.tx, '_rapid_ingress_player', 0);
  setMl(m.tx, '_rapid_ingress_eligible_units', []);
  setMl(m.tx, '_rapid_ingress_unit_id', '');
  logPhase(m, 'Ending Movement Phase (after Rapid Ingress declined) - emitting phase_completed signal');
  return completeMovementPhase(m, []);
}

/** The deferred follow-up of an overwatch that delayed the end of the phase (10e P2-88 only). */
export function declineFireOverwatchTail(m: MCtx): ProcessResult {
  return withEnemyEndedMove(m, result(true, []));
}

export { finishWindowFollowup };
