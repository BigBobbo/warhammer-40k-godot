// FightPhase.gd interactive / staged melee resolution (1382-2482):
//   * _process_roll_dice_interactive: hits + wounds, then the defender's saves;
//   * STAGED FIGHT (a human attacker, or an AI attacker against a human
//     defender who rolls their own saves): weapon by weapon, pausing after
//     the hit roll (CONTINUE_TO_WOUNDS) and the wound roll (CONTINUE_TO_SAVES),
//     with Command Re-roll (USE_FIGHT_REROLL) at either pause;
//   * APPLY_MELEE_SAVES: the defender's saves. Godot trusted the overlay's
//     dice (AllocationGroupOverlay, unseeded UI rolls, port-inventory §6 N19);
//     the engine resolves them with session Q's ALLOCATE_SAVES flow
//     (src/damage/allocate-saves.ts) from the defender's decisions in the
//     payload and the action's RNG. A payload carrying Godot's overlay
//     summaries (`save_results_list` with is_allocation_11e) is applied as
//     Godot applies it (recorded games, network).
//   * BATCH_FIGHT_ACTIONS: the UI's assign + confirm + roll in one action.

import type { Change } from '../../core/diff.ts';
import type { Action } from '../../core/registry.ts';
import { getPendingStratagemWindow, getPendingStratagemWindowDecider, hasPendingStratagemWindow } from '../../engine/windows/state.ts';
import { resolveMeleeAttacksInteractive, resolveMeleeHits, resolveMeleeSavesAuto, resolveMeleeWounds } from '../../attack/melee.ts';
import { rerollHitDie, rerollWoundDie, stagedDieAlreadyRerolled } from '../../attack/reroll.ts';
import { profileOf } from '../../attack/env.ts';
import { godotDefect } from '../../engine/defects.ts';
import { resolveHazardousCheck } from '../../damage/hazardous.ts';
import { resolveAllocateSaves } from '../../damage/allocate-saves.ts';
import type { AllocateSavesPayload } from '../../damage/allocate-saves.ts';
import type { SaveData } from '../../damage/allocation-11e.ts';
import { normalizeAllocation11eDice } from '../../damage/allocation-11e.ts';
import { checkBodyguardDestroyed } from '../../rules/attachments.ts';
import { isHazardousWeapon } from '../../weapons/keywords.ts';
import { executeCommandReroll, isCommandRerollAvailable } from '../../stratagems/core/shooting-command.ts';
import { payloadRngSeed } from '../base.ts';
import { emitMeleeCombatLogPerWeapon, emitVerboseMeleeCombatLog, meleeCasualtiesResult, meleeHeader, meleeHitDetail, meleeSaveBlocksDetail, meleeSaveDetail, meleeFnpDetail, meleeWoundDetail } from './combat-log.ts';
import type { FightRt, Dict } from './runtime.ts';
import { FIGHT, assignedTargetName, flagsOf, get, gdInt, isEmpty, metaName, modelsOf, aliveModel, truthy } from './runtime.ts';
import type { Result } from './flow.ts';
import { createResult, fightAttackerIsAi, finishFightActivation } from './flow.ts';
import { fodIntercept } from './kill.ts';
import { cloneStructured } from '../../core/structured-clone.ts';

function emitDice(rt: FightRt, blocks: unknown[]): void {
  for (const db of blocks) rt.tx.emit({ type: 'dice_rolled', phase: FIGHT, dice: db as Dict });
}

function savesRequired(rt: FightRt, list: Dict[]): void {
  const defender = gdInt(get(rt.unit(String(get(list[0] ?? {}, 'target_unit_id', ''))), 'owner', 0));
  rt.tx.emit({ type: 'decision_required', kind: 'saves', player: defender, data: { save_data_list: cloneStructured(list), melee: true } });
}

// ── interactive (one shot hits + wounds) ───────────────────────────────

