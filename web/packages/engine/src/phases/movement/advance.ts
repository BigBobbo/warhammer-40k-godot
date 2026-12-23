// MovementPhase.gd BEGIN_ADVANCE, the advance roll and its re-rolls (lines
// 660-668, 1259-1701, 4106-4151): flat-advance effects (Turbo Boostas,
// Boardin' Rush, auto-advance 6), codex "change the roll to a 6" sites, the
// D6 (payload.rng_seed or the shared test-seed counter), Thundering Wagons /
// Unstoppable Momentum overrides, ability re-rolls, then a Command Re-roll
// (or a free codex re-roll) offered as a pause (_awaiting_reroll_decision)
// answered by USE_COMMAND_REROLL / DECLINE_COMMAND_REROLL.

import type { Change } from '../../core/diff.ts';
import type { Action, ProcessResult } from '../../core/registry.ts';
import { str as gdStr } from '../../compat/format.ts';
import { hasEffectAutoAdvance6, hasEffectFlatAdvance, hasEffectRerollAdvance } from '../../effects/query.ts';
import { isSuperHeavyWalker } from '../../rules/unit-abilities.ts';
import { takeToSkiesModifier } from '../../rules/movetypes/basic.ts';
import { pivotValueForUnit } from '../../rules/movement.ts';
import { playerHasDetachment } from '../../abilities/faction.ts';
import { executeCommandReroll, isCommandRerollAvailable } from '../../stratagems/core/shooting-command.ts';
import { currentPlayer, getUnit, payloadRngSeed } from '../base.ts';
import { unported } from '../unported.ts';
import { result, logPhase } from './context.ts';
import type { MCtx } from './context.ts';
import { keywordsOf } from './geometry.ts';
import { appendDiceLog, ml, mlGet, putMove, setMl } from './local.ts';
import type { Dict } from './local.ts';
import { openSelectedToMoveWindows, unitMovement } from './moves.ts';
import { cloneStructured } from '../../core/structured-clone.ts';
import { gameLog } from '../../core/game-log.ts';

const truthy = (v: unknown): boolean => v !== null && v !== undefined && v !== false && v !== 0 && v !== '';
const gdInt = (v: unknown): number => Math.trunc(Number(v ?? 0)) || 0;
const FLAG_ERE_WE_GO = 'ork11e_ere_we_go';
/** advance_roll_bonus: each module's dice-log type at its Godot site (MovementPhase.gd:1503-1527). */
const ADVANCE_BONUS_LABELS: { readonly [script: string]: string } = { CustodesDetachments: 'Auric Eagle', SWDetachments11e: 'Encircling Jaws', OrkAbilities11e: 'Fuel-mixa Grot' };

const hasKw = (u: Dict, k: string): boolean => keywordsOf(u).some((x) => String(x).toUpperCase() === k.toUpperCase());

/** FactionAbilityManager.unit_can_turbo_boost (Speedwaaagh! Turbo Boostas). */
function unitCanTurboBoost(m: MCtx, unit: Dict): boolean {
  const owner = gdInt(unit.owner);
  if (owner <= 0) return false;
  if (!playerHasDetachment(m.state, owner, 'Speedwaaagh!')) return false;
  if (hasKw(unit, 'AIRCRAFT')) return false;
  return hasKw(unit, 'SPEED FREEKS') || hasKw(unit, 'TRUKK');
}

/** FactionAbilityManager.get_thundering_wagons_advance_override (Rollin' Deff). */
function thunderingWagonsOverride(m: MCtx, unit: Dict): number {
  const owner = gdInt(unit.owner);
  if (owner <= 0) return 0;
  if (!playerHasDetachment(m.state, owner, "Rollin' Deff")) return 0;
  return hasKw(unit, 'BATTLEWAGON') || hasKw(unit, 'KILL RIG') || hasKw(unit, 'HUNTA RIG') ? 6 : 0;
}

/** FactionAbilityManager.unit_has_detachment_advance_reroll: a 10e rule, false at 11e. */
function detachmentAdvanceReroll(_unit: Dict): boolean {
  return false;
}

/** BEGIN_ADVANCE: unit_selected_to_move, then the advance. */
export function processBeginAdvance(m: MCtx, action: Action): ProcessResult {
  if (openSelectedToMoveWindows(m, action, 'advance')) return result(true, []);
  return processBeginAdvanceAfterWindows(m, action);
}

