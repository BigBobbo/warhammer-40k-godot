// The Battle-shock step of the Command phase (CommandPhase.gd:344-459
// identification, 946-1304 tests / Command Re-roll / Insane Bravery / auto
// success, 2400-2523 roll-call queries). Godot behaviour kept as is:
//   * a test's flag diffs are RETURNED (BasePhase.execute_action applies them
//     after process_action), never applied mid-test — END_COMMAND's
//     auto-resolve loop therefore reads the flags from before the loop;
//   * the phase's members (tested / auto-passed / re-roll pause) are written
//     at once (phase_state.command);
//   * dice: payload.rng_seed when present, else the persistent `_rng`.
// Signals become engine events: battle_shock_test_resolved, and
// command_reroll_opportunity -> decision_required (kind command_reroll).

import type { Change } from '../../core/diff.ts';
import { addActionToPhaseLog } from '../../core/history.ts';
import { gameLog } from '../../core/game-log.ts';
import type { Action, EngineContext, ProcessResult, State } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { getBattleShockBonus } from '../../abilities/unit.ts';
import { groupBattleShocked } from '../../rules/coherency.ts';
import { battleshockTestRequired } from '../../rules/battleshock.ts';
import { canUseStratagem } from '../../stratagems/validate.ts';
import { godotDefect } from '../../engine/defects.ts';
import { executeCommandReroll, isCommandRerollAvailable } from '../../stratagems/core/shooting-command.ts';
import { UnitStatus } from '../../state/schema.ts';
import { arrOf, dictOf, gdIntOf, get, gdStr, isAlive } from '../../missions/util.ts';
import { currentPlayer } from '../base.ts';
import { L, rollSource, setL } from './local.ts';
import {
  attachedCharacters,
  battleRoundOf,
  battleShockGroupOtherIds,
  effectiveLeadership,
  flagOn,
  hasBattleShockImmunity,
  isAtHalfStrengthCombined,
  isBelowHalfStrengthCombined,
  unitOf,
} from './queries.ts';

type Dict = { [key: string]: any };

const unitName = (unit: Dict, unitId: string): string => gdStr(get(dictOf(get(unit, 'meta', {})), 'name', unitId));
const env = (ctx: EngineContext, state: State, tx?: Tx) => ({ ctx, state, tx });

/** "[%s][INFO] %s" — BasePhase.log_phase_message. */
export function logPhase(ctx: EngineContext, state: State, message: string): void {
  ctx.logger.info(`[${gdStr(state.meta?.phase)}][INFO] ${message}`);
}

/** CommandPhase._identify_units_needing_tests: the active player's units that must test (army-list order). */
export function identifyUnitsNeedingTests(ctx: EngineContext, state: State, tx: Tx): void {
  const needing: string[] = [];
  const player = currentPlayer(state);
  const units = dictOf(get(state, 'units', {}));
  for (const unitId of Object.keys(units)) {
    const unit = dictOf(units[unitId]);
    if (get(unit, 'owner', 0) != player) continue;
    if (get(unit, 'attached_to', null) !== null && get(unit, 'attached_to', null) !== undefined) {
      ctx.logger.info(`CommandPhase: Skipping ${unitName(unit, unitId)} (${unitId}) — attached to bodyguard, tests with parent unit`);
      continue;
    }
    if (!arrOf(get(unit, 'models', [])).some(isAlive)) continue;
    if (get(unit, 'status', UnitStatus.UNDEPLOYED) == UnitStatus.UNDEPLOYED) continue;
    const meta = dictOf(get(unit, 'meta', {}));
    if (hasBattleShockImmunity(arrOf(get(meta, 'keywords', [])), arrOf(get(meta, 'abilities', [])))) {
      ctx.logger.info(`CommandPhase: Skipping ${unitName(unit, unitId)} (${unitId}) — immune to battle-shock (FEARLESS/ATSKNF)`);
      continue;
    }
    const belowHalf = isBelowHalfStrengthCombined(state, unitId);
    const isShocked = groupBattleShocked(unitId, units);
    const atHalf = isAtHalfStrengthCombined(state, unitId);
    if (battleshockTestRequired(isShocked, belowHalf, atHalf)) {
      needing.push(unitId);
      ctx.logger.info(`CommandPhase: ${unitName(unit, unitId)} (${unitId}) needs battle-shock test (below_half=${belowHalf} at_half=${atHalf} shocked=${isShocked})`);
    }
  }
  // Codex: Adeptus Custodes (11e) Null Maiden Vigil — CREEPING DREAD (WP-C46).
  for (const cdRaw of ctx.codex.concat('creeping_dread_units', env(ctx, state, tx), player)) {
    const cdUid = gdStr(cdRaw);
    const cdUnit = dictOf(get(units, cdUid, {}));
    const meta = dictOf(get(cdUnit, 'meta', {}));
    if (needing.includes(cdUid) || hasBattleShockImmunity(arrOf(get(meta, 'keywords', [])), arrOf(get(meta, 'abilities', [])))) continue;
    needing.push(cdUid);
    ctx.logger.info(`CommandPhase: ${cdUid} needs a battle-shock test — Creeping Dread (Null Maiden Vigil)`);
  }
  setL(tx, '_units_needing_test', needing);
  setL(tx, '_units_tested', []);
}

