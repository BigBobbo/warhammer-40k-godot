// Shooting- and Command-phase core stratagems: EXPLOSIVES / 10e GRENADE
// (15.05, StratagemManager.gd:3200-3339, 3472-3611), COMMAND RE-ROLL (15.02,
// :3653-3706). INSANE BRAVERY (15.04), RAPID INGRESS (15.07) and SMOKESCREEN
// (15.10) have no helpers of their own: the phases call can_use / use
// (../validate.ts, ../use.ts) with their ids. Dice and mortal wounds go
// through ctx.stratagemRules (make_rng: the shared test-seed counter;
// apply_mortal_wounds: 2.4).

import { godotDefect } from '../../engine/defects.ts';
import type { Tx } from '../../core/tx.ts';
import type { EngineContext } from '../../engine/context.ts';
import { addActionToPhaseLog } from '../../core/history.ts';
import { str as gdStr } from '../../compat/format.ts';
import { modelDistancePxState } from '../../rules/state-geometry.ts';
import { stratagemRules } from '../deps.ts';
import { addActiveEffect } from '../effects.ts';
import { activePlayer, appendUsageDiffs, battleRound, currentPhase, get, getUnit, gdInt, playerCp, registry, resolveCoreId, unitDisplayName } from '../registry.ts';
import type { Dict, State } from '../registry.ts';
import { canUseStratagem } from '../validate.ts';
import { useStratagem } from '../use.ts';
import { UnitStatus } from '../../state/schema.ts';

const alive = (m: Dict): boolean => !!get(m, 'alive', true);
const placed = (m: Dict): boolean => {
  const p = get<unknown>(m, 'position', null);
  return p !== null && p !== undefined;
};

/**
 * StratagemManager.get_stratagem_enemy_targets(stratagem_id, friendly_unit_id):
 * the enemy units a stratagem's second pick may name — engaged with the
 * friendly unit (CRUSHING IMPACT and the names sharing its rule), any enemy
 * (CALL DAT DAKKA?), within 9" (SQUIG FLINGIN'), or unengaged / within 8" /
 * visible (EXPLOSIVES). Embarked units and units with no placed alive model
 * are skipped.
 */
export function stratagemEnemyTargets(ctx: EngineContext, state: State, stratagemIdIn: string, friendlyUnitId: string): string[] {
  const out: string[] = [];
  let sid = stratagemIdIn;
  const name = gdStr(get(registry(ctx, state).stratagems[stratagemIdIn] ?? {}, 'name', '')).replaceAll('\u2019', "'").toUpperCase();
  if (["KRUNCHIN' DESCENT", 'CRUSHING IMPACT', "CUT' EM DOWN", 'UNSTOPPABLE MOMENTUM'].includes(name)) sid = 'krunchin_descent';
  else if (name === 'CALL DAT DAKKA?') sid = 'any_enemy';
  else if (name === "SQUIG FLINGIN'") sid = 'within_9_enemy';
  const units = state.units ?? {};
  const friendly = get<Dict>(units, friendlyUnitId, {});
  if (Object.keys(friendly).length === 0) return out;
  const enemyPlayer = 3 - gdInt(get(friendly, 'owner', 0));
  const rules = stratagemRules(ctx);
  for (const uid of Object.keys(units)) {
    const enemy = units[uid] as Dict;
    if (gdInt(get(enemy, 'owner', 0)) !== enemyPlayer) continue;
    const emb = get<unknown>(enemy, 'embarked_in', null);
    if (emb !== null && emb !== undefined) continue;
    if (!get<Dict[]>(enemy, 'models', []).some((m) => alive(m) && placed(m))) continue;
    switch (sid) {
      case 'crushing_impact':
      case 'krunchin_descent':
        if (rules.check_units_in_engagement_range(friendly, enemy, state)) out.push(uid);
        break;
      case 'any_enemy':
        out.push(uid);
        break;
      case 'within_9_enemy':
        if (rules.is_target_within_range_inches(friendly, enemy, 9.0)) out.push(uid);
        break;
      case 'explosives': {
        if (rules.is_unit_engaged(uid, state)) continue;
        let ok = false;
        for (const fm of get<Dict[]>(friendly, 'models', [])) {
          if (!alive(fm) || !placed(fm)) continue;
          for (const em of get<Dict[]>(enemy, 'models', [])) {
            if (!alive(em) || !placed(em)) continue;
            if (modelDistancePxState(fm, em) > 8.0 * 40.0) continue;
            if (!rules.model_visible_11e(fm, em, state)) continue;
            ok = true;
            break;
          }
          if (ok) break;
        }
        if (ok) out.push(uid);
        break;
      }
    }
  }
  return out;
}

/**
 * StratagemManager.get_grenade_eligible_units(player): GRENADES units that did
 * not advance / fall back / shoot, are not in engagement / battle-shocked,
 * are DEPLOYED or MOVED, with an alive model. At 11e "grenade" resolves to
 * EXPLOSIVES (shooting phase, your turn).
 */
export function grenadeEligibleUnits(ctx: EngineContext, state: State, player: number): Dict[] {
  const out: Dict[] = [];
  if (!canUseStratagem(ctx, state, player, 'grenade').can_use) return out;
  const units = state.units ?? {};
  for (const uid of Object.keys(units)) {
    const u = units[uid] as Dict;
    if (get(u, 'owner', 0) != player) continue;
    const flags = get<Dict>(u, 'flags', {});
    if (!get<unknown[]>(get(u, 'meta', {}), 'keywords', []).some((k) => gdStr(k).toUpperCase() === 'GRENADES')) continue;
    if (get(flags, 'advanced', false) || get(flags, 'fell_back', false) || get(flags, 'has_shot', false) || get(flags, 'in_engagement', false) || get(flags, 'battle_shocked', false)) continue;
    const status = get<number>(u, 'status', 0);
    if (status != UnitStatus.DEPLOYED && status != UnitStatus.MOVED) continue;
    if (!get<Dict[]>(u, 'models', []).some(alive)) continue;
    out.push({ unit_id: uid, unit_name: unitDisplayName(u, uid) });
  }
  return out;
}

