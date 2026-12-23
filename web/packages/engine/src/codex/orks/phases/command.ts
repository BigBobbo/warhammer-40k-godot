// The Ork code inside CommandPhase.gd (checklist 3.2 "Ork code in phases":
// Command), for the Command phase port (2.11) to call:
//   get_available_actions' Waaagh! entries          CommandPhase.gd:549-577
//   CALL_WAAAGH validate / handle                    :1483-1531
//   PLANT_WAAAGH_BANNER validate / handle            :1533-1575, FactionAbilityManager.gd:575-640
// The other Ork Command-phase writes are codex hooks the Command port calls
// at its Godot sites: on_battle_round_start (Da Boss, :104), war_cry_window_entries
// (:258), FactionAbilityManager.on_command_phase_start (src/abilities/faction.ts:
// expire_war_cry_if_due + apply_keyword_grants).
//
// Godot's handlers write FactionAbilityManager / unit flags in place and
// return {success, message} with no `changes`; here `changes` carries those
// writes, to be applied as Godot's in-place writes ('mid_action'), followed by
// the phase-log entry GameState.add_action_to_phase_log writes (left to the
// Command port: `phase_log_entry`).

import { gameLog } from '../../../core/game-log.ts';
import type { Change } from '../../../core/diff.ts';
import type { HookEnv } from '../../hooks.ts';
import { activateBossWatchinWaaagh, activateWaaagh, famUnitHasAbility, isBossWatchinWaaaghAvailable, isWaaaghAvailable, waaaghEffectsSummary } from '../army-rules.ts';
import { gbool, gint, gstr, units } from '../../common.ts';
import type { Dict } from '../../common.ts';
import { UnitStatus } from '../../../state/schema.ts';

const FAM = 'faction_ability_manager';
const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

/** CommandPhase.get_available_actions: the CALL_WAAAGH / PLANT_WAAAGH_BANNER entries (in Godot's order). */
export function waaaghCommandActions(env: HookEnv, player: number): Dict[] {
  const out: Dict[] = [];
  if (isWaaaghAvailable(env.state, player)) {
    out.push({ type: 'CALL_WAAAGH', description: `WAAAGH! — ${waaaghEffectsSummary()} (once per battle)`, player });
  } else if (isBossWatchinWaaaghAvailable(env.state, player)) {
    out.push({ type: 'CALL_WAAAGH', description: "DA BOSS IS WATCHIN' — second WAAAGH! for Warboss/Nobz/Meganobz units (once per battle)", player });
  }
  for (const t of plantWaaaghBannerEligibleUnits(env, player)) {
    out.push({
      type: 'PLANT_WAAAGH_BANNER',
      unit_id: t.unit_id,
      description: `Plant the Waaagh! Banner: ${t.unit_name} — Waaagh! effects, 4+ invuln, OC 5 (once per battle)`,
      player,
    });
  }
  return out;
}

/** CommandPhase._validate_call_waaagh: error strings. */
export function validateCallWaaagh(env: HookEnv, player: number): string[] {
  if (!isWaaaghAvailable(env.state, player) && !isBossWatchinWaaaghAvailable(env.state, player)) {
    return ['Waaagh! is not available (already used or not an Ork player)'];
  }
  return [];
}

/**
 * CommandPhase._handle_call_waaagh: {success, message?, error?, changes,
 * log_message?, phase_log_entry?}. `changes` = FactionAbilityManager's
 * in-place writes; `phase_log_entry` is what Godot then passes to
 * GameState.add_action_to_phase_log.
 */
export function handleCallWaaagh(env: HookEnv, player: number): Dict {
  let res: Dict;
  let msg = '';
  if (isWaaaghAvailable(env.state, player)) {
    res = activateWaaagh(env, player);
    if (res.success) msg = `WAAAGH! Player ${player} calls a Waaagh! — all Ork units gain advance+charge, +1 S/A melee, 5+ invuln!`;
  } else {
    res = { ...activateBossWatchinWaaagh(env.state, player), diffs: [] };
  }
  const out: Dict = { success: res.success, changes: (res.diffs ?? []) as Change[] };
  if (res.message !== undefined) out.message = res.message;
  if (res.error !== undefined) out.error = res.error;
  if (res.success) {
    out.log_message = msg;
    out.phase_log_entry = { type: 'CALL_WAAAGH', player, turn: gint(dictOr(env.state.meta).battle_round, 1) };
  }
  return out;
}

// --- Plant the Waaagh! Banner (OA-46; FactionAbilityManager.gd:575-640) ------