/** MovementPhase._process_begin_advance_after_windows. */
export function processBeginAdvanceAfterWindows(m: MCtx, action: Action): ProcessResult {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const unit = getUnit(m.state, unitId);
  const moveInches = unitMovement(m, unit);
  const payload = (action.payload ?? {}) as Dict;
  const henv = { ctx: m.ctx, state: m.state };
  const tts = mlGet(m.state, '_pending_take_to_skies');
  tts[unitId] = truthy(payload.take_to_skies ?? false) && keywordsOf(unit).includes('FLY') && !m.ctx.codex.any('cannot_take_to_skies', henv, unitId);
  setMl(m.tx, '_pending_take_to_skies', tts);
  const shw = mlGet(m.state, '_pending_shw_mobile');
  shw[unitId] = truthy(payload.shw_mobile_gamble ?? false) && isSuperHeavyWalker(unit);
  setMl(m.tx, '_pending_shw_mobile', shw);
  const tb = mlGet(m.state, '_pending_turbo_boost');
  tb[unitId] = truthy(payload.turbo_boost ?? false) && unitCanTurboBoost(m, unit);
  setMl(m.tx, '_pending_turbo_boost', tb);

  const unitName = gdStr(unit.meta?.name ?? unitId);
  if (tb[unitId]) {
    logPhase(m, () => `Advance: ${unitName} uses its turbo (Turbo Boostas) — no roll, flat 24" move`);
    return resolveAdvanceRoll(m, unitId, 0, false);
  }
  if (truthy(unit.flags?.effect_boardin_rush ?? false)) {
    logPhase(m, () => `Advance: ${unitName} → Boardin' Rush active — skip roll, +6" to Move`);
    return resolveAdvanceRoll(m, unitId, 6, false);
  }
  if (hasEffectFlatAdvance(unit) || hasEffectAutoAdvance6(unit)) {
    logPhase(m, () => `Advance: ${unitName} → auto advance ability active — skip roll, +6" to Move`);
    return resolveAdvanceRoll(m, unitId, 6, false);
  }
  if (m.ctx.codex.any('shokk_boosta_active', henv, unitId)) {
    logPhase(m, () => `Advance: ${unitName} → Shokk-boosta — advance roll is a 6`);
    return resolveAdvanceRoll(m, unitId, 6, true);
  }
  // advance_roll_six: WIND WALKER (SWAbilities11e) and SUDDEN ONSLAUGHT (SMCodex11e) share the hook.
  if (m.ctx.codex.any('advance_roll_six', henv, unitId)) {
    logPhase(m, () => `Advance: ${unitName} → advance roll changed to a 6`);
    return resolveAdvanceRoll(m, unitId, 6, true);
  }
  if (m.ctx.codex.any('veil_of_time_active', henv, unitId)) {
    logPhase(m, () => `Advance: ${unitName} → Veil of Time — advance roll changed to a 6`);
    return resolveAdvanceRoll(m, unitId, 6, true);
  }
  // RulesEngine.RNGService.new(payload.rng_seed): the seed, else the shared counter (single player never has a network seed).
  const rng = m.ctx.seeds.newRng(payloadRngSeed(action));
  let roll = rng.rollD6(1)[0];
  logPhase(m, () => `Advance: ${unitName} → D6 = ${roll}`);
  let twOverride = thunderingWagonsOverride(m, unit);
  if (twOverride > 0) {
    roll = twOverride;
    logPhase(m, () => `Advance: ${unitName} — Thundering Wagons, flat ${twOverride}" (no roll)`);
  }
  let changedByCodex = false;
  const ovr = gdInt(m.ctx.codex.sum('advance_roll_override', henv, unit));
  if (twOverride === 0 && ovr > 0 && roll < 6) {
    logPhase(m, () => `Advance: ${unitName} — Unstoppable Momentum: advance roll ${roll} changed to a 6`);
    m.tx.apply('mid_action', m.ctx.codex.each('report_advance_roll_changed', henv, unitId, roll));
    roll = gdInt(m.ctx.codex.sum('advance_roll_override', henv, unit));
    twOverride = roll;
    changedByCodex = true;
  }
  const abilityReroll = hasEffectRerollAdvance(unit, henv) || detachmentAdvanceReroll(unit);
  if (twOverride === 0 && roll <= 3 && abilityReroll) {
    const rr = rng.rollD6(1)[0];
    logPhase(m, () => `Advance re-roll (ability): ${unitName} re-rolls ${roll} → ${rr}`);
    roll = rr;
  }
  const player = currentPlayer(m.state);
  let rerollAvailable = false;
  // free_advance_reroll_source: Waaagh! (OrkArmyRules11e), then SMDetachmentsA / SMDetachmentsB (one hook).
  let freeSource = '';
  if (twOverride === 0 && roll < 6 && !abilityReroll) freeSource = gdStr(m.ctx.codex.first('free_advance_reroll_source', henv, unit) ?? '');
  if (freeSource === '' && !changedByCodex) {
    const check = isCommandRerollAvailable(m.ctx, m.state, player, unitId);
    rerollAvailable = check.available;
    if (!rerollAvailable) m.ctx.logger.info(() => `MovementPhase: Command Re-roll not offered for ${unitName} advance — ${check.reason}`);
  }
  if (freeSource !== '') {
    rerollAvailable = true;
    m.ctx.logger.info(() => `MovementPhase: ${freeSource} free advance re-roll offered for ${unitName} (rolled ${roll})`);
  }
  if (rerollAvailable) {
    setMl(m.tx, '_awaiting_reroll_decision', true);
    setMl(m.tx, '_reroll_pending_unit_id', unitId);
    setMl(m.tx, '_reroll_pending_data', { advance_roll: roll, move_inches: moveInches, unit_id: unitId, unit_name: unitName, free_ability: freeSource });
    const bonus = twOverride === 0 ? gdInt(unit.flags?.[FLAG_ERE_WE_GO] ?? 0) : 0;
    let text = `Advance roll: ${roll} (M ${Math.trunc(moveInches)}" + ${roll}" = ${Math.trunc(moveInches + roll)}" total)`;
    if (bonus !== 0) text = `Advance roll: ${roll} ${bonus >= 0 ? '+' : ''}${bonus} (M ${Math.trunc(moveInches)}" + ${roll + bonus}" = ${Math.trunc(moveInches + roll + bonus)}" total)`;
    // emit_signal("command_reroll_opportunity", unit_id, current_player, roll_context): the same
    // shape as CommandPhase's (battle-shock.ts) — {unit_id, player, roll_context}.
    const rollContext = { roll_type: 'advance_roll', original_rolls: [roll], total: roll, unit_id: unitId, unit_name: unitName, context_text: text, free_ability_name: freeSource };
    m.tx.emit({ type: 'decision_required', kind: 'command_reroll', player, data: { unit_id: unitId, player, roll_context: rollContext } });
    m.ctx.logger.info(() => `MovementPhase: Command Re-roll available for ${unitName} advance — pausing for decision`);
    return result(true, [], '', { dice: [{ context: 'advance', n: 1, rolls: [roll] }], awaiting_reroll: true });
  }
  return resolveAdvanceRoll(m, unitId, roll);
}

