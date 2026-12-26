// The faction-rule helpers the attack paths call (RulesEngine.gd:9987-10975,
// 6314-6440 and the FactionAbilityManager static queries they reach). Two kinds:
//
//  * army-rule reads that live in RulesEngine itself (datasheet ability names,
//    unit flags written by stratagems: Tank Hunters, Dat's Our Loot!, Wall of
//    Dakka, Bigger Shells, Grot Shields, ...): ported statement for statement;
//  * thin wrappers around codex scripts (ork11e_det(), cus11e_det(),
//    _cus11e_codex(), _sm11e_codex(), SMAbilities*, OrkAbilities11e, ...): each
//    calls the codex hook of the same Godot name (src/codex/hooks.ts), neutral
//    when nothing is registered (Phase 3 registers the bodies).
//
// FactionAbilityManager queries that need manager state (detachments, the
// loot objective) are answered where the codex-free answer is certain and
// throw UnportedRuleError past that point.

import type { HookEnv } from '../codex/hooks.ts';
import { get, gdIntOf, isDict, truthy } from '../missions/util.ts';
import type { Dict } from '../missions/util.ts';
import { str, gdFormat } from '../compat/format.ts';
import { unitHasKeyword, isTorrentWeapon } from '../weapons/keywords.ts';
import type { WeaponTables } from '../weapons/catalog.ts';
import { isTargetWithinRangeInches } from '../rules/engagement.ts';
import { attachedUnitModels } from '../rules/attached.ts';
import { unitHas } from '../rules/unit-abilities.ts';
import { modelDistanceInches } from '../rules/transports.ts';
import { modelInObjectiveRange } from '../missions/objectiveRange.ts';
import { stateTerrainPieces } from '../missions/util.ts';
import { HitModifier, WoundModifier } from '../rules/modifiers.ts';
import * as ML from '../rules/modifier-ledger.ts';
import { evaluateHitRoll, evaluateWoundRoll } from './sequence.ts';
import type { DiceRng } from '../rules/dice.ts';
import { applyMortalWounds } from '../damage/mortal-wounds.ts';
import { unported } from '../phases/unported.ts';
import { playerHasDetachment } from '../abilities/faction.ts';
import { log, applyDiffToBoard } from './env.ts';
import { cloneValue } from '../core/diff.ts';
import { applyChanges, applyStateChanges } from '../core/index.ts';
import type { Change } from '../core/index.ts';
import { godotDefect } from '../engine/defects.ts';
import type { AttackEnv } from './env.ts';


const flagsOf = (u: Dict): Dict => (isDict(get(u, 'flags', {})) ? get(u, 'flags', {}) : {});
const metaOf = (u: Dict): Dict => (isDict(get(u, 'meta', {})) ? get(u, 'meta', {}) : {});
const isEmpty = (d: unknown): boolean => !isDict(d) || Object.keys(d).length === 0;

/** A meta.abilities entry's name (String or {name}). */
function abilityName(a: unknown): string {
  if (typeof a === 'string') return a;
  if (isDict(a)) return str(get(a, 'name', ''));
  return '';
}

function hasAbilityNamed(unit: Dict, name: string): boolean {
  for (const a of (get(metaOf(unit), 'abilities', []) ?? []) as unknown[]) if (abilityName(a) === name) return true;
  return false;
}

function isMonsterOrVehicleKw(unit: Dict): boolean {
  return unitHasKeyword(unit, 'MONSTER') || unitHasKeyword(unit, 'VEHICLE');
}

// ── 10e army rules read from datasheet ability names (RulesEngine.gd:9987-10180) ──

/** has_tank_hunters_vs_target */
export function hasTankHuntersVsTarget(actor: Dict, target: Dict): boolean {
  if (!hasAbilityNamed(actor, 'Tank Hunters')) return false;
  return isMonsterOrVehicleKw(target);
}

/** has_xenos_hunter_vs_target */
export function hasXenosHunterVsTarget(actor: Dict, target: Dict): boolean {
  if (!hasAbilityNamed(actor, 'Xenos Hunter')) return false;
  return !unitHasKeyword(target, 'IMPERIUM') && !unitHasKeyword(target, 'CHAOS');
}

/** has_beastly_rage_active */
export function hasBeastlyRageActive(actor: Dict): boolean {
  if (!truthy(get(flagsOf(actor), 'charged_this_turn', false))) return false;
  return hasAbilityNamed(actor, 'Beastly Rage');
}

/**
 * is_unit_near_any_objective: with MissionManager up (always, in a game) the
 * 11e objective-range predicate (MissionManager.model_in_objective_range).
 */
export function isUnitNearAnyObjective(env: HookEnv, unit: Dict, board: Dict): boolean {
  const objectives = (get(get(board, 'board', {}), 'objectives', []) ?? []) as Dict[];
  if (objectives.length === 0) return false;
  const features = stateTerrainPieces(env.state);
  for (const obj of objectives) {
    if (get(obj, 'position', null) !== null) {
      for (const m of (get(unit, 'models', []) ?? []) as Dict[]) {
        if (truthy(get(m, 'alive', true)) && get(m, 'position', null) !== null && modelInObjectiveRange(m, obj, features)) return true;
      }
      continue;
    }
  }
  return false;
}

/** get_dats_our_loot_reroll_scope */
export function getDatsOurLootRerollScope(env: HookEnv, actor: Dict, target: Dict, board: Dict): string {
  if (!hasAbilityNamed(actor, "Dat's Our Loot!")) return '';
  if (isUnitNearAnyObjective(env, target, board)) return 'failed';
  return 'ones';
}

/** get_speshul_shells_ap_bonus */
export function getSpeshulShellsApBonus(actor: Dict, target: Dict): number {
  const f = flagsOf(actor);
  if (truthy(get(f, 'effect_speshul_shells_md', false)) && isTargetWithinRangeInches(actor, target, 18.0)) return 1;
  if (truthy(get(f, 'effect_speshul_shells_rd', false)) && isTargetWithinRangeInches(actor, target, 9.0)) return 1;
  return 0;
}

/** get_dakkastorm_sustained_value */
export function getDakkastormSustainedValue(actor: Dict, target: Dict): number {
  if (!truthy(get(flagsOf(actor), 'effect_dakkastorm_kos', false))) return 0;
  return isTargetWithinRangeInches(actor, target, 9.0) ? 2 : 1;
}