/**
 * StratagemManager.execute_grenade(player, grenade_unit, target): validate
 * ("grenade" -> explosives), pay the 10e GRENADE entry's cp_cost, record the
 * use under the RESOLVED id (explosives), roll 6D6 (4+ = 1 MW), apply the
 * mortal wounds (2.4), mark has_shot.
 * GODOT DEFECT (copied, D-STRAT-4): validated as EXPLOSIVES (and recorded under
 * "explosives"), but paid with the retired 10e GRENADE entry's cp_cost and
 * logged / tracked as "grenade" (same cost today).
 */
export function executeGrenade(ctx: EngineContext, state: State, tx: Tx, player: number, grenadeUnitId: string, targetUnitId: string): Dict {
  const v = canUseStratagem(ctx, state, player, 'grenade', grenadeUnitId);
  if (!v.can_use) return { success: false, error: v.reason, diffs: [], dice_rolls: [], mortal_wounds: 0, casualties: 0 };
  const reg = registry(ctx, state).stratagems;
  const strat = reg.grenade as Dict;
  const resolved = resolveCoreId(ctx, state, 'grenade');
  // GODOT DEFECT D-STRAT-4: Godot pays the retired 10e GRENADE entry's cp_cost; a game that plays it fixed pays
  // the EXPLOSIVES (15.05) entry it validated and records the use under (the "grenade" log / effect id stays).
  const paid = godotDefect(ctx, 'D-STRAT-4') ? strat : ((reg[resolved] as Dict | undefined) ?? strat);
  const diffs: Dict[] = [{ op: 'set', path: `players.${player}.cp`, value: playerCp(state, player) - gdInt(paid.cp_cost) }];
  tx.apply('mid_action', appendUsageDiffs(state, player, { stratagem_id: resolved, player, target_unit_id: grenadeUnitId, turn: battleRound(state), phase: currentPhase(state), active_player: activePlayer(state) }));
  tx.apply('mid_action', diffs as never);
  addActionToPhaseLog(state, tx, { type: 'STRATAGEM_USED', stratagem_id: 'grenade', stratagem_name: strat.name, player, target_unit_id: grenadeUnitId, enemy_target_unit_id: targetUnitId, cp_cost: paid.cp_cost, turn: battleRound(state) });
  const rules = stratagemRules(ctx);
  const rng = rules.make_rng();
  const rolls = rng.roll_d6(6);
  const mw = rolls.filter((r) => r >= 4).length;
  let casualties = 0;
  if (mw > 0) {
    const r = rules.apply_mortal_wounds(targetUnitId, mw, state, rng);
    casualties = gdInt(get(r, 'casualties', 0));
    if (r.diffs.length > 0) {
      tx.apply('mid_action', r.diffs as never);
      diffs.push(...r.diffs);
    }
  }
  const shot = { op: 'set', path: `units.${grenadeUnitId}.flags.has_shot`, value: true };
  tx.apply('mid_action', [shot]);
  diffs.push(shot);
  addActiveEffect(state, tx, { stratagem_id: 'grenade', player, target_unit_id: grenadeUnitId, effects: strat.effects, expires: 'end_of_phase', applied_turn: battleRound(state), applied_phase: currentPhase(state) });
  tx.emit({ type: 'stratagem_used', player, stratagemId: 'grenade', targetUnitId: grenadeUnitId });
  addActionToPhaseLog(state, tx, {
    type: 'GRENADE_RESULT',
    player,
    grenade_unit_id: grenadeUnitId,
    grenade_unit_name: unitDisplayName(getUnit(state, grenadeUnitId), grenadeUnitId),
    target_unit_id: targetUnitId,
    target_unit_name: unitDisplayName(getUnit(state, targetUnitId), targetUnitId),
    rolls,
    mortal_wounds: mw,
    casualties,
  });
  return { success: true, diffs, dice_rolls: rolls, mortal_wounds: mw, casualties };
}

/** StratagemManager.is_command_reroll_available(player, unit_id). */
export function isCommandRerollAvailable(ctx: EngineContext, state: State, player: number, unitId = ''): { available: boolean; reason: string } {
  const v = canUseStratagem(ctx, state, player, 'command_re_roll', unitId);
  return { available: v.can_use, reason: v.reason };
}

/**
 * StratagemManager.execute_command_reroll(player, unit_id, roll_context):
 * use_stratagem("command_re_roll") + a COMMAND_REROLL phase-log entry. The
 * re-roll itself is the calling phase's.
 */
export function executeCommandReroll(ctx: EngineContext, state: State, tx: Tx, player: number, unitId: string, rollContext: Dict): Dict {
  const v = canUseStratagem(ctx, state, player, 'command_re_roll', unitId);
  if (!v.can_use) return { success: false, error: v.reason, diffs: [] };
  const r = useStratagem(ctx, state, tx, player, 'command_re_roll', unitId);
  if (!r.success) return r;
  const rollType = get(rollContext, 'roll_type', 'unknown');
  const unitName = get(rollContext, 'unit_name', unitId);
  addActionToPhaseLog(state, tx, { type: 'COMMAND_REROLL', player, unit_id: unitId, unit_name: unitName, roll_type: rollType, original_rolls: get(rollContext, 'original_rolls', []), turn: battleRound(state) });
  return { success: true, diffs: r.diffs, message: `COMMAND RE-ROLL used on ${gdStr(unitName)} (${gdStr(rollType)})` };
}