/** MovementPhase._resolve_advance_roll(unit_id, advance_roll, is_roll). */
export function resolveAdvanceRoll(m: MCtx, unitId: string, advanceRollIn: number, isRoll = true): ProcessResult {
  let advanceRoll = advanceRollIn;
  const unit = getUnit(m.state, unitId);
  let moveInches = unitMovement(m, unit);
  const henv = { ctx: m.ctx, state: m.state };
  const tts = mlGet(m.state, '_pending_take_to_skies');
  const tookToSkies = truthy(tts[unitId] ?? false);
  delete tts[unitId];
  setMl(m.tx, '_pending_take_to_skies', tts);
  const shwm = mlGet(m.state, '_pending_shw_mobile');
  const shwMobile = truthy(shwm[unitId] ?? false);
  delete shwm[unitId];
  setMl(m.tx, '_pending_shw_mobile', shwm);
  if (tookToSkies) {
    const flyMod = takeToSkiesModifier(unit);
    moveInches = Math.max(0.0, moveInches + flyMod);
    logPhase(m, () => `[11e] ${unitId} takes to the skies: advance cap (${moveInches} + ${advanceRoll})" (${flyMod >= 0 ? '+' : ''}${flyMod.toFixed(1)}")`);
  }
  const tbm = mlGet(m.state, '_pending_turbo_boost');
  const turbo = truthy(tbm[unitId] ?? false);
  delete tbm[unitId];
  setMl(m.tx, '_pending_turbo_boost', tbm);
  if (turbo) {
    moveInches = 24.0;
    logPhase(m, () => `[Speedwaaagh!] ${unitId} turbo-boosts: Move = flat 24" this phase`);
  }
  const name = gdStr(unit.meta?.name ?? unitId);
  const dice = (type: string, raw: number, bonus: number): void =>
    appendDiceLog(m.state, m.tx, { unit_id: unitId, unit_name: name, type, roll: raw, result: `Advance roll ${raw} ${bonus >= 0 ? '+' : ''}${bonus} = ${raw + bonus}` });
  const ewg = gdInt(unit.flags?.[FLAG_ERE_WE_GO] ?? 0);
  if (ewg !== 0 && isRoll) {
    dice("'ERE WE GO", advanceRoll, ewg);
    advanceRoll += ewg;
  }
  // advance_roll_bonus: Auric Eagle (CustodesDetachments), Encircling Jaws (SWDetachments11e), Fuel-mixa Grot
  // (OrkAbilities11e) — one hook name, but Godot calls each module at its own site with its own dice-log
  // type and phase line (MovementPhase.gd:1503-1527), in that (HOOK_SPECS impls) order.
  if (isRoll) {
    for (const r of m.ctx.codex.results('advance_roll_bonus', henv, unit)) {
      const ab = gdInt(r.value);
      if (ab === 0) continue;
      const label = ADVANCE_BONUS_LABELS[r.source.split('.')[0]] ?? r.source;
      logPhase(m, () => `${label}: ${unitId} advance roll ${advanceRoll} ${ab >= 0 ? '+' : ''}${ab} = ${advanceRoll + ab}`);
      dice(label, advanceRoll, ab);
      advanceRoll += ab;
    }
    const fv = (m.ctx.codex.first('fervour_bonus', henv, unitId) ?? { bonus: 0 }) as Dict;
    if (gdInt(fv.bonus) !== 0) {
      dice('Fervour of the Ancients', advanceRoll, gdInt(fv.bonus));
      advanceRoll += gdInt(fv.bonus);
    }
    // SPEAR OF CHOGORIS (SMAbilitiesC, MovementPhase.gd:1536-1543) then ANGEL'S WRATH (SMAbilitiesA, :1544-1551):
    // two Godot calls, two hooks (gen-codex-hooks SPLITS), both added.
    const smc = (m.ctx.codex.first('sm_ability_c_roll_bonus', henv, unitId) ?? { bonus: 0, source: '' }) as Dict;
    if (gdInt(smc.bonus) !== 0) {
      logPhase(m, () => `${gdStr(smc.source)}: ${unitId} advance roll ${advanceRoll} ${gdInt(smc.bonus) >= 0 ? '+' : ''}${gdInt(smc.bonus)} = ${advanceRoll + gdInt(smc.bonus)}`);
      dice('Spear of Chogoris', advanceRoll, gdInt(smc.bonus));
      advanceRoll += gdInt(smc.bonus);
    }
    const sma = (m.ctx.codex.first('sm_ability_a_roll_bonus', henv, unitId) ?? { bonus: 0, source: '' }) as Dict;
    if (gdInt(sma.bonus) !== 0) {
      logPhase(m, () => `${gdStr(sma.source)}: ${unitId} advance roll ${advanceRoll} ${gdInt(sma.bonus) >= 0 ? '+' : ''}${gdInt(sma.bonus)} = ${advanceRoll + gdInt(sma.bonus)}`);
      dice(gdStr(sma.source), advanceRoll, gdInt(sma.bonus));
      advanceRoll += gdInt(sma.bonus);
    }
  }
  const totalMove = moveInches + advanceRoll;
  const pivot = pivotValueForUnit(unit);
  putMove(m.tx, unitId, {
    mode: 'ADVANCE',
    took_to_skies: tookToSkies,
    shw_mobile: shwMobile,
    turbo_boost: turbo,
    mode_locked: false,
    completed: false,
    move_cap_inches: totalMove,
    advance_roll: advanceRoll,
    model_moves: [],
    staged_moves: [],
    original_positions: {},
    original_rotations: {},
    model_distances: {},
    dice_rolls: [{ context: 'advance', rolls: [advanceRoll] }],
    pivot_value: pivot,
    pivot_cost_applied: false,
    group_moves: [],
    group_selection: [],
    group_formation: {},
  });
  appendDiceLog(m.state, m.tx, { unit_id: unitId, unit_name: name, type: 'Advance', roll: advanceRoll, result: `Move cap = ${Math.trunc(totalMove)}" (M ${Math.trunc(moveInches)}" + ${advanceRoll}")` });
  m.tx.emit({ type: 'phase_signal', name: 'unit_move_begun', data: { unit_id: unitId, mode: 'ADVANCE' } });
  logPhase(m, () => `Advance: ${name} → D6 = ${advanceRoll} → Move cap = ${Math.trunc(totalMove)}"`);
  // GameEventLog.add_player_entry(owner, ...) (MovementPhase.gd:1592-1605): the advance roll as the player sees it.
  {
    const owner = gdInt(unit.owner ?? 0);
    const tail = `total move = ${Math.trunc(totalMove)}" (M ${Math.trunc(moveInches)}" + ${advanceRoll}")`;
    const text = ewg !== 0 && isRoll
      ? `${name} advances: rolled [${advanceRoll - ewg}] ${ewg >= 0 ? '+' : ''}${ewg} ('ERE WE GO) = ${advanceRoll} — ${tail}`
      : `${name} advances: rolled [${advanceRoll}] — ${tail}`;
    gameLog(m.ctx, owner, text, () => `GameEventLog: P${owner}: ${text}`);
  }
  const changes: Change[] = [
    { op: 'set', path: `units.${unitId}.flags.advanced`, value: true },
    { op: 'set', path: `units.${unitId}.flags.move_cap_inches`, value: totalMove },
    { op: 'set', path: `units.${unitId}.flags.movement_active`, value: true },
  ];
  return result(true, changes, '', { dice: [{ context: 'advance', n: 1, rolls: [advanceRoll] }] });
}