/** UnitAbilityManager.get_battle_shock_bonus + the codex battle_shock_roll_modifier (Creeping Dread). */
function battleShockBonus(ctx: EngineContext, state: State, unitId: string): number {
  return getBattleShockBonus(unitId) + gdIntOf(ctx.codex.sum('battle_shock_roll_modifier', env(ctx, state), unitId));
}

const effigy = (bonus: number): string => (bonus > 0 ? ` (+${bonus} Waaagh! Effigy)` : '');

/** CommandPhase._handle_battle_shock_test(action). */
export function handleBattleShockTest(ctx: EngineContext, state: State, tx: Tx, action: Action): ProcessResult {
  const unitId = gdStr(action.unit_id ?? '');
  const unit = unitOf(state, unitId);
  const name = unitName(unit, unitId);
  // MOB MENTALITY (Codex: Orks 11e): rolls automatically successful.
  if (flagOn(unit, 'ork11e_mob_mentality')) return applyBattleShockAutoSuccess(ctx, state, tx, unitId, 'MOB MENTALITY');
  const leadership = effectiveLeadership(ctx, state, unitId);
  const src = rollSource(ctx, state, action);
  const r = src.rng;
  let die1: number;
  let die2: number;
  if (Object.prototype.hasOwnProperty.call(action, 'dice_roll')) {
    const roll = arrOf(action.dice_roll);
    die1 = roll.length > 0 ? gdIntOf(roll[0]) : r.randiRange(1, 6);
    die2 = roll.length > 1 ? gdIntOf(roll[1]) : r.randiRange(1, 6);
  } else {
    die1 = r.randiRange(1, 6);
    die2 = r.randiRange(1, 6);
  }
  let rollTotal = die1 + die2;
  const bonus = battleShockBonus(ctx, state, unitId);
  let effective = rollTotal + bonus;
  let passed = effective >= leadership;
  if (bonus > 0) logPhase(ctx, state, `Battle-shock test for ${name}: 2D6 = ${rollTotal} (${die1} + ${die2}) + Waaagh! Effigy +${bonus} = ${effective} vs Ld ${leadership}`);
  else logPhase(ctx, state, `Battle-shock test for ${name}: 2D6 = ${rollTotal} (${die1} + ${die2}) vs Ld ${leadership}`);

  // WP-M2b Tempered in Battle (Codex: Space Marines 11e): a free re-roll of a failed roll.
  const tbSrc = passed ? '' : gdStr(ctx.codex.first('battle_shock_reroll_source', env(ctx, state, tx), unitId) ?? '');
  if (tbSrc !== '') {
    const old = rollTotal;
    die1 = r.randiRange(1, 6);
    die2 = r.randiRange(1, 6);
    rollTotal = die1 + die2;
    effective = rollTotal + bonus;
    passed = effective >= leadership;
    logPhase(ctx, state, `${tbSrc}: ${name} re-rolls its battle-shock roll ${old} -> ${rollTotal} (${die1} + ${die2}) vs Ld ${leadership} — ${passed ? 'passed' : 'failed'}`);
    // GameEventLog.add_player_entry(owner, ...) (CommandPhase.gd:1031-1033; Z5).
    gameLog(ctx, gdIntOf(get(unit, 'owner', 0)), `${tbSrc}: ${name} re-rolls its battle-shock roll (was ${old}, now ${rollTotal} vs Ld ${leadership}) — ${passed ? 'passed' : 'FAILED'}`);
  }
  src.save(tx);

  // Command Re-roll on a failed test (never for the END_COMMAND auto-resolve or a preset roll).
  // GODOT DEFECT SHOCK-REROLL: 15.02 lists the rolls it re-rolls (Advance, Charge, Damage, Hazard, Hit, Save, Wound,
  // number of attacks); a battle-shock roll is not one of them. Fixed: the roll stands.
  if (godotDefect(ctx, 'SHOCK-REROLL') && !passed && tbSrc === '' && !Object.prototype.hasOwnProperty.call(action, 'dice_roll') && !action.auto_resolve) {
    const player = currentPlayer(state);
    if (isCommandRerollAvailable(ctx, state, player, unitId).available) {
      setL(tx, '_awaiting_reroll_decision', true);
      setL(tx, '_reroll_pending_unit_id', unitId);
      setL(tx, '_reroll_pending_roll', { die1, die2, roll_total: rollTotal, leadership, unit_id: unitId, unit_name: name });
      const contextText = `Need ${leadership}+ to pass (rolled ${effective}${effigy(bonus)})`;
      const rollContext = { roll_type: 'battle_shock_test', original_rolls: [die1, die2], total: rollTotal, unit_id: unitId, unit_name: name, context_text: contextText, leadership };
      ctx.logger.info(`CommandPhase: Command Re-roll available for ${name} battle-shock test — pausing for decision`);
      tx.emit({ type: 'decision_required', kind: 'command_reroll', player, data: { unit_id: unitId, player, roll_context: rollContext } });
      return {
        success: true,
        unit_id: unitId,
        unit_name: name,
        die1,
        die2,
        roll_total: rollTotal,
        leadership,
        test_passed: false,
        awaiting_reroll: true,
        message: `${name} FAILED battle-shock test (rolled ${effective}${effigy(bonus)} vs Ld ${leadership}) — Command Re-roll available!`,
      };
    }
  }
  return resolveBattleShockTest(ctx, state, tx, unitId, die1, die2);
}