/** _process_roll_dice_interactive */
export function processRollDiceInteractive(rt: FightRt, meleeAction: Dict): Result {
  const rng = rt.rng(-1);
  const result = resolveMeleeAttacksInteractive(rt.attackEnv, meleeAction, rt.state, rng);
  if (!result.success) return createResult(false, [], String(get(result, 'log_text', 'Melee combat failed')));
  emitDice(rt, (result.dice ?? []) as unknown[]);
  // VERBOSE COMBAT LOG: hit / wound details for interactive melee (FightPhase.gd:1490-1498); GODOT DEFECT Z1-GEL-1 (once
  // per assignment, over all the dice)
  {
    const nonSave = ((result.dice ?? []) as Dict[]).filter((d) => !['save_roll', 'save', 'feel_no_pain'].includes(String(get(d, 'context', ''))));
    // godotDefect false = fixed: one block per weapon over its own dice; no Result yet (the saves path writes it).
    if (!godotDefect(rt.ctx, 'Z1-GEL-1')) emitMeleeCombatLogPerWeapon(rt.ctx, nonSave, null, (wid) => String(get(profileOf(rt.attackEnv, wid, rt.state), 'name', wid)), (wid) => assignedTargetName(rt, wid));
    else for (const _a of rt.L.confirmed_attacks as Dict[]) emitVerboseMeleeCombatLog(rt.ctx, nonSave, [], 0);
  }
  const sdl = (result.save_data_list ?? []) as Dict[];
  if (sdl.length === 0) {
    rt.debug('[FightPhase] P0-58: No wounds caused in interactive melee — skipping saves');
    // FightPhase.gd:1503-1505: attacks_resolved per confirmed attack, with the hit / wound result's diffs
    for (const a of rt.L.confirmed_attacks as Dict[]) rt.tx.emit({ type: 'attacks_resolved', unitId: rt.L.active_fighter_id, targetId: String(get(a, 'target', '')), melee: true, result: { success: true, diffs: (result.diffs ?? []) as Change[] } });
    rt.L.confirmed_attacks = [];
    rt.log(() => `Melee combat resolved for ${rt.L.active_fighter_id} (no wounds)`);
    const final = createResult(true, (result.diffs ?? []) as Change[], '', { log_text: String(get(result, 'log_text', '')) });
    if (Object.prototype.hasOwnProperty.call(result, 'dice')) final.dice = result.dice;
    return finishFightActivation(rt, final);
  }
  rt.L.pending_melee_save_data = sdl;
  rt.L.pending_melee_hit_wound_result = result;
  rt.L.awaiting_melee_saves = true;
  rt.debug(() => `[FightPhase] P0-58: MELEE SAVES_REQUIRED — ${sdl.length} save data entr${sdl.length === 1 ? 'y' : 'ies'}`);
  savesRequired(rt, sdl);
  rt.log('Awaiting defender wound allocation for melee combat...');
  const pause = createResult(true, (result.diffs ?? []) as Change[], '', { awaiting_melee_saves: true, log_text: String(get(result, 'log_text', '')) });
  if (Object.prototype.hasOwnProperty.call(result, 'dice')) pause.dice = result.dice;
  pause.save_data_list = sdl;
  return pause;
}

// ── STAGED FIGHT ────────────────────────────────────────────────────────

/** _staged_fight_begin */
export function stagedFightBegin(rt: FightRt, interactiveSaves: boolean): Result {
  rt.L.staged_fight_state = {
    assignments: cloneStructured(rt.L.confirmed_attacks),
    current_index: 0,
    stage: '',
    hit_context: {},
    wound_result: {},
    wound_context: {},
    save_data_list: [],
    interactive_saves: interactiveSaves,
    total_casualties: 0,
    completed: [],
  };
  rt.log(() => `Starting staged fight resolution (${(rt.L.staged_fight_state.assignments as unknown[]).length} weapon assignment(s))`);
  return stagedRollHits(rt, []);
}

function targetDestroyed(rt: FightRt, tid: string): boolean {
  const u = rt.unit(tid);
  if (isEmpty(u)) return true;
  return !modelsOf(u).some(aliveModel);
}

