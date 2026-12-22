// FIRE OVERWATCH (15.08/15.09): StratagemManager.get_fire_overwatch_offer_targets_11e
// (:4277), is_fire_overwatch_available (:4058), the 10e-era per-move list
// get_fire_overwatch_eligible_units (:4068) and execute_fire_overwatch (:4825).
// The TARGET check (fire_overwatch_shooter_reason_11e) is in ../validate.ts.
// The snap shots themselves are the window follow-up `snap_shooting`, rolled
// by the phase (2.6 attack pipeline).

import type { Tx } from '../../core/tx.ts';
import type { EngineContext } from '../../engine/context.ts';
import { str as gdStr, gdFormat as format } from '../../compat/format.ts';
import { attachedUnitComponentIds } from '../../rules/attached.ts';
import { stratagemRules, unitsInEngagementRange, unitWithinDistanceOfUnit } from '../deps.ts';
import { env, get, gdInt, isDict, unitDisplayName } from '../registry.ts';
import type { Dict, State } from '../registry.ts';
import { canUseStratagem, fireOverwatchShooterReason11e } from '../validate.ts';
import { createTargetingMemo } from '../../rules/visibility.ts';
import { useStratagem } from '../use.ts';
import { stampSafeView } from '../../data/loadout/view.ts';
import type { UseResult } from '../use.ts';

/** StratagemManager._attached_unit_display_name: "Bodyguard + Leader, Leader2" (19.01). */
export function attachedUnitDisplayName(state: State, unitId: string): string {
  const units = state.units ?? {};
  const name = unitDisplayName(get<Dict>(units, unitId, {}), unitId);
  const chars: string[] = [];
  for (const gid of attachedUnitComponentIds(unitId, state)) {
    if (gid === unitId) continue;
    chars.push(unitDisplayName(get<Dict>(units, String(gid), {}), String(gid)));
  }
  return chars.length === 0 ? name : `${name} + ${chars.join(', ')}`;
}

export const FIRE_OVERWATCH_PROMPT = 'FIRE OVERWATCH: select one visible enemy unit within 24" for snap shooting (only unmodified 6s hit)';

/**
 * StratagemManager.get_fire_overwatch_offer_targets_11e(player): one row per
 * unit that may be targeted and has at least one legal snap target (nearest
 * first), with the target pick as its secondary.
 */
export function fireOverwatchOfferTargets11e(ctx: EngineContext, live: State, player: number): Dict[] {
  // StratagemManager.get_fire_overwatch_offer_targets_11e: `board = GameState.create_snapshot()` (a deep
  // copy): the queries' lazy loadout stamping (RulesEngine._ensure_loadout_resolved) stays off the live state.
  // A stamp-safe view (unstamped units copied, the rest shared) gives the same result.
  const state = stampSafeView(live);
  const rules = stratagemRules(ctx);
  const rows: Dict[] = [];
  const units = state.units ?? {};
  // pts_cache: the enemy units' snap model points, shared by every shooter of this call (StratagemManager.gd:4280).
  const ptsCache = new Map<string, unknown>();
  // One targeting memo for every shooter: the state does not change while the list is built.
  const memo = createTargetingMemo();
  for (const unitId of Object.keys(units)) {
    if (gdInt(get(units[unitId], 'owner', 0)) !== player) continue;
    const quickReason = fireOverwatchShooterReason11e(ctx, state, rules, player, unitId, true);
    if (quickReason !== '') {
      ctx.logger.info(`StratagemManager: FIRE OVERWATCH — ${unitId} cannot be targeted: ${quickReason}`);
      continue;
    }
    const options: Dict[] = [];
    for (const t of rules.snap_shooting_targets_11e(unitId, state, memo, ptsCache)) {
      options.push({ id: gdStr(t.unit_id), label: format('%s (%.1f")', [gdStr(t.label), Number(t.distance_inches)]) });
    }
    if (options.length === 0) {
      ctx.logger.info(`StratagemManager: FIRE OVERWATCH — ${unitId} has no visible eligible enemy unit within 24"`);
      continue;
    }
    const reason = fireOverwatchShooterReason11e(ctx, state, rules, player, unitId);
    if (reason !== '') {
      ctx.logger.info(`StratagemManager: FIRE OVERWATCH — ${unitId} cannot be targeted: ${reason}`);
      continue;
    }
    rows.push({ unit_id: unitId, label: attachedUnitDisplayName(state, unitId), secondary: { kind: 'unit', prompt: FIRE_OVERWATCH_PROMPT, options } });
  }
  ctx.logger.info(`StratagemManager: FIRE OVERWATCH offer rows for P${player}: [${rows.map((r) => `${gdStr(r.unit_id)}->[${(r.secondary.options as Dict[]).map((o) => gdStr(o.id)).join(', ')}]`).join(', ')}]`);
  return rows;
}