/** CommandPhase._resolve_battle_shock_test(unit_id, die1, die2): flags as RETURNED diffs. */
export function resolveBattleShockTest(ctx: EngineContext, state: State, tx: Tx, unitId: string, die1: number, die2: number): ProcessResult {
  const unit = unitOf(state, unitId);
  const name = unitName(unit, unitId);
  const leadership = effectiveLeadership(ctx, state, unitId);
  const rollTotal = die1 + die2;
  const bonus = battleShockBonus(ctx, state, unitId);
  const effective = rollTotal + bonus;
  const passed = effective >= leadership;
  if (!L(state)._units_tested.includes(unitId)) setL(tx, '_units_tested', [...L(state)._units_tested, unitId]);

  const units = dictOf(get(state, 'units', {}));
  const changes: Change[] = [];
  if (passed && groupBattleShocked(unitId, units)) {
    // ISS-043 (11e 08.03): a battle-shocked unit that passes recovers — the whole Attached unit (19.01).
    changes.push({ op: 'set', path: `units.${unitId}.flags.battle_shocked`, value: false });
    for (const cid of battleShockGroupOtherIds(state, unitId)) {
      const cu = unitOf(state, cid);
      if (Object.keys(cu).length > 0 && Object.prototype.hasOwnProperty.call(cu, 'flags')) changes.push({ op: 'set', path: `units.${cid}.flags.battle_shocked`, value: false });
    }
    ctx.logger.info(`CommandPhase: ${name} PASSED while battle-shocked — recovered (11e 08.03)`);
  }
  if (!passed) {
    changes.push({ op: 'set', path: `units.${unitId}.flags.battle_shocked`, value: true });
    for (const cidRaw of attachedCharacters(state, unitId)) {
      const cid = gdStr(cidRaw);
      if (Object.keys(unitOf(state, cid)).length > 0) {
        changes.push({ op: 'set', path: `units.${cid}.flags.battle_shocked`, value: true });
        ctx.logger.info(`CommandPhase: Attached character ${cid} also Battle-shocked`);
      }
    }
    if (bonus > 0) ctx.logger.info(`CommandPhase: ${name} FAILED battle-shock test (rolled ${die1}+${die2}=${rollTotal} + Waaagh! Effigy +${bonus} = ${effective} vs Ld ${leadership}) - now Battle-shocked!`);
    else ctx.logger.info(`CommandPhase: ${name} FAILED battle-shock test (rolled ${die1}+${die2}=${rollTotal} vs Ld ${leadership}) - now Battle-shocked!`);
  } else if (bonus > 0) {
    ctx.logger.info(`CommandPhase: ${name} PASSED battle-shock test (rolled ${die1}+${die2}=${rollTotal} + Waaagh! Effigy +${bonus} = ${effective} vs Ld ${leadership})`);
  } else {
    ctx.logger.info(`CommandPhase: ${name} PASSED battle-shock test (rolled ${die1}+${die2}=${rollTotal} vs Ld ${leadership})`);
  }

  const result: ProcessResult = {
    success: true,
    changes,
    unit_id: unitId,
    unit_name: name,
    die1,
    die2,
    roll_total: rollTotal,
    effective_roll: effective,
    battle_shock_bonus: bonus,
    leadership,
    test_passed: passed,
    battle_shocked: !passed,
    message: `${name} ${passed ? 'passed' : 'FAILED'} battle-shock test (rolled ${effective}${effigy(bonus)} vs Ld ${leadership})`,
  };
  addActionToPhaseLog(state, tx, {
    type: 'BATTLE_SHOCK_TEST',
    unit_id: unitId,
    die1,
    die2,
    roll_total: rollTotal,
    effective_roll: effective,
    battle_shock_bonus: bonus,
    leadership,
    passed,
    turn: battleRoundOf(state),
  });
  tx.emit({ type: 'battle_shock_test_resolved', unitId, passed, result: { ...result } });
  return result;
}