/** has_wall_of_dakka / get_wall_of_dakka_hit_bonus */
export function getWallOfDakkaHitBonus(actor: Dict, target: Dict, weaponProfile: Dict): number {
  if (!hasAbilityNamed(actor, 'Wall of Dakka')) return 0;
  const half = Number(get(weaponProfile, 'range', 24)) / 2.0;
  return isTargetWithinRangeInches(actor, target, half) ? 1 : 0;
}

/** has_dakkastorm (Dakkajet ability) */
export function hasDakkastorm(unit: Dict): boolean {
  return hasAbilityNamed(unit, 'Dakkastorm');
}

/** get_pyromaniaks_reroll_scope */
export function getPyromaniaksRerollScope(env: HookEnv, actor: Dict, target: Dict, weaponId: string, board: Dict, tables: WeaponTables): string {
  if (!hasAbilityNamed(actor, 'Pyromaniaks')) return '';
  if (!isTorrentWeapon(weaponId, board, tables)) return '';
  if (!isTargetWithinRangeInches(actor, target, 6.0)) return '';
  if (isUnitNearAnyObjective(env, target, board)) return 'failed';
  return 'ones';
}

/** get_ded_glowy_ammo_toughness_penalty (RulesEngine.gd:6314) */
export function getDedGlowyAmmoToughnessPenalty(env: HookEnv, target: Dict, board: Dict): number {
  if (!unitHasKeyword(target, 'INFANTRY')) return 0;
  const targetOwner = get(target, 'owner', 0);
  const units = get(board, 'units', {}) as Dict;
  for (const sid of Object.keys(units)) {
    const src = units[sid] as Dict;
    if (get(src, 'owner', 0) == targetOwner) continue;
    if (!(get(src, 'models', []) as Dict[]).some((m) => truthy(get(m, 'alive', true)))) continue;
    const emb = get(src, 'embarked_in', '');
    if (emb !== null && emb !== '') continue;
    let has = hasAbilityNamed(src, 'Ded Glowy Ammo (Aura)');
    if (!has) {
      for (const cid of (get(get(src, 'attachment_data', {}), 'attached_characters', []) ?? []) as unknown[]) {
        const cu = get(units, str(cid), {}) as Dict;
        if (isEmpty(cu)) continue;
        if (!(get(cu, 'models', []) as Dict[]).some((m) => truthy(get(m, 'alive', true)))) continue;
        if (hasAbilityNamed(cu, 'Ded Glowy Ammo (Aura)')) {
          has = true;
          break;
        }
      }
    }
    if (!has) continue;
    let min = Infinity;
    for (const sm of get(src, 'models', []) as Dict[]) {
      if (!truthy(get(sm, 'alive', true)) || get(sm, 'position', null) === null) continue;
      for (const tm of get(target, 'models', []) as Dict[]) {
        if (!truthy(get(tm, 'alive', true)) || get(tm, 'position', null) === null) continue;
        const d = modelDistanceInches(sm, tm);
        if (d < min) min = d;
      }
    }
    if (min <= 6.0) {
      log(env, `RulesEngine: DED GLOWY AMMO — INFANTRY target within 6" of source (${sid}), -1 Toughness applied`);
      return 1;
    }
  }
  return 0;
}

/** RulesEngine._unit_has_waaagh_banner: the exact ability name "Ghazghkull's Waaagh! Banner (Aura)". */
function unitHasWaaaghBanner(unit: Dict): boolean {
  for (const a of (get(metaOf(unit), 'abilities', []) ?? []) as unknown[]) {
    const n = typeof a === 'string' ? a : isDict(a) ? get(a, 'name', '') : '';
    if (n === "Ghazghkull's Waaagh! Banner (Aura)") return true;
  }
  return false;
}

/**
 * unit_has_waaagh_banner_lethal_hits (RulesEngine.gd:6410-6476): an ORKS
 * attacker with the Waaagh! active, within 12" edge-to-edge of a friendly,
 * alive, not embarked unit with Ghazghkull's Waaagh! Banner (Aura) (its own
 * unit always counts), scanning `board.units` in order.
 */
export function unitHasWaaaghBannerLethalHits(attacker: Dict, board: Dict, env?: HookEnv): boolean {
  if (!unitHasKeyword(attacker, 'ORKS')) return false;
  if (!isWaaaghActiveForUnit(attacker)) return false;
  const owner = get(attacker, 'owner', 0);
  const units = get(board, 'units', {}) as Dict;
  for (const sid of Object.keys(units)) {
    const src = units[sid] as Dict;
    if (get(src, 'owner', 0) != owner) continue;
    if (!((get(src, 'models', []) ?? []) as Dict[]).some((m) => truthy(get(m, 'alive', true)))) continue;
    const emb = get(src, 'embarked_in', '');
    if (emb !== null && emb !== '') continue;
    if (!unitHasWaaaghBanner(src)) continue;
    const aid = get(attacker, 'id', '');
    if (aid !== '' && aid === get(src, 'id', '')) {
      if (env) log(env, `RulesEngine: WAAAGH! BANNER — ${str(aid)} is source unit, LETHAL HITS granted (self-aura)`);
      return true;
    }
    let min = Infinity;
    for (const sm of (get(src, 'models', []) ?? []) as Dict[]) {
      if (!truthy(get(sm, 'alive', true)) || get(sm, 'position', null) === null) continue;
      for (const tm of (get(attacker, 'models', []) ?? []) as Dict[]) {
        if (!truthy(get(tm, 'alive', true)) || get(tm, 'position', null) === null) continue;
        const d = modelDistanceInches(sm, tm);
        if (d < min) min = d;
      }
    }
    if (min <= 12.0) {
      if (env) log(env, `RulesEngine: WAAAGH! BANNER — attacker within 12" of Ghazghkull/Makari (${min.toFixed(1)}"), LETHAL HITS granted`);
      return true;
    }
  }
  return false;
}

// ── FactionAbilityManager static queries ──

/** FactionAbilityManager.is_waaagh_active_for_unit */
export function isWaaaghActiveForUnit(unit: Dict): boolean {
  return truthy(get(flagsOf(unit), 'waaagh_active', false));
}

/** FactionAbilityManager.unit_has_s_gt_t_wound_penalty */
export function unitHasSGtTWoundPenalty(unit: Dict): boolean {
  return truthy(get(flagsOf(unit), 'effect_minus_wound_s_gt_t', false));
}