/** FactionAbilityManager.can_plant_waaagh_banner. */
export function canPlantWaaaghBanner(state: Dict, unitId: string): boolean {
  if (gbool(dictOr(dictOr(state[FAM]).plant_waaagh_banner_used)[unitId] ?? false)) return false;
  const u = dictOr(units(state)[unitId]);
  if (Object.keys(u).length === 0) return false;
  if ((u.status ?? 0) != UnitStatus.DEPLOYED) return false;
  if (!(u.models ?? []).some((m: Dict) => gbool(dictOr(m).alive ?? true))) return false;
  return famUnitHasAbility(u, 'Plant the Waaagh! Banner');
}

/** FactionAbilityManager.get_plant_waaagh_banner_eligible_units. */
export function plantWaaaghBannerEligibleUnits(env: HookEnv, player: number): Array<{ unit_id: string; unit_name: string }> {
  const out: Array<{ unit_id: string; unit_name: string }> = [];
  const all = units(env.state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (u.owner != player) continue;
    if (canPlantWaaaghBanner(env.state, uid)) out.push({ unit_id: uid, unit_name: gstr(dictOr(u.meta).name ?? uid) });
  }
  env.ctx.logger.info(`FactionAbilityManager: Plant the Waaagh! Banner — ${out.length} eligible units for player ${player}`);
  return out;
}

/** CommandPhase._validate_plant_waaagh_banner. */
export function validatePlantWaaaghBanner(state: Dict, action: Dict): string[] {
  const unitId = gstr(action.unit_id ?? '');
  if (unitId === '') return ['Missing unit_id for Plant the Waaagh! Banner'];
  if (!canPlantWaaaghBanner(state, unitId)) return ['Plant the Waaagh! Banner cannot be used: already used this battle or unit not eligible'];
  return [];
}

/**
 * FactionAbilityManager.activate_plant_waaagh_banner(unit_id) (the 10e Nob
 * with Waaagh! Banner; no 11e datasheet carries the ability): {success,
 * message?, error?, changes}.
 */
export function activatePlantWaaaghBanner(env: HookEnv, unitId: string): Dict {
  const state = env.state;
  if (gbool(dictOr(dictOr(state[FAM]).plant_waaagh_banner_used)[unitId] ?? false)) {
    return { success: false, error: `Plant the Waaagh! Banner already used this battle for unit ${unitId}`, changes: [] };
  }
  const u = dictOr(units(state)[unitId]);
  if (Object.keys(u).length === 0) return { success: false, error: `Unit not found: ${unitId}`, changes: [] };
  if (!famUnitHasAbility(u, 'Plant the Waaagh! Banner')) return { success: false, error: `Unit ${unitId} does not have Plant the Waaagh! Banner ability`, changes: [] };
  const f = (k: string, v: unknown): Change => ({ op: 'set', path: `units.${unitId}.flags.${k}`, value: v }) as Change;
  const changes: Change[] = [{ op: 'set', path: `${FAM}.plant_waaagh_banner_used.${unitId}`, value: true } as Change];
  if (!isDict(u.flags)) changes.push({ op: 'set', path: `units.${unitId}.flags`, value: {} } as Change);
  changes.push(
    f('waaagh_active', true),
    f('plant_waaagh_banner_active', true),
    f('effect_advance_and_charge', true),
    f('effect_invuln', 4),
    f('effect_invuln_source', "Da Boss Iz Watchin'"),
    f('effect_oc_override', 5),
    f('effect_oc_source', "Da Boss Iz Watchin'"),
  );
  const name = gstr(dictOr(u.meta).name ?? unitId);
  env.ctx.logger.info(`FactionAbilityManager: Plant the Waaagh! Banner — ${name} gains Waaagh! effects (4+ invuln, OC 5, advance+charge)`);
  gameLog(env.ctx, gint(u.owner ?? 1, 1), `Plant the Waaagh! Banner: ${name} — Waaagh! active (4+ invuln, OC 5, advance+charge)!`);
  return {
    success: true,
    unit_name: name,
    message: `Plant the Waaagh! Banner: ${name} gains Waaagh! effects (4+ invuln, OC 5, advance+charge)!`,
    changes,
    log_message: `Plant the Waaagh! Banner: ${name} gains Waaagh! effects (4+ invuln, OC 5, advance+charge)!`,
    phase_log_entry: { type: 'PLANT_WAAAGH_BANNER', player: gint(u.owner, 0), unit_id: unitId, unit_name: name, turn: gint(dictOr(state.meta).battle_round, 1) },
  };
}