/** CommandPhase._handle_use_command_reroll(action). */
export function handleUseCommandReroll(ctx: EngineContext, state: State, tx: Tx, action: Action): ProcessResult {
  const unitId = L(state)._reroll_pending_unit_id;
  const old = structuredClone(L(state)._reroll_pending_roll) as Dict;
  clearRerollPause(tx);
  const name = gdStr(get(old, 'unit_name', unitId));
  const player = currentPlayer(state);
  const strat = executeCommandReroll(ctx, state, tx, player, unitId, { roll_type: 'battle_shock_test', original_rolls: [old.die1, old.die2], unit_name: name });
  if (!strat.success) {
    ctx.logger.info(`CommandPhase: Command Re-roll failed: ${gdStr(get(strat, 'error', ''))}`);
    return resolveBattleShockTest(ctx, state, tx, unitId, gdIntOf(old.die1), gdIntOf(old.die2));
  }
  const src = rollSource(ctx, state, action);
  const d1 = src.rng.randiRange(1, 6);
  const d2 = src.rng.randiRange(1, 6);
  src.save(tx);
  const total = d1 + d2;
  logPhase(ctx, state, `COMMAND RE-ROLL: Battle-shock re-rolled from ${gdStr(old.roll_total)} (${gdStr(old.die1)}+${gdStr(old.die2)}) → ${total} (${d1}+${d2})`);
  ctx.logger.info(`CommandPhase: COMMAND RE-ROLL — ${name} battle-shock re-rolled: ${gdStr(old.roll_total)} → ${total}`);
  tx.emit({ type: 'dice_rolled', phase: Number(state.meta?.phase), dice: { context: 'battle_shock_test', original_rolls: [old.die1, old.die2], new_rolls: [d1, d2], command_reroll: true } });
  return resolveBattleShockTest(ctx, state, tx, unitId, d1, d2);
}

/** CommandPhase._handle_decline_command_reroll. */
export function handleDeclineCommandReroll(ctx: EngineContext, state: State, tx: Tx): ProcessResult {
  const unitId = L(state)._reroll_pending_unit_id;
  const old = structuredClone(L(state)._reroll_pending_roll) as Dict;
  clearRerollPause(tx);
  ctx.logger.info(`CommandPhase: Command Re-roll DECLINED for ${unitId} — resolving with original roll`);
  return resolveBattleShockTest(ctx, state, tx, unitId, gdIntOf(old.die1), gdIntOf(old.die2));
}

function clearRerollPause(tx: Tx): void {
  setL(tx, '_awaiting_reroll_decision', false);
  setL(tx, '_reroll_pending_unit_id', '');
  setL(tx, '_reroll_pending_roll', {});
}