/** The attacker's loot objective id (board.board.loot_objective[str(owner)]), "" for none. */
function lootObjectiveId(attacker: Dict, board: Dict): string {
  const owner = get(attacker, 'owner', 0);
  if (owner == 0) return '';
  return str(get(get(get(board, 'board', {}), 'loot_objective', {}), str(owner), ''));
}

/** The attacker's loot objective (board.objectives entry with that id) and its position, or null. */
function lootObjective(attacker: Dict, board: Dict): { pos: Dict } | null {
  const lootId = lootObjectiveId(attacker, board);
  if (lootId === '') return null;
  for (const obj of get(get(board, 'board', {}), 'objectives', []) as Dict[]) {
    if (get(obj, 'id', '') === lootId) {
      const pos = get<unknown>(obj, 'position', null);
      return isDict(pos) ? { pos } : null;
    }
  }
  return null;
}

/** FactionAbilityManager._unit_has_ork_loot_keyword: ORKS and INFANTRY / MOUNTED / WALKER. */
function unitHasOrkLootKeyword(unit: Dict): boolean {
  let orks = false;
  let type = false;
  for (const kw of get(get(unit, 'meta', {}), 'keywords', []) as unknown[]) {
    if (typeof kw !== 'string') continue;
    const up = kw.toUpperCase();
    if (up === 'ORKS') orks = true;
    if (up === 'INFANTRY' || up === 'MOUNTED' || up === 'WALKER') type = true;
  }
  return orks && type;
}

/**
 * FactionAbilityManager._is_any_model_near_objective(unit, objective_pos, board): MissionManager's
 * terrain-aware model_in_objective_range for the objective at that position (OBJ-GAP-2); the
 * marker-radius test (3" + 20 mm edge to edge) only when no objective sits there.
 */
function anyModelNearObjective(unit: Dict, objPos: Dict, board: Dict): boolean {
  const ox = Number(get(objPos, 'x', 0));
  const oy = Number(get(objPos, 'y', 0));
  for (const obj of get(get(board, 'board', {}), 'objectives', []) as Dict[]) {
    const op = get<unknown>(obj, 'position', null);
    if (!isDict(op)) continue;
    if (Math.hypot(Number(get(op, 'x', 0)) - ox, Number(get(op, 'y', 0)) - oy) < 1.0) {
      for (const model of get(unit, 'models', []) as Dict[]) {
        if (truthy(get(model, 'alive', true)) && get<unknown>(model, 'position', null) !== null && modelInObjectiveRange(model, obj, stateTerrainPieces(board))) return true;
      }
      return false;
    }
  }
  const controlRadiusPx = 3.78740157 * 40.0;
  for (const model of get(unit, 'models', []) as Dict[]) {
    if (!truthy(get(model, 'alive', true))) continue;
    const mp = get<unknown>(model, 'position', null);
    if (!isDict(mp)) continue;
    const baseRadiusPx = ((Number(get(model, 'base_mm', 32)) / 25.4) * 40.0) / 2.0;
    const center = Math.hypot(Number(get(mp, 'x', 0)) - ox, Number(get(mp, 'y', 0)) - oy);
    if (Math.max(0.0, center - baseRadiusPx) <= controlRadiusPx) return true;
  }
  return false;
}

/**
 * FactionAbilityManager.check_here_be_loot_sustained_hits (Freebooter Krew, a 10e detachment: no
 * 11e army selects it, so board.loot_objective stays empty): the ORKS INFANTRY / MOUNTED / WALKER
 * attacker, or the target, within range of the attacker's loot objective.
 */
export function checkHereBeLootSustainedHits(attacker: Dict, target: Dict, board: Dict): boolean {
  if (gdIntOf(get(attacker, 'owner', 0)) === 0) return false;
  const loot = lootObjective(attacker, board);
  if (loot === null) return false;
  if (unitHasOrkLootKeyword(attacker) && anyModelNearObjective(attacker, loot.pos, board)) return true;
  return anyModelNearObjective(target, loot.pos, board);
}

/** FactionAbilityManager.check_bash_and_grab_reroll_wounds: the target within range of the attacker's loot objective. */
export function checkBashAndGrabRerollWounds(attacker: Dict, target: Dict, board: Dict): boolean {
  if (gdIntOf(get(attacker, 'owner', 0)) === 0) return false;
  const loot = lootObjective(attacker, board);
  if (loot === null) return false;
  return anyModelNearObjective(target, loot.pos, board);
}

function unitOrAttachedHasEnhancement(unit: Dict, name: string, units: Dict): boolean {
  const target = name.replaceAll('\u2019', "'");
  const check: Dict[] = [unit];
  for (const cid of (get(get(unit, 'attachment_data', {}), 'attached_characters', []) ?? []) as unknown[]) {
    const ch = get(units, str(cid), {}) as Dict;
    if (!isEmpty(ch)) check.push(ch);
  }
  for (const u of check) {
    for (const e of (get(metaOf(u), 'enhancements', []) ?? []) as unknown[]) {
      const n = typeof e === 'string' ? e : isDict(e) ? str(get(e, 'name', '')) : '';
      if (n.replaceAll('\u2019', "'") === target) return true;
    }
  }
  return false;
}

/** FactionAbilityManager.targetin_gizmos_sustained (:2292-2303): the 10e Rollin' Deff enhancement, 1 while the Waaagh! is active (reads the live GameState units). */
export function targetinGizmosSustained(env: HookEnv, actor: Dict): number {
  if (!unitOrAttachedHasEnhancement(actor, "Targetin' Gizmos", get(env.state, 'units', {}) as Dict)) return 0;
  // WP-O5: in a Codex: Orks army whose detachments list it, the codex Targetin' Gizmos applies instead (FactionAbilityManager.gd:2301).
  if (env.ctx.codex.anyOf('owns_name', ['OrkEnhancements11e'], env, actor, "Targetin' Gizmos")) return 0;
  return isWaaaghActiveForUnit(actor) ? 1 : 0;
}

/**
 * FactionAbilityManager.unit_has_more_dakka_waaagh_sustained (:973-981, not
 * edition-gated): an ORKS INFANTRY/WALKER unit of a More Dakka! player with
 * the Waaagh! active (player_has_detachment over the live state).
 */
