// Charge- and Fight-phase core stratagems: HEROIC INTERVENTION (15.11,
// StratagemManager.gd:4305-4539), COUNTEROFFENSIVE (15.12, :3708-3837),
// CRUSHING IMPACT / 10e TANK SHOCK (:3876-4056), EPIC CHALLENGE (15.03,
// :3613-3651). Eligibility, CP and use-tracking are ported; the moves and
// dice they lead to (HI charge move: 2.7/2.14; tank-shock mortal wounds:
// 2.4) are the phases' or go through ctx.stratagemRules.

import type { Tx } from '../../core/tx.ts';
import type { EngineContext } from '../../engine/context.ts';
import { godotDefect } from '../../engine/defects.ts';
import { addActionToPhaseLog } from '../../core/history.ts';
import { str as gdStr } from '../../compat/format.ts';
import { attachedUnitComponentIds, isAttachedCharacter } from '../../rules/attached.ts';
import { modelDistancePxState } from '../../rules/state-geometry.ts';
import { isAttachedUnitEngaged, stratagemRules, unitsInEngagementRange, unitWithinDistanceOfUnit } from '../deps.ts';
import { addActiveEffect } from '../effects.ts';
import { activePlayer, appendUsageDiffs, battleRound, currentPhase, get, getUnit, gdInt, playerCp, registry, resolveCoreId, unitDisplayName } from '../registry.ts';
import type { Dict, State } from '../registry.ts';
import { canUseStratagem } from '../validate.ts';
import { attachedUnitDisplayName } from './overwatch.ts';
import { cannotBeMoved } from '../../rules/immobile.ts';

const alive = (m: Dict): boolean => !!get(m, 'alive', true);
const placed = (m: Dict): boolean => {
  const p = get<unknown>(m, 'position', null);
  return p !== null && p !== undefined;
};

export interface Availability {
  available: boolean;
  reason: string;
}

// ── HEROIC INTERVENTION ────────────────────────────────────────────────

/**
 * StratagemManager.get_heroic_intervention_eligible_units_11e(player): one
 * row per (Attached) unit that is unengaged, not battle-shocked / embarked,
 * not a VEHICLE unless CHARACTER or WALKER, and has a target for a mode:
 * any enemy within 6" (Into the Fray) or an enemy that charged within 12"
 * (Leap to Defend).
 */
export function heroicInterventionEligibleUnits11e(ctx: EngineContext, state: State, player: number): Dict[] {
  const rules = stratagemRules(ctx);
  // GODOT DEFECT AI2-HI-VEHICLE: the list lets a CHARACTER VEHICLE in (Wazdakka Gutsmek) that ChargePhase's
  // _validate_use_heroic_intervention refuses ("VEHICLE units cannot use Heroic Intervention unless they have the WALKER
  // keyword"), so the AI and the offer pick a unit the USE refuses (cf_g01 desktop seq 665). Fixed: the validator's rule.
  const characterVehicle = godotDefect(ctx, 'AI2-HI-VEHICLE');
  const out: Dict[] = [];
  const units = state.units ?? {};
  const leap = 12.0 * 40.0;
  const fray = 6.0 * 40.0;
  for (const uid of Object.keys(units)) {
    const unit = units[uid] as Dict;
    if (gdInt(get(unit, 'owner', 0)) !== player) continue;
    if (isAttachedCharacter(uid, state)) continue;
    const group = attachedUnitComponentIds(uid, state).map(String);
    let blocked = false;
    for (const gid of group) {
      const m = get<Dict>(units, gid, {});
      if (get(get(m, 'flags', {}), 'battle_shocked', false)) blocked = true;
      else if (get<unknown>(m, 'embarked_in', null) !== null && get<unknown>(m, 'embarked_in', null) !== undefined) blocked = true;
      else {
        const kws = get<unknown[]>(get(m, 'meta', {}), 'keywords', []);
        if (kws.includes('VEHICLE') && !(kws.includes('WALKER') || (characterVehicle && kws.includes('CHARACTER')))) blocked = true;
      }
      if (blocked) break;
    }
    if (blocked || cannotBeMoved(ctx, unit)) continue;
    if (!get<Dict[]>(unit, 'models', []).some((m) => alive(m) && placed(m))) continue;
    if (isAttachedUnitEngaged(rules, uid, state)) continue;
    const models: Dict[] = [];
    for (const gid of group) models.push(...get<Dict[]>(get(units, gid, {}), 'models', []));
    let target = false;
    for (const oid of Object.keys(units)) {
      const other = units[oid] as Dict;
      if (gdInt(get(other, 'owner', 0)) === player) continue;
      const charged = !!get(get(other, 'flags', {}), 'charged_this_turn', false);
      for (const m of models) {
        if (!alive(m) || !placed(m)) continue;
        for (const em of get<Dict[]>(other, 'models', [])) {
          if (!alive(em) || !placed(em)) continue;
          const d = modelDistancePxState(m, em);
          if (d <= fray || (charged && d <= leap)) {
            target = true;
            break;
          }
        }
        if (target) break;
      }
      if (target) break;
    }
    if (target) out.push({ unit_id: uid, unit_name: attachedUnitDisplayName(state, uid) });
  }
  return out;
}