/** _fight_reroll_available: the attacker's once-per-phase Command Re-roll (never on an AI attacker's dice). */
export function fightRerollAvailable(rt: FightRt): boolean {
  if (fightAttackerIsAi(rt)) return false;
  const owner = gdInt(get(rt.unit(rt.L.active_fighter_id), 'owner', rt.currentPlayer()));
  return isCommandRerollAvailable(rt.ctx, rt.state, owner, rt.L.active_fighter_id).available;
}

/** _staged_fight_roll_hits */
function stagedRollHits(rt: FightRt, carry: Change[]): Result {
  const st = rt.L.staged_fight_state;
  const assignments = (st.assignments ?? []) as Dict[];
  let idx = gdInt(st.current_index);
  while (idx < assignments.length) {
    const tid = String(get(assignments[idx], 'target', ''));
    if (tid !== '' && !targetDestroyed(rt, tid)) break;
    const wn = String(get(profileOf(rt.attackEnv, String(get(assignments[idx], 'weapon', '')), rt.state), 'name', get(assignments[idx], 'weapon', '')));
    rt.log(() => `Skipped ${wn} — target destroyed`);
    idx += 1;
    st.current_index = idx;
  }
  if (idx >= assignments.length) return stagedFinish(rt, carry);
  const assignment = assignments[idx];
  const wid = String(get(assignment, 'weapon', ''));
  const tid = String(get(assignment, 'target', ''));
  const weaponName = String(get(profileOf(rt.attackEnv, wid, rt.state), 'name', wid));
  const targetName = metaName(rt.unit(tid), tid);
  let swinger = String(get(assignment, 'attacker', rt.L.active_fighter_id));
  if (isEmpty(rt.unit(swinger))) swinger = rt.L.active_fighter_id;
  const fighterName = metaName(rt.unit(swinger), swinger);
  // GameEventLog.add_combat_header (FightPhase.gd:1759): the weapon this step resolves
  meleeHeader(rt.ctx, `P${gdInt(get(rt.unit(swinger), 'owner', rt.currentPlayer()))}: ${fighterName} → ${targetName} with ${weaponName} (weapon ${idx + 1}/${assignments.length})`);
  const meleeAction = { type: 'FIGHT', actor_unit_id: rt.L.active_fighter_id, payload: { assignments: [assignment] } };
  const hres = resolveMeleeHits(rt.attackEnv, meleeAction, rt.state, rt.makeRng());
  if (!truthy(hres.success)) return createResult(false, [], String(get(hres, 'log_text', 'Melee hit resolution failed')));
  for (const db of (hres.dice ?? []) as Dict[]) rt.L.dice_log.push(db);
  emitDice(rt, (hres.dice ?? []) as unknown[]);
  for (const db of (hres.dice ?? []) as Dict[]) if (String(get(db, 'context', '')) === 'hit_roll_melee') meleeHitDetail(rt.ctx, db);
  if (String(get(hres, 'log_text', '')) !== '') rt.log(String(hres.log_text));
  if (truthy(get(hres, 'early_exit', false))) {
    st.current_index = idx + 1;
    return stagedRollHits(rt, carry);
  }
  const hc = (get(hres, 'hit_context', {}) ?? {}) as Dict;
  st.stage = 'hits_pending';
  st.hit_context = hc;
  st.wound_result = {};
  st.wound_context = {};
  st.save_data_list = [];
  const canReroll = fightRerollAvailable(rt) && !truthy(get(hc, 'is_torrent', false)) && ((get(hc, 'hit_rolls', []) ?? []) as unknown[]).length > 0;
  rt.log(() => `Weapon ${idx + 1} of ${assignments.length} hit roll complete — awaiting attacker to continue to wound roll`);
  return createResult(true, carry, '', {
    staged_pause: 'hits', current_weapon_index: idx, total_weapons: assignments.length, weapon_name: weaponName, target_name: targetName, unit_name: fighterName,
    reroll_available: canReroll, hit_rolls: get(hc, 'hit_rolls', []), hits: get(hc, 'hits', 0), dice: get(hres, 'dice', []),
  });
}