export function unitHasMoreDakkaWaaaghSustained(env: HookEnv, unit: Dict): boolean {
  const owner = gdIntOf(get(unit, 'owner', 0));
  if (owner <= 0 || !playerHasDetachment(env.state, owner, 'More Dakka!')) return false;
  if (!(unitHasKeyword(unit, 'ORKS') && (unitHasKeyword(unit, 'INFANTRY') || unitHasKeyword(unit, 'WALKER')))) return false;
  return isWaaaghActiveForUnit(unit);
}

/** get_s_gt_t_wound_penalty: WoundModifier.MINUS_ONE or NONE. */
export function getSGtTWoundPenalty(target: Dict, strength: number, toughness: number): number {
  if (strength <= toughness) return WoundModifier.NONE;
  if (!unitHasSGtTWoundPenalty(target)) return WoundModifier.NONE;
  return WoundModifier.MINUS_ONE;
}

// ── Codex: Orks (11e) flag readers in RulesEngine (RulesEngine.gd:10590-10890) ──

export const ORK11E_FLAG_CLOSE_RANGE_DAKKA = 'ork11e_close_range_dakka';
export const ORK11E_FLAG_VINDICTIVE_ARTILLERISTS = 'ork11e_vindictive_artillerists';
export const ORK11E_FLAG_DRIVE_BY_BUSTIN = 'ork11e_drive_by_bustin';
export const ORK11E_FLAG_KUSTOM_DAKKA = 'ork11e_kustom_dakka';
export const ORK11E_FLAG_GLOWIN_DAKKA = 'ork11e_glowin_dakka';
export const ORK11E_FLAG_NEVER_ENOUGH_DAKKA = 'ork11e_never_enough_dakka';
export const ORK11E_FLAG_LONG_UNCONTROLLED_BURSTS = 'ork11e_long_uncontrolled_bursts';
export const ORK11E_FLAG_DAKKASTORM = 'ork11e_dakkastorm';

export function ork11eRapidFireBonus(actor: Dict, weaponProfile: Dict): number {
  if (!truthy(get(flagsOf(actor), ORK11E_FLAG_CLOSE_RANGE_DAKKA, false))) return 0;
  if (str(get(weaponProfile, 'type', 'Ranged')).toLowerCase() === 'melee') return 0;
  return 1;
}

export function ork11eRangedSustainedHits(actor: Dict): number {
  const f = flagsOf(actor);
  if (truthy(get(f, ORK11E_FLAG_NEVER_ENOUGH_DAKKA, false)) || truthy(get(f, ORK11E_FLAG_DAKKASTORM, false))) return 1;
  if (['sustained_hits', 'overcharge'].includes(str(get(f, ORK11E_FLAG_VINDICTIVE_ARTILLERISTS, '')))) return 1;
  return 0;
}

export function ork11eDriveByBustinActive(actor: Dict): boolean {
  return truthy(get(flagsOf(actor), ORK11E_FLAG_DRIVE_BY_BUSTIN, false));
}

export function ork11eIsFiringDeckBearer(bearerId: unknown): boolean {
  return str(bearerId).includes('@fd');
}

export function ork11eKustomDakkaWoundBonus(actor: Dict, target: Dict): number {
  if (!truthy(get(flagsOf(actor), ORK11E_FLAG_KUSTOM_DAKKA, false))) return 0;
  if (isEmpty(target) || isMonsterOrVehicleKw(target)) return 0;
  return 1;
}

export function ork11eGlowinDakkaApBonus(actor: Dict, target: Dict, board: Dict): number {
  if (!truthy(get(flagsOf(actor), ORK11E_FLAG_GLOWIN_DAKKA, false))) return 0;
  if (isEmpty(target)) return 0;
  let aModels = (get(actor, 'models', []) ?? []) as Dict[];
  let tModels = (get(target, 'models', []) ?? []) as Dict[];
  if (!isEmpty(board)) {
    if (str(get(actor, 'id', '')) !== '') aModels = attachedUnitModels(str(get(actor, 'id', '')), board);
    if (str(get(target, 'id', '')) !== '') tModels = attachedUnitModels(str(get(target, 'id', '')), board);
  }
  for (const am of aModels) {
    if (!truthy(get(am, 'alive', true)) || get(am, 'position', null) === null) continue;
    for (const tm of tModels) {
      if (!truthy(get(tm, 'alive', true)) || get(tm, 'position', null) === null) continue;
      if (modelDistanceInches(am, tm) <= 9.0) return 1;
    }
  }
  return 0;
}

export function ork11eLongUncontrolledBurstsReroll(actor: Dict, target: Dict): boolean {
  if (!truthy(get(flagsOf(actor), ORK11E_FLAG_LONG_UNCONTROLLED_BURSTS, false))) return false;
  return !isEmpty(target) && unitHasKeyword(target, 'FLY');
}

export function getBiggerShellsWoundBonus(actor: Dict, target: Dict): number {
  if (!truthy(get(flagsOf(actor), 'effect_bigger_shells', false))) return 0;
  return isMonsterOrVehicleKw(target) ? 1 : 0;
}

export function getBiggerShellsDamageBonus(actor: Dict, target: Dict): number {
  if (!truthy(get(flagsOf(actor), 'effect_bigger_shells_push', false))) return 0;
  return isMonsterOrVehicleKw(target) ? 1 : 0;
}

export function getArmouredDuellistsBonus(actor: Dict, target: Dict): number {
  if (!truthy(get(flagsOf(actor), 'effect_armoured_duellists', false))) return 0;
  return isMonsterOrVehicleKw(target) ? 1 : 0;
}

/** HULKING BRUTES */
export function ork11eRangedWoundPenalty(target: Dict, strength: number, toughness: number): boolean {
  const mode = str(get(flagsOf(target), 'ork11e_hulking_brutes', ''));
  if (mode === 'all') return true;
  return mode === 's_gt_t' && strength > toughness;
}

/** SPEEDIEST FREEKS */
export function ork11eRangedHitFailBand(target: Dict, band: number): number {
  if (truthy(get(flagsOf(target), 'ork11e_speediest_freeks', false))) return Math.max(band, 3);
  return band;
}

export interface GrotShieldsResult {
  active: boolean;
  intercepted: number;
  crit_intercepted: number;
  critical_hits: number;
  regular_hits: number;
  sustained_bonus_hits: number;
  diffs: Dict[];
  casualties: number;
  gretchin_unit_id: string;
  log_text: string;
}

