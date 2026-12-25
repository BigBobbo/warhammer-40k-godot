// StratagemManager.use_stratagem (StratagemManager.gd:1310-1550): validate,
// pay CP (discounts / Lord of Deceit / codex overrides), record the usage,
// log STRATAGEM_USED to the phase log, apply the effects, track the active
// effect, and hand back the codex/core follow-up.
//
// Godot applies the CP diff and the effect diffs immediately
// (_safe_apply_state_changes) AND returns them; here they are applied through
// `tx` at the same points and returned. The stratagem_used signal is a
// `stratagem_used` engine event.

import type { Change } from '../core/diff.ts';
import type { Tx } from '../core/tx.ts';
import type { EngineContext } from '../engine/context.ts';
import { str as gdStr } from '../compat/format.ts';
import { addActionToPhaseLog } from '../core/history.ts';
import { gameLog } from '../core/game-log.ts';
import { applyStratagemEffects } from './apply.ts';
import { addActiveEffect } from './effects.ts';
import {
  activePlayer,
  appendUsageDiffs,
  battleRound,
  currentPhase,
  env,
  get,
  isDict,
  playerCp,
  registry,
  resolveCoreId,
} from './registry.ts';
import type { Dict, State, UsageRecord } from './registry.ts';
import { baseCpCost, canUseStratagem, codexHandles, codexStratagemOverride, lordOfDeceitCpIncrease, orkCpDiscount, smHonourOrDeathDiscount, smLaurelsDiscount, smTeleportHomerDiscount, swAbilityCpDiscount, swCpDiscount } from './validate.ts';

export interface UseResult {
  success: boolean;
  error?: string;
  effects?: unknown[];
  diffs: Change[];
  message?: string;
  stratagem_name?: string;
  cp_cost?: number;
  followup?: Dict;
  /** codex rule offers (WP-O34): re-offer the window afterwards */
  reopen_window?: boolean;
  [key: string]: unknown;
}

/** The effect duration parsed from the effect text (Issue #368). */
export function expiryFor(strat: Dict): string {
  let expires = 'end_of_phase';
  const t = gdStr(get(strat, 'effect_text', '')).toLowerCase();
  if (t.includes('until the end of the turn') || t.includes('until the end of your turn')) expires = 'end_of_turn';
  if (t.includes('until the start of the next command phase')) expires = 'end_of_turn';
  if (t.includes('until the start of your next command phase')) expires = 'next_own_command_phase';
  if (gdStr(get(strat, 'name', '')).toUpperCase() === 'GRAB AND BASH') expires = 'next_own_command_phase';
  return expires;
}

/**
 * A codex use() / use_rule_offer() answer. The Godot codex modules write
 * their effects in place (OrkDetachments11e._apply -> PhaseManager
 * .apply_state_changes, …) and also return them as `diffs` for the action
 * result; here the returned diffs are applied as that in-place write
 * ('mid_action') so a follow-up or re-offer reads them, and returned for the
 * result as before (set ops: idempotent).
 */
function codexResult(tx: Tx, r: unknown): UseResult {
  const d = isDict(r) ? r : {};
  const res = { ...d, success: !!get(d, 'success', false), diffs: get<Change[]>(d, 'diffs', []) } as UseResult;
  if (res.success && res.diffs.length > 0) tx.apply('mid_action', res.diffs);
  return res;
}