/** CONTINUE_TO_WOUNDS (_staged_fight_continue_to_wounds) */
export function stagedContinueToWounds(rt: FightRt): Result {
  const st = rt.L.staged_fight_state;
  if (String(get(st, 'stage', '')) !== 'hits_pending') return createResult(false, [], 'Not awaiting continue-to-wounds');
  const idx = gdInt(st.current_index);
  const assignments = (st.assignments ?? []) as Dict[];
  const wres = resolveMeleeWounds(rt.attackEnv, (st.hit_context ?? {}) as Dict, rt.state, rt.makeRng());
  for (const db of (wres.dice ?? []) as Dict[]) rt.L.dice_log.push(db);
  emitDice(rt, (wres.dice ?? []) as unknown[]);
  for (const db of (wres.dice ?? []) as Dict[]) if (String(get(db, 'context', '')) === 'wound_roll_melee') meleeWoundDetail(rt.ctx, db);
  if (String(get(wres, 'log_text', '')) !== '') rt.log(String(wres.log_text));
  st.wound_result = get(wres, 'wound_result', {});
  st.wound_context = get(wres, 'wound_context', {});
  st.save_data_list = get(wres, 'save_data_list', []);
  if (truthy(get(wres, 'no_wounds', false))) {
    st.stage = '';
    return stagedAssignmentComplete(rt, []);
  }
  st.stage = 'wounds_pending';
  const wc = (get(wres, 'wound_context', {}) ?? {}) as Dict;
  const canReroll = fightRerollAvailable(rt) && ((get(wc, 'wound_evals', []) ?? []) as unknown[]).length > 0;
  const sdl = (get(wres, 'save_data_list', []) ?? []) as Dict[];
  const wounds = sdl.length > 0 ? gdInt(get(sdl[0], 'wounds_to_save', get(wres, 'wounds_caused', 0))) : gdInt(get(wres, 'wounds_caused', 0));
  rt.log(() => `Weapon ${idx + 1} of ${assignments.length} wound roll complete — awaiting attacker to continue to saving throws`);
  return createResult(true, [], '', { staged_pause: 'wounds', current_weapon_index: idx, total_weapons: assignments.length, reroll_available: canReroll, wounds, dice: get(wres, 'dice', []) });
}

/** CONTINUE_TO_SAVES (_staged_fight_continue_to_saves) */
export function stagedContinueToSaves(rt: FightRt): Result {
  const st = rt.L.staged_fight_state;
  if (String(get(st, 'stage', '')) !== 'wounds_pending') return createResult(false, [], 'Not awaiting continue-to-saves');
  const sdl = (st.save_data_list ?? []) as Dict[];
  if (truthy(get(st, 'interactive_saves', false)) && sdl.length > 0) {
    st.stage = 'saves_pending';
    rt.L.pending_melee_save_data = sdl;
    rt.L.pending_melee_hit_wound_result = { diffs: [], dice: [] };
    rt.L.awaiting_melee_saves = true;
    savesRequired(rt, sdl);
    rt.log('Awaiting defender wound allocation for melee combat (staged)...');
    return createResult(true, [], '', { awaiting_melee_saves: true, save_data_list: sdl });
  }
  const sres = resolveMeleeSavesAuto(rt.attackEnv, (st.hit_context ?? {}) as Dict, (st.wound_result ?? {}) as Dict, rt.state, rt.makeRng());
  const changes = (sres.diffs ?? []) as Change[];
  for (const db of (sres.dice ?? []) as Dict[]) rt.L.dice_log.push(db);
  emitDice(rt, (sres.dice ?? []) as unknown[]);
  if (String(get(sres, 'log_text', '')) !== '') rt.log(String(sres.log_text));
  let cas = 0;
  for (const d of changes) if (String(d.path).endsWith('.alive') && d.value === false) cas += 1;
  st.total_casualties = gdInt(st.total_casualties) + cas;
  // Verbose save / FNP lines and the Result (FightPhase.gd:1931-1944)
  meleeSaveBlocksDetail(rt.ctx, (sres.dice ?? []) as Dict[]);
  meleeCasualtiesResult(rt.ctx, cas);
  st.stage = '';
  return stagedAssignmentComplete(rt, changes);
}