/** CommandPhase._apply_insane_bravery(unit_id, strat_result): auto-pass, no dice, no flag change. */
export function applyInsaneBravery(ctx: EngineContext, state: State, tx: Tx, unitId: string, _stratResult: Dict): ProcessResult {
  const unit = unitOf(state, unitId);
  const name = unitName(unit, unitId);
  // GODOT DEFECT Y2-2: no duplicate check; the raw (not effective) Leadership below. Fixed: each list holds the
  // unit once, and the log / result report the effective Leadership the test was taken against (as every
  // other battle-shock path does: resolveBattleShockTest, applyBattleShockAutoSuccess).
  const faithful = godotDefect(ctx, 'Y2-2');
  if (faithful || !L(state)._units_tested.includes(unitId)) setL(tx, '_units_tested', [...L(state)._units_tested, unitId]);
  if (faithful || !L(state)._units_auto_passed.includes(unitId)) setL(tx, '_units_auto_passed', [...L(state)._units_auto_passed, unitId]);
  ctx.logger.info(`CommandPhase: ${name} AUTO-PASSED battle-shock test via INSANE BRAVERY!`);
  const rawLd = faithful ? get(dictOf(get(dictOf(get(unit, 'meta', {})), 'stats', {})), 'leadership', 7) : effectiveLeadership(ctx, state, unitId);
  addActionToPhaseLog(state, tx, { type: 'BATTLE_SHOCK_TEST', unit_id: unitId, die1: 0, die2: 0, roll_total: 0, leadership: rawLd, passed: true, auto_passed: true, stratagem: 'insane_bravery', turn: battleRoundOf(state) });
  const result: ProcessResult = {
    success: true,
    unit_id: unitId,
    unit_name: name,
    die1: 0,
    die2: 0,
    roll_total: 0,
    leadership: rawLd,
    test_passed: true,
    battle_shocked: false,
    auto_passed: true,
    stratagem_used: 'insane_bravery',
    message: `${name} AUTO-PASSED battle-shock test (INSANE BRAVERY - 1 CP)`,
  };
  tx.emit({ type: 'battle_shock_test_resolved', unitId, passed: true, result: { ...result } });
  return result;
}

/** CommandPhase._apply_battle_shock_auto_success(unit_id, source) (MOB MENTALITY). */
export function applyBattleShockAutoSuccess(ctx: EngineContext, state: State, tx: Tx, unitId: string, source: string): ProcessResult {
  const unit = unitOf(state, unitId);
  const name = unitName(unit, unitId);
  const leadership = effectiveLeadership(ctx, state, unitId);
  if (!L(state)._units_tested.includes(unitId)) setL(tx, '_units_tested', [...L(state)._units_tested, unitId]);
  if (!L(state)._units_auto_passed.includes(unitId)) setL(tx, '_units_auto_passed', [...L(state)._units_auto_passed, unitId]);
  const changes: Change[] = [];
  if (groupBattleShocked(unitId, dictOf(get(state, 'units', {})))) {
    changes.push({ op: 'set', path: `units.${unitId}.flags.battle_shocked`, value: false });
    for (const cid of battleShockGroupOtherIds(state, unitId)) {
      if (Object.keys(unitOf(state, cid)).length > 0) changes.push({ op: 'set', path: `units.${cid}.flags.battle_shocked`, value: false });
    }
  }
  ctx.logger.info(`CommandPhase: ${name} AUTO-PASSED battle-shock test via ${source}${changes.length > 0 ? ' — recovered (11e 08.03)' : ''}`);
  addActionToPhaseLog(state, tx, { type: 'BATTLE_SHOCK_TEST', unit_id: unitId, die1: 0, die2: 0, roll_total: 0, leadership, passed: true, auto_passed: true, source, turn: battleRoundOf(state) });
  const result: ProcessResult = {
    success: true,
    changes,
    unit_id: unitId,
    unit_name: name,
    die1: 0,
    die2: 0,
    roll_total: 0,
    leadership,
    test_passed: true,
    battle_shocked: false,
    auto_passed: true,
    auto_pass_source: source,
    message: `${name} AUTO-PASSED battle-shock test (${source})`,
  };
  tx.emit({ type: 'battle_shock_test_resolved', unitId, passed: true, result: { ...result } });
  return result;
}

/** CommandPhase._validate_battle_shock_test(action). */
export function validateBattleShockTest(state: State, action: Action): string[] {
  const errors: string[] = [];
  const unitId = gdStr(action.unit_id ?? '');
  if (unitId === '') return ['Missing unit_id for battle-shock test'];
  const unit = unitOf(state, unitId);
  if (Object.keys(unit).length === 0) return [`Unit not found: ${unitId}`];
  if (get(unit, 'owner', 0) != currentPlayer(state)) errors.push(`Unit ${unitId} does not belong to active player`);
  if (!L(state)._units_needing_test.includes(unitId)) errors.push(`Unit ${unitId} does not need a battle-shock test`);
  if (L(state)._units_tested.includes(unitId)) errors.push(`Unit ${unitId} has already taken a battle-shock test this phase`);
  return errors;
}