/** StratagemManager.is_heroic_intervention_available(player, unit_id): a short-of-CP player may still afford it on a discounted unit. */
export function isHeroicInterventionAvailable(ctx: EngineContext, state: State, player: number, unitId = ''): Availability {
  const v = canUseStratagem(ctx, state, player, 'heroic_intervention', unitId);
  if (!v.can_use) {
    if (unitId === '' && v.reason.startsWith('Not enough CP')) {
      for (const row of heroicInterventionEligibleUnits11e(ctx, state, player)) {
        if (canUseStratagem(ctx, state, player, 'heroic_intervention', gdStr(get(row, 'unit_id', ''))).can_use) return { available: true, reason: '' };
      }
    }
    return { available: false, reason: v.reason };
  }
  return { available: true, reason: '' };
}

/** StratagemManager.get_heroic_intervention_eligible_units(player, charging_enemy, board) (the per-charge list). */
export function heroicInterventionEligibleUnits(ctx: EngineContext, state: State, player: number, chargingEnemyUnitId: string): Dict[] {
  const out: Dict[] = [];
  if (!canUseStratagem(ctx, state, player, 'heroic_intervention').can_use) return out;
  const units = state.units ?? {};
  const charging = get<Dict>(units, chargingEnemyUnitId, {});
  if (Object.keys(charging).length === 0) return out;
  for (const uid of Object.keys(units)) {
    const unit = units[uid] as Dict;
    if (gdInt(get(unit, 'owner', 0)) !== player) continue;
    if (isAttachedCharacter(uid, state)) continue;
    const group = attachedUnitComponentIds(uid, state).map(String);
    let blocked = false;
    for (const gid of group) {
      const m = get<Dict>(units, gid, {});
      if (get(get(m, 'flags', {}), 'battle_shocked', false)) {
        blocked = true;
        break;
      }
      let vehicle = false;
      let walker = false;
      for (const k of get<unknown[]>(get(m, 'meta', {}), 'keywords', [])) {
        const u = gdStr(k).toUpperCase();
        if (u === 'VEHICLE') vehicle = true;
        if (u === 'WALKER') walker = true;
      }
      if (vehicle && !walker) {
        blocked = true;
        break;
      }
    }
    if (blocked || cannotBeMoved(ctx, unit)) continue;
    if (!get<Dict[]>(unit, 'models', []).some(alive)) continue;
    const owner = gdInt(get(unit, 'owner', 0));
    let engaged = false;
    for (const gid of group) {
      const m = get<Dict>(units, gid, {});
      if (Object.keys(m).length === 0) continue;
      for (const oid of Object.keys(units)) {
        if (gdInt(get(units[oid], 'owner', 0)) === owner) continue;
        if (unitsInEngagementRange(m, units[oid])) {
          engaged = true;
          break;
        }
      }
      if (engaged) break;
    }
    if (engaged) continue;
    let within = false;
    for (const gid of group) {
      const m = get<Dict>(units, gid, {});
      if (Object.keys(m).length === 0) continue;
      if (unitWithinDistanceOfUnit(m, charging, 6.0)) {
        within = true;
        break;
      }
    }
    if (!within) continue;
    out.push({ unit_id: uid, unit_name: attachedUnitDisplayName(state, uid) });
  }
  return out;
}

// ── COUNTEROFFENSIVE ───────────────────────────────────────────────────

/** StratagemManager.is_counter_offensive_available(player). */
export function isCounterOffensiveAvailable(ctx: EngineContext, state: State, player: number): Availability {
  const v = canUseStratagem(ctx, state, player, 'counter_offensive');
  return { available: v.can_use, reason: v.reason };
}

/**
 * StratagemManager.get_counter_offensive_eligible_units(player, units_that_fought, board, fight_eligible_ids):
 * one row per (Attached) unit that has not fought, is not battle-shocked and
 * is eligible to fight (the sequencer's 12.04 list when given, else in
 * engagement range of an enemy).
 */