/** Validation of USE_COMMAND_REROLL / DECLINE_COMMAND_REROLL. */
export function validateRerollDecision(m: MCtx): Dict {
  // GODOT DEFECT Y3-4: only the re-roll answers check the pause (MovementPhase.gd:475-482); BEGIN_* /
  // REMAIN_STATIONARY / END_MOVEMENT still validate while _awaiting_reroll_decision (test/movement-reroll-pause.test.ts).
  if (!ml(m.state)._awaiting_reroll_decision) return { valid: false, errors: ['Not awaiting a Command Re-roll decision'] };
  return { valid: true };
}

function takePending(m: MCtx): { unitId: string; data: Dict } {
  const l = ml(m.state);
  const unitId = gdStr(l._reroll_pending_unit_id ?? '');
  const data = cloneStructured(l._reroll_pending_data ?? {}) as Dict;
  setMl(m.tx, '_awaiting_reroll_decision', false);
  setMl(m.tx, '_reroll_pending_unit_id', '');
  setMl(m.tx, '_reroll_pending_data', {});
  return { unitId, data };
}

/** MovementPhase._process_use_command_reroll. */
export function processUseCommandReroll(m: MCtx, action: Action): ProcessResult {
  const { unitId, data } = takePending(m);
  const unitName = gdStr(data.unit_name ?? unitId);
  const oldRoll = gdInt(data.advance_roll ?? 0);
  const player = currentPlayer(m.state);
  const free = gdStr(data.free_ability ?? '');
  if (free !== '') {
    logPhase(m, () => `${free}: ${unitName} re-rolls its advance roll ${oldRoll} (free)`);
    // GameEventLog.add_player_entry (MovementPhase.gd:1647).
    const text = `${free}: ${unitName} re-rolls its advance roll (free) — was ${oldRoll}`;
    gameLog(m.ctx, player, text, () => `GameEventLog: P${player}: ${text}`);
  } else {
    const r = executeCommandReroll(m.ctx, m.state, m.tx, player, unitId, { roll_type: 'advance_roll', original_rolls: [oldRoll], unit_name: unitName });
    if (!r.success) {
      m.ctx.logger.info(() => `MovementPhase: Command Re-roll failed: ${gdStr(r.error ?? '')}`);
      return resolveAdvanceRoll(m, unitId, oldRoll);
    }
  }
  const rng = m.ctx.seeds.newRng(payloadRngSeed(action));
  const newRoll = rng.rollD6(1)[0];
  const label = free !== '' ? `${free.toUpperCase()} FREE RE-ROLL` : 'COMMAND RE-ROLL';
  logPhase(m, () => `${label}: Advance re-rolled from ${oldRoll} → ${newRoll}`);
  m.tx.emit({ type: 'phase_signal', name: 'command_reroll_completed', data: { original_rolls: [oldRoll], new_rolls: [newRoll], context: 'advance_roll' } });
  appendDiceLog(m.state, m.tx, {
    unit_id: unitId,
    unit_name: unitName,
    type: free === '' ? 'Command Re-roll' : `${free} re-roll`,
    roll: newRoll,
    result: `Advance rerolled: ${oldRoll} → ${newRoll} (${free !== '' ? 'free' : '1 CP'})`,
  });
  return resolveAdvanceRoll(m, unitId, newRoll);
}

/** MovementPhase._process_decline_command_reroll. */
export function processDeclineCommandReroll(m: MCtx, _action: Action): ProcessResult {
  const { unitId, data } = takePending(m);
  m.ctx.logger.info(() => `MovementPhase: Command Re-roll DECLINED for ${unitId} — resolving with original roll`);
  return resolveAdvanceRoll(m, unitId, gdInt(data.advance_roll ?? 0));
}