/** StratagemManager.is_fire_overwatch_available(player): can_use "fire_overwatch" (-> fire_overwatch_11e; outside its window: no). */
export function isFireOverwatchAvailable(ctx: EngineContext, state: State, player: number): { available: boolean; reason: string } {
  const v = canUseStratagem(ctx, state, player, 'fire_overwatch');
  return { available: v.can_use, reason: v.reason };
}

/** StratagemManager._unit_has_ranged_weapons: any meta.weapons entry not typed "melee" (or with a range). */
export function unitHasRangedWeaponsMeta(unit: Dict): boolean {
  for (const w of get<Dict[]>(get(unit, 'meta', {}), 'weapons', [])) {
    if (gdStr(get(w, 'type', '')).toLowerCase() !== 'melee') return true;
    const r = get<unknown>(w, 'range', '');
    if (typeof r === 'string' && r !== '' && r !== 'Melee') return true;
    if (typeof r === 'number' && r > 0) return true;
  }
  return false;
}

/**
 * StratagemManager.get_fire_overwatch_eligible_units(player, enemy_unit_id, board)
 * (10e per-move list). At 11e its can_use gate ("fire_overwatch" outside the
 * movement_phase_end window) always refuses, so it returns [].
 */
export function getFireOverwatchEligibleUnits(ctx: EngineContext, state: State, player: number, enemyUnitId: string): Dict[] {
  const out: Dict[] = [];
  if (!canUseStratagem(ctx, state, player, 'fire_overwatch').can_use) return out;
  const units = state.units ?? {};
  const enemy = get<Dict>(units, enemyUnitId, {});
  if (Object.keys(enemy).length === 0) return out;
  const e = env(ctx, state);
  if (ctx.codex.first('enh', e) !== null && ctx.codex.any('blocks_snap_shooting', e, enemy)) return out;
  if (ctx.codex.any('blocks_snap_shooting_at', e, enemy)) return out;
  for (const uid of Object.keys(units)) {
    const u = units[uid] as Dict;
    if (gdInt(get(u, 'owner', 0)) !== player) continue;
    if (get<unknown[]>(get(u, 'meta', {}), 'keywords', []).some((k) => gdStr(k).toUpperCase() === 'TITANIC')) continue;
    if (get<unknown[]>(get(u, 'meta', {}), 'abilities', []).some((a) => (typeof a === 'string' ? a : isDict(a) ? get(a, 'name', '') : '') === 'Sneaky Gitz')) continue;
    if (ctx.codex.any('blocks_fire_overwatch', e, uid)) continue;
    if (get(get(u, 'flags', {}), 'battle_shocked', false)) continue;
    if (!get<Dict[]>(u, 'models', []).some((m) => get(m, 'alive', true))) continue;
    const owner = gdInt(get(u, 'owner', 0));
    let engaged = false;
    for (const oid of Object.keys(units)) {
      if (gdInt(get(units[oid], 'owner', 0)) === owner) continue;
      if (unitsInEngagementRange(u, units[oid])) {
        engaged = true;
        break;
      }
    }
    if (engaged) continue;
    if (!unitHasRangedWeaponsMeta(u)) continue;
    if (!unitWithinDistanceOfUnit(u, enemy, 24.0)) continue;
    out.push({ unit_id: uid, unit_name: unitDisplayName(u, uid) });
  }
  return out;
}

/**
 * StratagemManager.execute_fire_overwatch (10e path): validate + use_stratagem,
 * then RulesEngine.resolve_overwatch_shooting (2.6: throws UnportedRuleError
 * through ctx.stratagemRules until the attack pipeline is ported).
 */
export function executeFireOverwatch(ctx: EngineContext, state: State, tx: Tx, player: number, shooterUnitId: string, targetUnitId: string): UseResult {
  const v = canUseStratagem(ctx, state, player, 'fire_overwatch', shooterUnitId);
  if (!v.can_use) return { success: false, error: v.reason, diffs: [], shooting_result: {} };
  const r = useStratagem(ctx, state, tx, player, 'fire_overwatch', shooterUnitId);
  if (!r.success) return { success: false, error: r.error ?? 'Failed', diffs: [], shooting_result: {} };
  const rules = stratagemRules(ctx);
  const shooting = rules.resolve_overwatch_shooting(shooterUnitId, targetUnitId, state, rules.make_rng());
  tx.apply('mid_action', shooting.diffs as never);
  return { success: true, diffs: shooting.diffs as never, shooting_result: shooting };
}