/** _staged_fight_assignment_complete: the weapon's Hazardous check, then the next weapon. */
function stagedAssignmentComplete(rt: FightRt, changesIn: Change[]): Result {
  let changes = changesIn;
  const st = rt.L.staged_fight_state;
  const assignments = (st.assignments ?? []) as Dict[];
  const idx = gdInt(st.current_index);
  if (idx < assignments.length) {
    const a = assignments[idx];
    const wid = String(get(a, 'weapon', ''));
    const fu = rt.unit(rt.L.active_fighter_id);
    if (isHazardousWeapon(wid, rt.state, rt.attackEnv.tables) || truthy(get(flagsOf(fu), 'effect_grant_hazardous_melee', false))) {
      const n = ((get(a, 'models', []) ?? []) as unknown[]).length;
      const hz = resolveHazardousCheck(rt.env, rt.L.active_fighter_id, wid, n, rt.state, rt.makeRng(), rt.attackEnv.tables);
      if (hz.hazardous_triggered) changes = [...changes, ...(hz.diffs as Change[])];
      for (const db of hz.dice as Dict[]) rt.L.dice_log.push(db);
      emitDice(rt, hz.dice as unknown[]);
      if (hz.log_text !== '') rt.log(hz.log_text);
    }
    (st.completed as unknown[]).push(a);
  }
  st.current_index = idx + 1;
  return stagedRollHits(rt, changes);
}

/** _staged_fight_finish */
function stagedFinish(rt: FightRt, changes: Change[]): Result {
  const fname = metaName(rt.unit(rt.L.active_fighter_id), rt.L.active_fighter_id);
  for (const a of (rt.L.staged_fight_state.assignments ?? []) as Dict[]) rt.tx.emit({ type: 'attacks_resolved', unitId: rt.L.active_fighter_id, targetId: String(get(a, 'target', '')), melee: true, result: { success: true, diffs: changes, casualties: rt.L.staged_fight_state.total_casualties } });
  rt.L.staged_fight_state = {};
  rt.L.confirmed_attacks = [];
  rt.log(() => `Melee combat resolved for ${rt.L.active_fighter_id} (staged)`);
  return finishFightActivation(rt, createResult(true, changes, '', { log_text: `Melee combat resolved for ${fname}` }));
}

/** USE_FIGHT_REROLL: Command Re-roll one hit / wound die at a staged pause. */
export function processUseFightReroll(rt: FightRt, action: Dict): Result {
  const payload = (get(action, 'payload', {}) ?? {}) as Dict;
  const stage = String(get(payload, 'stage', ''));
  const die = gdInt(get(payload, 'die_index', -1));
  const st = rt.L.staged_fight_state;
  const expected = stage === 'hits' ? 'hits_pending' : stage === 'wounds' ? 'wounds_pending' : '';
  if (expected === '' || String(get(st, 'stage', '')) !== expected) return createResult(false, [], 'No re-roll available at this stage');
  const rrCtx = (stage === 'hits' ? st.hit_context : st.wound_context) as Dict;
  if (stagedDieAlreadyRerolled(rrCtx, stage, die)) return createResult(false, [], 'That die has already been re-rolled — a dice can never be re-rolled more than once');
  const owner = gdInt(get(rt.unit(rt.L.active_fighter_id), 'owner', rt.currentPlayer()));
  const sr = executeCommandReroll(rt.ctx, rt.state, rt.tx, owner, rt.L.active_fighter_id, { roll_type: `${stage}_roll` });
  if (!truthy(get(sr, 'success', false))) return createResult(false, [], String(get(sr, 'reason', 'Cannot use Command Re-roll')));
  const rng = rt.makeRng();
  if (stage === 'hits') {
    const rr = rerollHitDie((st.hit_context ?? {}) as Dict, die, rng);
    if (!truthy(get(rr, 'success', false))) return createResult(false, [], String(get(rr, 'error', 'Re-roll failed')));
    emitDice(rt, [get(rr, 'dice_block', {})]);
    rt.L.dice_log.push(get(rr, 'dice_block', {}));
    const uhc = (get(rr, 'hit_context', {}) ?? {}) as Dict;
    st.hit_context = uhc;
    return createResult(true, [], '', { staged_pause: 'hits', reroll_used: true, reroll_available: false, dice_block: get(rr, 'dice_block', {}), hits: get(uhc, 'hits', 0) });
  }
  const rr = rerollWoundDie(rt.attackEnv, (st.wound_context ?? {}) as Dict, die, rt.state, rng);
  if (!truthy(get(rr, 'success', false))) return createResult(false, [], String(get(rr, 'error', 'Re-roll failed')));
  const nw = gdInt(get(rr, 'wounds_caused', 0));
  const wres = (st.wound_result ?? {}) as Dict;
  wres.wounds_caused = nw;
  wres.critical_wound_count = get(rr, 'critical_wounds', 0);
  wres.regular_wound_count = get(rr, 'regular_wounds', 0);
  wres.all_critical_wound_count = get(rr, 'all_critical_wounds', 0);
  st.wound_result = wres;
  st.save_data_list = nw > 0 ? [get(rr, 'save_data', {})] : [];
  emitDice(rt, [get(rr, 'dice_block', {})]);
  rt.L.dice_log.push(get(rr, 'dice_block', {}));
  st.wound_context = get(rr, 'wound_context', st.wound_context);
  return createResult(true, [], '', { staged_pause: 'wounds', reroll_used: true, reroll_available: false, dice_block: get(rr, 'dice_block', {}), wounds: nw });
}