/** StratagemManager.use_stratagem(player, id, target, context). */
export function useStratagem(ctx: EngineContext, state: State, tx: Tx, player: number, stratagemIdIn: string, targetUnitId = '', context: Dict = {}): UseResult {
  const e = { ...env(ctx, state), tx };
  // Datasheet-ability cards (Ork / Custodes / SW / SM B / SM C / SM A) — 0 CP, the module's own use().
  if (ctx.codex.any('handles_id', e, stratagemIdIn)) return codexResult(tx, ctx.codex.first('use', e, player, stratagemIdIn, targetUnitId, context));
  const stratagemId = resolveCoreId(ctx, state, stratagemIdIn);
  // Detachment-rule / enhancement offers (Ork, Custodes, SW, SM B; SM A by prefix) — free.
  if (ctx.codex.any('is_rule_offer_id', e, stratagemId) || stratagemId.startsWith('sm11e_rule_')) {
    return codexResult(tx, ctx.codex.first('use_rule_offer', e, player, stratagemId, targetUnitId, context));
  }
  const v = canUseStratagem(ctx, state, player, stratagemId, targetUnitId, context);
  if (!v.can_use) return { success: false, error: v.reason, diffs: [] };

  const strat = registry(ctx, state).stratagems[stratagemId] as Dict;
  const diffs: Change[] = [];

  let cost = baseCpCost(ctx, state, strat, context);
  const swiftRuin = ctx.codex.any('swift_ruin_applies', e, player, strat, targetUnitId);
  if (swiftRuin) {
    cost = Math.max(cost - 1, 0);
    tx.apply('mid_action', ctx.codex.each('swift_ruin_record', e, player));
  }
  // The per-target codex discounts, each module at its own Godot site (StratagemManager.gd:1364-1410).
  if (targetUnitId !== '' && cost > 0) {
    const d = orkCpDiscount(ctx, state, gdStr(get(strat, 'name', '')), targetUnitId); // Ork TRAMPLASQUIG CHARGE :1366
    if (d > 0) cost = Math.max(cost - d, 0);
  }
  if (targetUnitId !== '' && cost > 0 && swAbilityCpDiscount(ctx, state, player, targetUnitId) > 0) {
    // SW ANCIENT TACTICIAN :1371-1373
    cost = Math.max(cost - 1, 0);
    tx.apply('mid_action', ctx.codex.each('sw_ability_record_cp_discount', e, player, targetUnitId, gdStr(get(strat, 'name', stratagemId))));
  }
  if (targetUnitId !== '' && cost > 0 && smTeleportHomerDiscount(ctx, state, player, stratagemId, targetUnitId) > 0) {
    // SM TELEPORT HOMER :1375-1377 (Godot applied the record itself)
    cost = Math.max(cost - 1, 0);
    tx.apply('mid_action', ctx.codex.each('sm_ability_a_record_cp_discount', e, player, targetUnitId));
  }
  if (targetUnitId !== '') cost += lordOfDeceitCpIncrease(state, player, targetUnitId);
  const ov = codexStratagemOverride(ctx, state, player, stratagemId, targetUnitId);
  if (get(ov, 'applies', false)) {
    cost = Math.max(0, cost + Number(get(ov, 'cost_delta', 0)));
    diffs.push(...(ctx.codex.concat('record_stratagem_override', e, ov) as Change[]));
  }
  const sw = swCpDiscount(ctx, state, player, stratagemId, targetUnitId);
  if (Object.keys(sw).length > 0 && cost > 0) {
    // SW Countercharge :1396-1399
    cost = Math.max(0, cost - Number(get(sw, 'discount', 0)));
    diffs.push(...(ctx.codex.concat('sw_detachment_record_cp_discount', e, sw) as Change[]));
  }
  const smB = smLaurelsDiscount(ctx, state, player, stratagemId, targetUnitId);
  if (Object.keys(smB).length > 0 && cost > 0) {
    // SM Laurels of Vigilance :1401-1405
    cost = Math.max(0, cost - Number(get(smB, 'discount', 0)));
    diffs.push(...(ctx.codex.concat('sm_detachment_record_cp_discount', e, smB) as Change[]));
  }
  if (cost > 0 && smHonourOrDeathDiscount(ctx, state, player, stratagemId, targetUnitId) > 0) cost = Math.max(0, cost - 1); // SM Honour or Death :1407-1409

  const current = playerCp(state, player);
  const newCp = current - cost;
  diffs.push({ op: 'set', path: `players.${player}.cp`, value: newCp });

  const record: UsageRecord = {
    stratagem_id: stratagemId,
    player,
    target_unit_id: targetUnitId,
    turn: battleRound(state),
    phase: currentPhase(state),
    active_player: activePlayer(state),
  };
  if (swiftRuin) record.cus11e_swift_ruin = true;
  if (get(ov, 'applies', false)) record.cus11e_free_use = true;
  tx.apply('mid_action', appendUsageDiffs(state, player, record));
  tx.apply('mid_action', diffs);

  // GameEventLog.add_player_entry(player, "Used X (N CP)[ on Y][ — variant]") (StratagemManager.gd:1449-1474): the
  // player's Game Log line (not state); the logger line is GameEventLog._add_entry's DebugLogger line.
  {
    const tu = targetUnitId !== '' ? ((state.units ?? {}) as Dict)[targetUnitId] : undefined;
    const targetName = targetUnitId === '' ? '' : gdStr(tu?.meta?.display_name ?? tu?.meta?.name ?? targetUnitId);
    const line = useLogText(ctx, state, strat, cost, swiftRuin, targetName, context);
    gameLog(ctx, player, line, () => `GameEventLog: P${player}: ${line}`);
  }

  addActionToPhaseLog(state, tx, {
    type: 'STRATAGEM_USED',
    stratagem_id: stratagemId,
    stratagem_name: strat.name,
    player,
    target_unit_id: targetUnitId,
    cp_cost: cost,
    original_cp_cost: strat.cp_cost,
    swift_ruin_discount: swiftRuin,
    turn: battleRound(state),
  });

  const applied = applyStratagemEffects(ctx, state, stratagemId, targetUnitId, strat, context);
  if (applied.diffs.length > 0) {
    tx.apply('mid_action', applied.diffs);
    diffs.push(...applied.diffs);
  }

  addActiveEffect(state, tx, {
    stratagem_id: stratagemId,
    player,
    target_unit_id: targetUnitId,
    effects: strat.effects,
    expires: expiryFor(strat),
    applied_turn: battleRound(state),
    applied_phase: currentPhase(state),
  });

  tx.emit({ type: 'stratagem_used', player, stratagemId, targetUnitId });

  const result: UseResult = {
    success: true,
    effects: strat.effects,
    diffs,
    message: `Used ${gdStr(strat.name)}`,
    stratagem_name: strat.name,
    cp_cost: cost,
  };
  if (Object.keys(applied.followup).length > 0) result.followup = applied.followup;
  return result;
}

/** The GameEventLog line use_stratagem writes ("Used X (N CP) on Y — variant"); UI only, for tools. */
export function useLogText(ctx: EngineContext, state: State, strat: Dict, cost: number, swiftRuin: boolean, targetName: string, context: Dict): string {
  let msg = `Used ${gdStr(strat.name)} (${cost} CP${swiftRuin ? ' (Swift Ruin: -1 CP)' : ''})`;
  if (targetName !== '') msg += ` on ${targetName}`;
  let note = codexHandles(ctx, state, strat) ? gdStr(ctx.codex.first('variant_label', env(ctx, state), strat, gdStr(get(context, 'variant_id', ''))) ?? '') : '';
  if (note === '') {
    const label = gdStr(get(context, 'variant_label', '')).trim();
    if (label !== '') {
      const clean = label.replace(/^\s*\+\s*\d+\s*CP\s*:\s*/, '').trim();
      note = clean !== '' ? clean : label;
    }
  }
  if (note !== '') msg += ` — ${note}`;
  return msg;
}