/** CommandPhase.get_battle_shock_queue(include_tested): the roll-call queue, in resolution order. */
export function getBattleShockQueue(ctx: EngineContext, state: State, includeTested = false): Dict[] {
  const queue: Dict[] = [];
  const player = currentPlayer(state);
  const loc = L(state);
  for (const unitIdRaw of loc._units_needing_test) {
    const unitId = gdStr(unitIdRaw);
    const tested = loc._units_tested.includes(unitId);
    if (tested && !includeTested) continue;
    const unit = unitOf(state, unitId);
    if (Object.keys(unit).length === 0) continue;
    let alive = 0;
    let total = 0;
    for (const m of arrOf(get(unit, 'models', []))) {
      total += 1;
      if (isAlive(m)) alive += 1;
    }
    for (const cid of attachedCharacters(state, unitId)) {
      for (const m of arrOf(get(unitOf(state, gdStr(cid)), 'models', []))) {
        total += 1;
        if (isAlive(m)) alive += 1;
      }
    }
    const isShocked = flagOn(unit, 'battle_shocked');
    const belowHalf = isBelowHalfStrengthCombined(state, unitId);
    const atHalf = isAtHalfStrengthCombined(state, unitId);
    let strengthText = `${alive} of ${total} models remaining`;
    if (total === 1) {
      const models = arrOf(get(unit, 'models', []));
      const m0 = models.length > 0 ? dictOf(models[0]) : {};
      const maxW = gdIntOf(get(m0, 'wounds', 1));
      const curW = gdIntOf(get(m0, 'current_wounds', maxW));
      strengthText = `${curW} of ${maxW} wounds remaining`;
    }
    const cdMod = gdIntOf(ctx.codex.sum('battle_shock_roll_modifier', env(ctx, state), unitId));
    let reason: string;
    let reasonText: string;
    if (isShocked) [reason, reasonText] = ['shocked', 'Already Battle-shocked — pass to recover'];
    else if (belowHalf) [reason, reasonText] = ['below_half', 'Below Half-strength'];
    else if (atHalf) [reason, reasonText] = ['at_half', 'At Half-strength'];
    else if (cdMod !== 0) [reason, reasonText] = ['creeping_dread', 'Creeping Dread (Null Maiden Vigil) — PSYKER / below starting strength within 12" of Anathema Psykana'];
    else [reason, reasonText] = ['queued', 'Battle-shock test outstanding'];
    if (cdMod !== 0 && reason !== 'creeping_dread') reasonText += ` · Creeping Dread: ${cdMod} to the roll`;
    const ibAvailable = !tested && canUseStratagem(ctx, state, player, 'insane_bravery', unitId).can_use;
    queue.push({
      unit_id: unitId,
      unit_name: unitName(unit, unitId),
      owner: gdIntOf(get(unit, 'owner', 0)),
      leadership: effectiveLeadership(ctx, state, unitId),
      battle_shock_bonus: getBattleShockBonus(unitId) + cdMod,
      battle_shock_malus: cdMod,
      battle_shock_malus_source: cdMod !== 0 ? 'Creeping Dread' : '',
      alive,
      total,
      strength_text: strengthText,
      reason,
      reason_text: reasonText,
      was_battle_shocked: isShocked,
      insane_bravery_available: ibAvailable,
      tested,
      auto_passed: loc._units_auto_passed.includes(unitId),
    });
  }
  return queue;
}

/** CommandPhase.get_untested_battle_shock_units. */
export function getUntestedBattleShockUnits(state: State): Dict[] {
  const loc = L(state);
  const out: Dict[] = [];
  for (const raw of loc._units_needing_test) {
    const unitId = gdStr(raw);
    if (loc._units_tested.includes(unitId)) continue;
    const unit = unitOf(state, unitId);
    out.push({
      unit_id: unitId,
      unit_name: unitName(unit, unitId),
      leadership: get(dictOf(get(dictOf(get(unit, 'meta', {})), 'stats', {})), 'leadership', 7),
      player: get(unit, 'owner', 0),
    });
  }
  return out;
}