/** ork11e_grot_shields_intercept (RulesEngine.gd:10841) */
export function ork11eGrotShieldsIntercept(env: HookEnv, actorUnitId: string, target: Dict, criticalHits: number, regularHits: number, sustainedBonusHits: number, sustainedData: Dict, isTorrent: boolean, board: Dict, rng: DiceRng): GrotShieldsResult {
  const out: GrotShieldsResult = {
    active: false, intercepted: 0, crit_intercepted: 0, critical_hits: criticalHits, regular_hits: regularHits,
    sustained_bonus_hits: sustainedBonusHits, diffs: [], casualties: 0, gretchin_unit_id: '', log_text: '',
  };
  const gs = get(flagsOf(target), 'ork11e_grot_shields', null);
  if (!isDict(gs) || isTorrent) return out;
  if (!((get(gs, 'attacker_unit_ids', []) ?? []) as unknown[]).includes(actorUnitId)) return out;
  const gid = str(get(gs, 'gretchin_unit_id', ''));
  const units = get(board, 'units', {}) as Dict;
  if (gid === '' || !Object.hasOwn(units, gid)) return out;
  out.gretchin_unit_id = gid;
  out.active = true;
  const simUnits: Dict = { ...units };
  simUnits[gid] = cloneValue(units[gid]) as Dict;
  const simBoard: Dict = { ...board, units: simUnits };
  let critLeft = criticalHits;
  let regLeft = regularHits;
  while (critLeft + regLeft > 0) {
    if (!(get(simUnits[gid], 'models', []) as Dict[]).some((m) => truthy(get(m, 'alive', true)))) break;
    if (critLeft > 0) {
      critLeft -= 1;
      out.crit_intercepted += 1;
    } else regLeft -= 1;
    out.intercepted += 1;
    const mw = applyMortalWounds(env, gid, 1, simBoard, rng) as unknown as Dict;
    for (const d of (get(mw, 'diffs', []) ?? []) as Dict[]) {
      out.diffs.push(d);
      applyDiffToBoard(simBoard, d);
    }
    out.casualties += gdIntOf(get(mw, 'casualties', 0));
  }
  out.critical_hits = critLeft;
  out.regular_hits = regLeft;
  if (out.crit_intercepted > 0 && sustainedBonusHits > 0 && criticalHits > 0) {
    if (!truthy(get(sustainedData, 'is_dice', false))) out.sustained_bonus_hits = Math.max(0, sustainedBonusHits - out.crit_intercepted * gdIntOf(get(sustainedData, 'value', 0)));
    else out.sustained_bonus_hits = Math.floor((sustainedBonusHits * critLeft) / criticalHits);
  }
  const gm = metaOf(units[gid]);
  const gName = get(gm, 'display_name', get(gm, 'name', gid));
  if (out.intercepted > 0) out.log_text = gdFormat('GROT SHIELDS: %d hit(s) intercepted by %s — %d mortal wound(s), %d model(s) slain', [out.intercepted, gName, out.intercepted, out.casualties]);
  else out.log_text = gdFormat('GROT SHIELDS: %s has no model left on the battlefield — hits proceed', [gName]);
  log(env, `RulesEngine: ${out.log_text} (attacker ${actorUnitId}; ${critLeft} crit / ${regLeft} normal hit(s) left)`);
  return out;
}

// ── codex wrappers (each one calls the hook of the codex function it wraps) ──

/** OrkAbilities11e._empty_mods (the codex-free attack_mods answer). */
export function emptyAbMods(): Dict {
  return {
    hit_plus: false, hit_minus: false, hit_reroll: '', ignore_hit_penalties: false,
    wound_plus: false, wound_reroll: '', ap: 0, damage: 0, strength: 0, attacks: 0,
    ws: 0, lethal: false, sustained: 0, ignores_cover: false, target_cover: false,
    hazardous: false, psychic: false, sources: [],
  };
}

/** ork11e_ab_mods: OrkAbilities11e.attack_mods, then every merge_attack_mods aggregator in Godot's order. */
export function ork11eAbMods(env: HookEnv, actor: Dict, target: Dict, weaponProfile: Dict, isMelee: boolean, board: Dict, bearerIds: unknown[] = []): Dict {
  const m = (env.ctx.codex.first('attack_mods', env, actor, target, weaponProfile, isMelee, board, bearerIds) as Dict | undefined) ?? emptyAbMods();
  env.ctx.codex.each('merge_attack_mods', env, m, actor, target, weaponProfile, isMelee, board, bearerIds);
  return m;
}

/** ork11e_ab_hit_bits */
export function ork11eAbHitBits(env: HookEnv, bits: number, ledger: unknown[], ab: Dict): number {
  const sources = (get(ab, 'sources', []) ?? []) as Dict[];
  for (const s of sources) if (str(get(s, 'kind', '')) === 'hit') ML.note(ledger, str(get(s, 'name', '')), ML.KIND_HIT, str(get(s, 'effect', '')), str(get(s, 'note', '')));
  if (truthy(get(ab, 'hit_plus', false))) bits |= HitModifier.PLUS_ONE;
  if (truthy(get(ab, 'hit_minus', false))) bits |= HitModifier.MINUS_ONE;
  const rr = str(get(ab, 'hit_reroll', ''));
  if (rr === 'ones') bits |= HitModifier.REROLL_ONES;
  else if (rr === 'failed') bits |= HitModifier.REROLL_FAILED;
  if (truthy(get(ab, 'ignore_hit_penalties', false)) && bits & HitModifier.MINUS_ONE) {
    bits &= ~HitModifier.MINUS_ONE;
    ML.markIgnored(ledger, ML.KIND_HIT, [ML.MINUS_ONE]);
  }
  if (sources.length > 0) log(env, `RulesEngine: [WP-O6] Ork datasheet hit modifiers: ${sources.length}`);
  return bits;
}

/** ork11e_ab_wound_bits */
export function ork11eAbWoundBits(bits: number, ledger: unknown[], ab: Dict): number {
  for (const s of (get(ab, 'sources', []) ?? []) as Dict[]) if (str(get(s, 'kind', '')) === 'wound') ML.note(ledger, str(get(s, 'name', '')), ML.KIND_WOUND, str(get(s, 'effect', '')), str(get(s, 'note', '')));
  if (truthy(get(ab, 'wound_plus', false))) bits |= WoundModifier.PLUS_ONE;
  const rr = str(get(ab, 'wound_reroll', ''));
  if (rr === 'ones') bits |= WoundModifier.REROLL_ONES;
  else if (rr === 'ones_twos') bits |= WoundModifier.REROLL_ONES_TWOS;
  else if (rr === 'failed') bits |= WoundModifier.REROLL_FAILED;
  return bits;
}