// ── APPLY_MELEE_SAVES (ALLOCATE_SAVES) ─────────────────────────────────

/** _apply_defender_save_command_reroll (FightPhase.gd:2212): the defender's save Command Re-roll from the overlay summary. */
function applyDefenderSaveCommandReroll(rt: FightRt, summary: Dict, saveData: Dict): Change[] {
  const cr = (get(summary, 'command_reroll', {}) ?? {}) as Dict;
  if (!truthy(get(cr, 'used', false))) return [];
  const player = gdInt(get(cr, 'player', 0));
  const tid = String(get(saveData, 'target_unit_id', get(summary, 'target_unit_id', '')));
  const tname = metaName(rt.unit(tid), tid);
  const r = executeCommandReroll(rt.ctx, rt.state, rt.tx, player, tid, { roll_type: 'save_roll', original_rolls: [gdInt(get(cr, 'original', 0))], unit_name: tname });
  if (!truthy(get(r, 'success', false))) {
    rt.ctx.logger.warn(`FightPhase: defender save Command Re-roll could not be paid: ${String(get(r, 'error', 'unknown'))}`);
    rt.log(() => `⚠ Save Command Re-roll by player ${player} could not be paid (${String(get(r, 'error', ''))})`);
    return [];
  }
  rt.log(() => `Player ${player} used COMMAND RE-ROLL on a save for ${tname} (${gdInt(get(cr, 'original', 0))} → ${gdInt(get(cr, 'new', 0))})`);
  return (get(r, 'diffs', []) ?? []) as Change[];
}

/**
 * APPLY_MELEE_SAVES / ALLOCATE_SAVES. payload.allocations[i] holds the
 * defender's decisions for pending_melee_save_data[i] (AllocateSavesPayload;
 * absent = the engine's auto allocation). payload.save_results_list (Godot's
 * overlay summaries, is_allocation_11e) is applied as Godot applies it.
 */