// GODOT DEFECT Y6-10: no 15.01 filter (StratagemManager.get_counter_offensive_eligible_units, StratagemManager.gd:3718): a unit already
// targeted by a stratagem this phase is offered, and the USE is then refused by can_use_stratagem (:1040-1055).
export function counterOffensiveEligibleUnits(ctx: EngineContext, state: State, player: number, unitsThatFought: unknown[], fightEligibleIds: unknown[] | null = null): Dict[] {
  const out: Dict[] = [];
  if (!canUseStratagem(ctx, state, player, 'counter_offensive').can_use) return out;
  const units = state.units ?? {};
  for (const uid of Object.keys(units)) {
    const unit = units[uid] as Dict;
    if (gdInt(get(unit, 'owner', 0)) !== player) continue;
    if (isAttachedCharacter(uid, state)) continue;
    if (!get<Dict[]>(unit, 'models', []).some(alive)) continue;
    const group = attachedUnitComponentIds(uid, state).map(String);
    if (group.some((g) => unitsThatFought.includes(g))) continue;
    if (group.some((g) => get(get(get(units, g, {}), 'flags', {}), 'battle_shocked', false))) continue;
    // GODOT DEFECT Y6-10 fixed: 15.01 — a unit already targeted by a stratagem this phase is not offered
    if (!godotDefect(ctx, 'Y6-10') && !canUseStratagem(ctx, state, player, 'counter_offensive', uid).can_use) continue; // GODOT DEFECT Y6-10 fixed
    if (fightEligibleIds !== null) {
      if (!group.some((g) => fightEligibleIds.includes(g))) continue;
    } else {
      let engaged = false;
      for (const gid of group) {
        const m = get<Dict>(units, gid, {});
        if (Object.keys(m).length === 0) continue;
        for (const oid of Object.keys(units)) {
          if (gdInt(get(units[oid], 'owner', 0)) === player) continue;
          if (unitsInEngagementRange(m, units[oid])) {
            engaged = true;
            break;
          }
        }
        if (engaged) break;
      }
      if (!engaged) continue;
    }
    out.push({ unit_id: uid, unit_name: attachedUnitDisplayName(state, uid) });
  }
  return out;
}

// ── EPIC CHALLENGE ─────────────────────────────────────────────────────

/** StratagemManager.is_epic_challenge_available(player, unit_id): an Attached unit with a CHARACTER component qualifies (19.03). */
export function isEpicChallengeAvailable(ctx: EngineContext, state: State, player: number, unitId: string): Availability {
  const v = canUseStratagem(ctx, state, player, 'epic_challenge', unitId);
  if (!v.can_use) return { available: false, reason: v.reason };
  const unit = getUnit(state, unitId);
  if (Object.keys(unit).length === 0) return { available: false, reason: 'Unit not found' };
  let character = false;
  for (const cid of attachedUnitComponentIds(unitId, state)) {
    for (const kw of get<unknown[]>(get(getUnit(state, String(cid)), 'meta', {}), 'keywords', [])) {
      if (gdStr(kw).toUpperCase() === 'CHARACTER') {
        character = true;
        break;
      }
    }
    if (character) break;
  }
  if (!character) return { available: false, reason: 'Unit does not have CHARACTER keyword' };
  if (get(get(unit, 'flags', {}), 'battle_shocked', false)) return { available: false, reason: 'Battle-shocked units cannot use Stratagems' };
  return { available: true, reason: '' };
}

// ── TANK SHOCK (retired at 11e: CRUSHING IMPACT) ────────────────────────

/** StratagemManager.is_tank_shock_available(player) ("tank_shock" -> crushing_impact at 11e). */
export function isTankShockAvailable(ctx: EngineContext, state: State, player: number): Availability {
  const v = canUseStratagem(ctx, state, player, 'tank_shock');
  return { available: v.can_use, reason: v.reason };
}

/** StratagemManager.get_tank_shock_eligible_targets(vehicle_unit_id, board): enemy units in engagement range of the vehicle. */
export function tankShockEligibleTargets(state: State, vehicleUnitId: string): Dict[] {
  const out: Dict[] = [];
  const units = state.units ?? {};
  const vehicle = get<Dict>(units, vehicleUnitId, {});
  if (Object.keys(vehicle).length === 0) return out;
  const owner = gdInt(get(vehicle, 'owner', 0));
  for (const uid of Object.keys(units)) {
    const u = units[uid] as Dict;
    if (gdInt(get(u, 'owner', 0)) === owner) continue;
    const aliveCount = get<Dict[]>(u, 'models', []).filter(alive).length;
    if (aliveCount === 0) continue;
    if (unitsInEngagementRange(vehicle, u)) out.push({ unit_id: uid, unit_name: unitDisplayName(u, uid), model_count: aliveCount });
  }
  return out;
}