/** sw11e_ignore_wound_penalties (Gift of the Iron Wolf) */
export function sw11eIgnoreWoundPenalties(env: HookEnv, bits: number, ledger: unknown[], ab: Dict): number {
  if (!truthy(get(ab, 'ignore_wound_penalties', false)) || !(bits & WoundModifier.MINUS_ONE)) return bits;
  ML.note(ledger, 'Gift of the Iron Wolf', ML.KIND_WOUND, ML.IGNORED, 'wound-roll penalties ignored');
  ML.markIgnored(ledger, ML.KIND_WOUND, [ML.MINUS_ONE]);
  log(env, 'RulesEngine: [WP-S4] Gift of the Iron Wolf — ignoring wound-roll penalties');
  return bits & ~WoundModifier.MINUS_ONE;
}

/** ork11e_ab_wound_penalty: the incoming_wound_penalty codex hooks (S > T -1 to wound). */
export function ork11eAbWoundPenalty(env: HookEnv, target: Dict, strength: number, toughness: number): boolean {
  return env.ctx.codex.any('incoming_wound_penalty', env, target, strength, toughness);
}

/** ork11e_ab_wound_penalty_name */
export function ork11eAbWoundPenaltyName(env: HookEnv, target: Dict, strength: number, toughness: number): string {
  const s = str(env.ctx.codex.first('incoming_wound_penalty_source', env, target, strength, toughness) ?? '');
  return s !== '' ? s : 'Hardy Bioniks';
}

/** ork11e_det_hit_plus_one */
export function ork11eDetHitPlusOne(env: HookEnv, actor: Dict, target: Dict, isMelee: boolean, board: Dict): string {
  return str(env.ctx.codex.first('hit_plus_one_source', env, actor, target, isMelee, board) ?? '');
}

/** ork11e_det_hit_reroll_ones */
export function ork11eDetHitRerollOnes(env: HookEnv, actor: Dict, target: Dict, isMelee: boolean, board: Dict): string {
  return str(env.ctx.codex.first('hit_reroll_ones_source', env, actor, target, isMelee, board) ?? '');
}

/** ork11e_det_strength_bonus: OrkDetachments11e.strength_bonus -> {value, sources}. */
export function ork11eDetStrengthBonus(env: HookEnv, actor: Dict, weaponId: string, board: Dict): number {
  const sb = env.ctx.codex.first('strength_bonus', env, actor, weaponId, board) as Dict | undefined;
  const v = gdIntOf(get(sb ?? {}, 'value', 0));
  if (v > 0) log(env, `RulesEngine: [ork11e] Strength +${v} for ${weaponId}`);
  return v;
}

/** ork11e_det_attacks_per_model */
export function ork11eDetAttacksPerModel(env: HookEnv, actor: Dict): number {
  return gdIntOf(env.ctx.codex.sum('attacks_bonus_per_model', env, actor));
}

/** ork11e_det_toughness */
export function ork11eDetToughness(env: HookEnv, actor: Dict, target: Dict, toughness: number): number {
  return gdIntOf(env.ctx.codex.fold('target_toughness', env, actor, target, toughness));
}

/** ork11e_det_invuln */
export function ork11eDetInvuln(env: HookEnv, actor: Dict, target: Dict, invuln: number): number {
  return gdIntOf(env.ctx.codex.fold('target_invuln', env, actor, target, invuln));
}

/** ork11e_det_range_bonus: the range_bonus_inches + range_bonus hooks (Orks, Custodes, SM). */
export function ork11eDetRangeBonus(env: HookEnv, actor: Dict, weaponProfile: Dict): number {
  return Number(env.ctx.codex.sum('range_bonus_inches', env, actor, weaponProfile)) + Number(env.ctx.codex.sum('range_bonus', env, actor, weaponProfile));
}

/** cus11e_apply_hit_effects */
export function cus11eApplyHitEffects(env: HookEnv, bits: number, ledger: unknown[], attacker: Dict, target: Dict, isMelee: boolean, board: Dict, ctx: Dict = {}): number {
  for (const c of env.ctx.codex.concat('hit_effects', env, attacker, target, isMelee, board, ctx) as Dict[]) {
    const kind = str(get(c, 'kind', ''));
    const src = str(get(c, 'source', ''));
    const nt = str(get(c, 'note', ''));
    if (kind === 'plus_one') {
      bits |= HitModifier.PLUS_ONE;
      ML.note(ledger, src, ML.KIND_HIT, ML.PLUS_ONE, nt);
    } else if (kind === 'minus_one') {
      bits |= HitModifier.MINUS_ONE;
      ML.note(ledger, src, ML.KIND_HIT, ML.MINUS_ONE, nt);
    } else if (kind === 'reroll_ones') {
      bits |= HitModifier.REROLL_ONES;
      ML.note(ledger, src, ML.KIND_HIT, ML.REROLL_ONES, nt);
    }
  }
  return bits;
}

/** cus11e_apply_wound_effects */
export function cus11eApplyWoundEffects(env: HookEnv, bits: number, ledger: unknown[], attacker: Dict, target: Dict, isMelee: boolean, strength: number, toughness: number, board: Dict, ctx: Dict = {}): number {
  for (const c of env.ctx.codex.concat('wound_effects', env, attacker, target, isMelee, strength, toughness, board, ctx) as Dict[]) {
    const kind = str(get(c, 'kind', ''));
    const src = str(get(c, 'source', ''));
    const nt = str(get(c, 'note', ''));
    if (kind === 'plus_one') {
      bits |= WoundModifier.PLUS_ONE;
      ML.note(ledger, src, ML.KIND_WOUND, ML.PLUS_ONE, nt);
    } else if (kind === 'minus_one') {
      bits |= WoundModifier.MINUS_ONE;
      ML.note(ledger, src, ML.KIND_WOUND, ML.MINUS_ONE, nt);
    } else if (kind === 'reroll_ones') {
      bits |= WoundModifier.REROLL_ONES;
      ML.note(ledger, src, ML.KIND_WOUND, ML.REROLL_ONES, nt);
    }
  }
  return bits;
}

/** A per-die record (hit_evals / wound_evals entries). */
export type DieEval = Dict;