export function processApplyMeleeSaves(rt: FightRt, action: Dict): Result {
  const payload = (get(action, 'payload', {}) ?? {}) as Dict;
  const pending = rt.L.pending_melee_save_data as Dict[];
  const allDiffs: Change[] = [...((get(rt.L.pending_melee_hit_wound_result, 'diffs', []) ?? []) as Change[])];
  let total = 0;
  const saveBlocks: Dict[] = [];
  const summaryBlocks: Dict[] = []; // the overlay summaries' blocks: logged and emitted in the loop, like Godot
  const logBlocks: Dict[] = []; // VERBOSE COMBAT LOG: the save / FNP blocks the Game Log lists (FightPhase.gd:2410-2436)
  const godotSummaries = (get(payload, 'save_results_list', null) ?? null) as Dict[] | null;
  if (godotSummaries !== null) {
    for (let i = 0; i < godotSummaries.length && i < pending.length; i++) {
      const s = godotSummaries[i];
      if (!truthy(get(s, 'is_allocation_11e', false))) {
        return createResult(false, [], 'APPLY_MELEE_SAVES: only 11e allocation summaries (is_allocation_11e) are supported; send payload.allocations (ALLOCATE_SAVES) instead');
      }
      const sd = pending[i];
      allDiffs.push(...((get(s, 'diffs', []) ?? []) as Change[]));
      allDiffs.push(...applyDefenderSaveCommandReroll(rt, s, sd));
      const cas = gdInt(get(s, 'casualties', 0));
      total += cas;
      const tid = String(get(sd, 'target_unit_id', ''));
      if (cas > 0 && tid !== '') {
        const bg = checkBodyguardDestroyed(rt.env, tid);
        rt.apply(bg.diffs);
        for (const e of bg.events) rt.tx.emit(e);
      }
      // ARMOUR SAVES IN THE GAME LOG: the batch's raw blocks normalized to save_roll / feel_no_pain.
      const targetName = String(get(sd, 'target_unit_name', 'Unknown'));
      for (const blk of normalizeAllocation11eDice(s, { target_unit_name: targetName, weapon_name: String(get(sd, 'weapon_name', '')) })) {
        rt.L.dice_log.push(blk);
        emitDice(rt, [blk]);
        summaryBlocks.push(blk);
        logBlocks.push(blk);
      }
      rt.log(() => `Melee saves for ${targetName}: ${gdInt(get(s, 'saves_passed', 0))} saved, ${gdInt(get(s, 'saves_failed', 0))} failed → ${cas} casualties (11e allocation)`);
    }
  } else {
    const allocations = (get(payload, 'allocations', []) ?? []) as AllocateSavesPayload[];
    const rng = rt.rng(payloadRngSeed(action as Action));
    for (let i = 0; i < pending.length; i++) {
      const sd = pending[i] as unknown as SaveData;
      const defender = gdInt(get(rt.unit(String(get(sd, 'target_unit_id', ''))), 'owner', 0));
      const r = resolveAllocateSaves(rt.env, sd, defender, allocations[i] ?? {}, rt.state, rng, { fodIntercept: (d: Change[]) => fodIntercept(rt, d) });
      if (!r.success) return createResult(false, [], `ALLOCATE_SAVES: ${r.errors.join(', ')}`);
      allDiffs.push(...r.diffs);
      total += gdInt(get(r.batch ?? {}, 'casualties', 0));
      saveBlocks.push(...((get(r.batch ?? {}, 'dice', []) ?? []) as Dict[]));
      // the Game Log reads the batch as the overlay summaries' blocks (save_roll / feel_no_pain, names filled in)
      logBlocks.push(...normalizeAllocation11eDice(r.batch ?? {}, { target_unit_name: String(get(sd, 'target_unit_name', '')), weapon_name: String(get(sd, 'weapon_name', '')) }));
      rt.log(() => `Melee saves for ${String(get(sd, 'target_unit_name', 'Unknown'))}: ${gdInt(get(r.batch ?? {}, 'casualties', 0))} casualties (11e allocation)`);
    }
  }
  for (const b of saveBlocks) rt.L.dice_log.push(b);
  emitDice(rt, saveBlocks);
  // VERBOSE COMBAT LOG: save details and the Result (FightPhase.gd:2426-2436; only save_roll / feel_no_pain blocks)
  for (const b of logBlocks) {
    const c = String(get(b, 'context', ''));
    if (c === 'save_roll') meleeSaveDetail(rt.ctx, b);
    else if (c === 'feel_no_pain') meleeFnpDetail(rt.ctx, b);
  }
  meleeCasualtiesResult(rt.ctx, total);
  const st = rt.L.staged_fight_state;
  if (!isEmpty(st) && String(get(st, 'stage', '')) === 'saves_pending') {
    rt.L.awaiting_melee_saves = false;
    rt.L.pending_melee_save_data = [];
    rt.L.pending_melee_hit_wound_result = {};
    st.total_casualties = gdInt(st.total_casualties) + total;
    st.stage = '';
    rt.log(() => `Staged melee saves applied (${total} casualties) — continuing sequence`);
    return stagedAssignmentComplete(rt, allDiffs);
  }
  rt.L.awaiting_melee_saves = false;
  rt.L.pending_melee_save_data = [];
  rt.L.pending_melee_hit_wound_result = {};
  // FightPhase.gd:2455-2458: attacks_resolved per confirmed attack, result_for_signals {success, diffs: all_diffs, dice}
  for (const a of rt.L.confirmed_attacks as Dict[]) rt.tx.emit({ type: 'attacks_resolved', unitId: rt.L.active_fighter_id, targetId: String(get(a, 'target', '')), melee: true, result: { success: true, diffs: allDiffs } });
  rt.L.confirmed_attacks = [];
  rt.log(() => `Melee combat resolved for ${rt.L.active_fighter_id} (interactive saves)`);
  return finishFightActivation(rt, createResult(true, allDiffs, '', { log_text: `Melee saves applied — ${total} casualties`, dice: [...summaryBlocks, ...saveBlocks] }));
}