/**
 * StratagemManager.execute_tank_shock(player, vehicle, target): validate
 * ("tank_shock" -> crushing_impact), pay the 10e entry's cp_cost, record the
 * use under "tank_shock", log, then roll min(T, 6) D6 (5+ = 1 MW) and apply
 * the mortal wounds (2.4, through ctx.stratagemRules).
 * GODOT DEFECT (copied, D-STRAT-2): validation is the 11e CRUSHING IMPACT but the use
 * is recorded under the retired id "tank_shock" with the 10e cost, so the
 * 15.01 once-per-phase check never sees it (see .llm/godot-defects-copied.md).
 * Fixed profile: recorded under "crushing_impact", paid with that entry's cost.
 */
export function executeTankShock(ctx: EngineContext, state: State, tx: Tx, player: number, vehicleUnitId: string, targetUnitId: string): Dict {
  const v = canUseStratagem(ctx, state, player, 'tank_shock', vehicleUnitId);
  if (!v.can_use) return { success: false, error: v.reason, diffs: [], dice_rolls: [], mortal_wounds: 0, casualties: 0, toughness: 0, dice_count: 0 };
  const reg = registry(ctx, state).stratagems;
  const strat = reg.tank_shock as Dict;
  // GODOT DEFECT D-STRAT-2: Godot validates CRUSHING IMPACT (15.06; "tank_shock" -> crushing_impact) but records the use
  // under the retired 10e id "tank_shock" with that entry's cost, so the 15.01 once-per-phase check on crushing_impact
  // never sees it. A game that plays it fixed records the use under the resolved id and pays the entry it validated
  // (the "tank_shock" log / effect ids stay, as D-STRAT-4's grenade).
  const fixed = !godotDefect(ctx, 'D-STRAT-2');
  const resolved = fixed ? resolveCoreId(ctx, state, 'tank_shock') : 'tank_shock';
  const paid = fixed ? ((reg[resolved] as Dict | undefined) ?? strat) : strat;
  const vehicle = getUnit(state, vehicleUnitId);
  const toughness = gdInt(get(get(get(vehicle, 'meta', {}), 'stats', {}), 'toughness', 4));
  const diceCount = Math.min(toughness, 6);
  const diffs: Dict[] = [{ op: 'set', path: `players.${player}.cp`, value: playerCp(state, player) - gdInt(paid.cp_cost) }];
  tx.apply('mid_action', appendUsageDiffs(state, player, { stratagem_id: resolved, player, target_unit_id: vehicleUnitId, turn: battleRound(state), phase: currentPhase(state), active_player: activePlayer(state) }));
  tx.apply('mid_action', diffs as never);
  addActionToPhaseLog(state, tx, { type: 'STRATAGEM_USED', stratagem_id: 'tank_shock', stratagem_name: strat.name, player, target_unit_id: vehicleUnitId, enemy_target_unit_id: targetUnitId, cp_cost: paid.cp_cost, turn: battleRound(state) });
  const rules = stratagemRules(ctx);
  const rng = rules.make_rng();
  const rolls = rng.roll_d6(diceCount);
  const mw = rolls.filter((r) => r >= 5).length;
  let casualties = 0;
  if (mw > 0) {
    const r = rules.apply_mortal_wounds(targetUnitId, mw, state, rng);
    casualties = gdInt(get(r, 'casualties', 0));
    if (r.diffs.length > 0) {
      tx.apply('mid_action', r.diffs as never);
      diffs.push(...r.diffs);
    }
  }
  addActiveEffect(state, tx, { stratagem_id: 'tank_shock', player, target_unit_id: vehicleUnitId, effects: strat.effects, expires: 'end_of_phase', applied_turn: battleRound(state), applied_phase: currentPhase(state) });
  tx.emit({ type: 'stratagem_used', player, stratagemId: 'tank_shock', targetUnitId: vehicleUnitId });
  const target = getUnit(state, targetUnitId);
  addActionToPhaseLog(state, tx, { type: 'TANK_SHOCK_RESULT', player, vehicle_unit_id: vehicleUnitId, vehicle_unit_name: unitDisplayName(vehicle, vehicleUnitId), target_unit_id: targetUnitId, target_unit_name: unitDisplayName(target, targetUnitId), toughness, dice_count: diceCount, rolls, mortal_wounds: mw, casualties });
  return { success: true, diffs, dice_rolls: rolls, mortal_wounds: mw, casualties, toughness, dice_count: diceCount };
}