const NO_HIT_RR = HitModifier.REROLL_ONES | HitModifier.REROLL_FAILED | HitModifier.REROLL_NON_CRIT;
const NO_WOUND_RR = WoundModifier.REROLL_ONES | WoundModifier.REROLL_FAILED | WoundModifier.REROLL_ONES_TWOS;

/** magna_pick_index: the codex picks the die; with no implementation the call site never gets here. */
function magnaPickIndex(env: HookEnv, evals: DieEval[], key: string): number {
  if (!env.ctx.codex.has('magna_pick_index')) return unported('3 codex', 'CustodesDetachments.magna_pick_index', 'a single-die re-roll source is active but no pick implementation is registered');
  return gdIntOf(env.ctx.codex.first('magna_pick_index', env, evals, key) ?? -1);
}

/**
 * A single-die re-roll ledger write (magna_imperator / machine_spirit /
 * reroll_one _consume): Godot wrote a static Dictionary at once, read by the
 * next attack of the same action. Here the ledger is state.phase_state.codex
 * (outside the hashed view): the hook's diffs go into env.state immediately
 * (they were dropped before; session Z5).
 */
function consume(env: HookEnv, diffs: unknown[]): void {
  if (diffs.length === 0) return;
  // GODOT DEFECT Z3-2 (fixed): the hook returned the ledger diffs without writing them; the site applies them through
  // the action's Tx (one batch of the result) when the env has it and works on that state, else straight to the board
  if (!godotDefect(env.ctx, 'Z3-2')) {
    applyLedgerDiffs(env as AttackEnv, diffs as Change[]);
    return;
  }
  applyStateChanges(env.state, diffs);
}

/** GODOT DEFECT Z3-2 (fixed): a Custodes ledger write (phase_state.codex) by an attack site: through env.ledgerTx when it is the board's Tx. */
export function applyLedgerDiffs(env: AttackEnv, diffs: Change[]): void {
  if (diffs.length === 0) return;
  const tx = env.ledgerTx;
  if (tx !== undefined && tx.state === env.state) tx.apply('mid_action', diffs);
  else applyChanges(env.state, diffs);
}

/** cus11e_magna_reroll_hit (MAGNA IMPERATOR / POWER OF THE MACHINE SPIRIT) */
export function cus11eMagnaRerollHit(env: HookEnv, actor: Dict, hitEvals: DieEval[], modifiedRolls: number[], rerollData: Dict[], bsPerAttack: number[], bs: number, mods: number, crit: number, rng: DiceRng, failBand: number, ledger: unknown[], ranged = true): { hit: number; crit: number } {
  const out = { hit: 0, crit: 0 };
  let src = '';
  if (env.ctx.codex.any('magna_imperator_available', env, actor, 'hit')) src = 'Magna Imperator';
  else if (ranged && env.ctx.codex.any('machine_spirit_available', env, actor, 'hit')) src = 'Power of the Machine Spirit';
  if (src === '') return out;
  const i = magnaPickIndex(env, hitEvals, 'is_hit');
  if (i < 0) return out;
  if (src === 'Magna Imperator') consume(env, env.ctx.codex.each('magna_imperator_consume', env, actor, 'hit'));
  else consume(env, env.ctx.codex.each('machine_spirit_consume', env, actor, 'hit'));
  const newRaw = rng.rollD6(1)[0];
  const attackBs = i < bsPerAttack.length ? gdIntOf(bsPerAttack[i]) : bs;
  const ev = evaluateHitRoll(newRaw, attackBs, mods & ~NO_HIT_RR, crit, rng, failBand);
  const oldRaw = get(hitEvals[i], 'raw', 0);
  hitEvals[i] = { raw: oldRaw, final: ev.final_roll, is_hit: ev.is_hit, is_crit: ev.is_crit, rerolled: true, reroll_from: oldRaw, reroll_to: newRaw };
  if (i < modifiedRolls.length) modifiedRolls[i] = ev.final_roll;
  rerollData.push({ original: oldRaw, rerolled_to: newRaw });
  ML.note(ledger, src, ML.KIND_HIT, ML.REROLL_FAILED, gdFormat('one hit roll re-rolled (%d -> %d)', [gdIntOf(oldRaw), newRaw]));
  if (ev.is_hit) {
    out.hit = 1;
    if (ev.is_crit) out.crit = 1;
  }
  return out;
}

/** cus11e_magna_reroll_wound */
export function cus11eMagnaRerollWound(env: HookEnv, actor: Dict, woundEvals: DieEval[], _woundRolls: number[], rerollData: Dict[], mods: number, threshold: number, crit: number, rng: DiceRng, ledger: unknown[], ranged = true): { wound: number; crit: number; index: number } {
  const out = { wound: 0, crit: 0, index: -1 };
  let src = '';
  if (env.ctx.codex.any('magna_imperator_available', env, actor, 'wound')) src = 'Magna Imperator';
  else if (ranged && env.ctx.codex.any('machine_spirit_available', env, actor, 'wound')) src = 'Power of the Machine Spirit';
  if (src === '') return out;
  const i = magnaPickIndex(env, woundEvals, 'is_wound');
  if (i < 0) return out;
  if (src === 'Magna Imperator') consume(env, env.ctx.codex.each('magna_imperator_consume', env, actor, 'wound'));
  else consume(env, env.ctx.codex.each('machine_spirit_consume', env, actor, 'wound'));
  const newRaw = rng.rollD6(1)[0];
  const ev = evaluateWoundRoll(newRaw, mods & ~NO_WOUND_RR, threshold, crit, rng);
  const oldRaw = get(woundEvals[i], 'raw', 0);
  woundEvals[i] = { raw: oldRaw, is_wound: ev.is_wound, is_crit: ev.is_crit, auto_fail: ev.auto_fail, rerolled: true, reroll_from: oldRaw, reroll_to: newRaw };
  rerollData.push({ original: oldRaw, rerolled_to: newRaw });
  ML.note(ledger, src, ML.KIND_WOUND, ML.REROLL_FAILED, gdFormat('one wound roll re-rolled (%d -> %d)', [gdIntOf(oldRaw), newRaw]));
  out.index = i;
  if (ev.is_wound && !ev.auto_fail) {
    out.wound = 1;
    if (ev.is_crit) out.crit = 1;
  }
  return out;
}