// ── BATCH_FIGHT_ACTIONS ────────────────────────────────────────────────

export type SubProcess = (rt: FightRt, sub: Dict) => Result;
export type SubValidate = (rt: FightRt, sub: Dict) => { valid: boolean; errors?: string[] };

/** _process_batch_fight_actions: sub-actions in order, each validated against the state the earlier ones left. */
export function processBatchFightActions(rt: FightRt, action: Dict, validate: SubValidate, process: SubProcess): Result {
  const subs = (get(action, 'sub_actions', []) ?? []) as Dict[];
  const all: Change[] = [];
  let last: Result = createResult(true, []);
  rt.L._window_deferred_batch = {};
  for (let i = 0; i < subs.length; i++) {
    const sub = { ...subs[i] };
    if (!Object.prototype.hasOwnProperty.call(sub, 'player')) sub.player = get(action, 'player', 0);
    const v = validate(rt, sub);
    if (!v.valid) {
      const errs = v.errors ?? [];
      const text = errs.length > 0 ? errs.join(', ') : 'Action not allowed';
      rt.log(() => `Fight batch rejected at step ${i} (${String(sub.type)}): ${text}`);
      return { success: false, error: text, errors: errs };
    }
    const r = process(rt, sub);
    if (!r.success) return r;
    all.push(...((r.changes ?? []) as Change[]));
    last = r;
    rt.flush();
    if (hasPendingStratagemWindow(rt.state)) {
      const wid = String(get(getPendingStratagemWindow(rt.state), 'window_id', ''));
      rt.log(() => `Fight batch paused after step ${i} (${String(sub.type)}) — stratagem window ${wid} pending for Player ${getPendingStratagemWindowDecider(rt.state)}; ${subs.length - i - 1} sub-action(s) dropped`);
      if (wid === 'enemy_targets_unit_fight' && i + 1 < subs.length) {
        rt.L._window_deferred_batch = { window_id: wid, player: gdInt(get(action, 'player', 0)), actions: cloneStructured(subs.slice(i + 1)) };
      }
      break;
    }
  }
  if (all.length > 0) last.changes = all;
  return last;
}

/** _resume_after_enemy_targets_fight_window: replay the held batch tail (ROLL_DICE). */
export function resumeAfterEnemyTargetsFightWindow(rt: FightRt, validate: SubValidate, process: SubProcess): Result {
  const deferred = rt.L._window_deferred_batch as Dict;
  rt.L._window_deferred_batch = {};
  const actions = (get(deferred, 'actions', []) ?? []) as Dict[];
  if (String(get(deferred, 'window_id', '')) === 'enemy_targets_unit_fight' && actions.length > 0) {
    rt.log(() => `enemy_targets_unit_fight answered — resuming the held fight batch (${actions.length} sub-action(s))`);
    return processBatchFightActions(rt, { type: 'BATCH_FIGHT_ACTIONS', sub_actions: actions, player: gdInt(get(deferred, 'player', 0)) }, validate, process);
  }
  return createResult(true, []);
}