/** sm11e_reroll_one_hit (Ironstorm Auto-targeters / Martial Paragon) */
export function sm11eRerollOneHit(env: HookEnv, actor: Dict, isMelee: boolean, hitEvals: DieEval[], modifiedRolls: number[], rerollData: Dict[], bsPerAttack: number[], bs: number, mods: number, crit: number, rng: DiceRng, failBand: number, ledger: unknown[]): { hit: number; crit: number } {
  const out = { hit: 0, crit: 0 };
  const src = str(env.ctx.codex.first('reroll_one_source', env, actor, 'hit', isMelee) ?? '');
  if (src === '') return out;
  const i = magnaPickIndex(env, hitEvals, 'is_hit');
  if (i < 0) return out;
  consume(env, env.ctx.codex.each('reroll_one_consume', env, actor, 'hit', src));
  const newRaw = rng.rollD6(1)[0];
  const attackBs = i < bsPerAttack.length ? gdIntOf(bsPerAttack[i]) : bs;
  const ev = evaluateHitRoll(newRaw, attackBs, mods & ~NO_HIT_RR, crit, rng, failBand);
  const oldRaw = get(hitEvals[i], 'raw', 0);
  hitEvals[i] = { raw: oldRaw, final: ev.final_roll, is_hit: ev.is_hit, is_crit: ev.is_crit, rerolled: true };
  if (i < modifiedRolls.length) modifiedRolls[i] = ev.final_roll;
  rerollData.push({ original: oldRaw, rerolled_to: newRaw });
  ML.note(ledger, src, ML.KIND_HIT, ML.REROLL_FAILED, gdFormat('one hit roll re-rolled (%d -> %d)', [gdIntOf(oldRaw), newRaw]));
  if (ev.is_hit) {
    out.hit = 1;
    if (ev.is_crit) out.crit = 1;
  }
  return out;
}

/** sm11e_reroll_one_wound */
export function sm11eRerollOneWound(env: HookEnv, actor: Dict, isMelee: boolean, woundEvals: DieEval[], _woundRolls: number[], rerollData: Dict[], mods: number, threshold: number, crit: number, rng: DiceRng, ledger: unknown[]): { wound: number; crit: number; index: number } {
  const out = { wound: 0, crit: 0, index: -1 };
  const src = str(env.ctx.codex.first('reroll_one_source', env, actor, 'wound', isMelee) ?? '');
  if (src === '') return out;
  const i = magnaPickIndex(env, woundEvals, 'is_wound');
  if (i < 0) return out;
  consume(env, env.ctx.codex.each('reroll_one_consume', env, actor, 'wound', src));
  const newRaw = rng.rollD6(1)[0];
  const ev = evaluateWoundRoll(newRaw, mods & ~NO_WOUND_RR, threshold, crit, rng);
  const oldRaw = get(woundEvals[i], 'raw', 0);
  woundEvals[i] = { raw: oldRaw, is_wound: ev.is_wound, is_crit: ev.is_crit, auto_fail: ev.auto_fail, rerolled: true };
  rerollData.push({ original: oldRaw, rerolled_to: newRaw });
  ML.note(ledger, src, ML.KIND_WOUND, ML.REROLL_FAILED, gdFormat('one wound roll re-rolled (%d -> %d)', [gdIntOf(oldRaw), newRaw]));
  out.index = i;
  if (ev.is_wound && !ev.auto_fail) {
    out.wound = 1;
    if (ev.is_crit) out.crit = 1;
  }
  return out;
}

/** cus11e_melee_grants: CustodesDetachments.melee_weapon_grants (codex-free {sustained:"", lethal:"", devastating:"", cleave:0, cleave_source:""}). */
export function cus11eMeleeGrants(env: HookEnv, attacker: Dict, target: Dict, board: Dict): Dict {
  return (env.ctx.codex.first('melee_weapon_grants', env, attacker, target, board) as Dict | undefined) ?? { sustained: '', lethal: '', devastating: '', cleave: 0, cleave_source: '' };
}

/** cus11e_melee_profile_bonus: the enhancement façade (enh) is absent codex-free -> {a:0, s:0, d:0, source:""}. */
export function cus11eMeleeProfileBonus(env: HookEnv, attacker: Dict): Dict {
  const none = { a: 0, s: 0, d: 0, source: '' };
  const e = env.ctx.codex.first('enh', env) as { melee_profile_bonus(a: Dict): Dict } | null | undefined;
  return e ? e.melee_profile_bonus(attacker) : none;
}

/** cus11e_ranged_attacks_per_model (Not a Shell Wasted) */
export function cus11eRangedAttacksPerModel(env: HookEnv, actor: Dict, board: Dict = {}): number {
  const e = env.ctx.codex.first('enh', env) as { ranged_attacks_bonus(a: Dict, b?: Dict): number } | null | undefined;
  return e ? gdIntOf(e.ranged_attacks_bonus(actor, board)) : 0;
}

/** cus11e_invuln: CustodesDetachments.better_invuln */
export function cus11eInvuln(env: HookEnv, target: Dict, isMelee: boolean, current: number, board: Dict = {}): number {
  return gdIntOf(env.ctx.codex.fold('better_invuln', env, current, target, isMelee, board));
}

/** cus11e_damage_raw_plus: a Damage characteristic string with +n ("2" -> "3", "D6" -> "D6+1", "D3+3" -> "D3+4"). */
export function cus11eDamageRawPlus(raw: string, n: number): string {
  if (n <= 0) return raw;
  const s = raw.trim();
  if (/^[+-]?[0-9]+$/.test(s)) return String(Number(s) + n);
  const plus = s.lastIndexOf('+');
  if (plus > 0 && /^[+-]?[0-9]+$/.test(s.substring(plus + 1))) return `${s.substring(0, plus)}+${Number(s.substring(plus + 1)) + n}`;
  return `${s}+${n}`;
}

/** get_prey_ap_bonus at 11e: OrkDetachments11e.attack_ap_bonus. */
export function getPreyApBonus(env: HookEnv, actor: Dict, target: Dict): number {
  return gdIntOf(env.ctx.codex.sum('attack_ap_bonus', env, actor, target));
}

/** has_stealth_ability with the codex grants (UnitAbilities stealth or grants_stealth). */
export function hasStealthAbilityEnv(env: HookEnv, unit: Dict): boolean {
  return unitHas(unit, 'stealth') || env.ctx.codex.any('grants_stealth', env, unit);
}
