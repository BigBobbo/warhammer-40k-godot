// [HAZARDOUS] (checklist 2.4, rules/hazardous). Port of RulesEngine.gd:11423-11747
// (is_hazardous_weapon … _model_is_character) at edition 11: a hazard roll of
// 1-2 fails (06.03/24.15); 1 mortal wound per fail, 3 if every model is
// MONSTER/VEHICLE — Godot tests "any keyword of the unit" (is_monster_or_vehicle);
// allocated to ONE model (no spillover), Hazardous-carrier priority.
//
// Mutates the board's actor models (current_wounds, alive) and returns the
// same writes as diffs, as Godot does. One roll_d6(models_that_fired) draw,
// then FNP's roll_d6(mortal wounds) when the model has FNP.

import { arrOf, dictOf, gdIntOf, get, isDict, truthy } from '../missions/util.ts';
import type { Dict } from '../missions/util.ts';
import type { Change } from '../core/diff.ts';
import type { HookEnv } from '../codex/hooks.ts';
import type { DiceRng } from '../rules/dice.ts';
import { getModelDisplayLabel } from '../rules/model-stats.ts';
import { getWeaponProfile } from '../weapons/catalog.ts';
import type { WeaponTables } from '../weapons/catalog.ts';
import { isHazardousWeapon, isMonsterOrVehicle } from '../weapons/keywords.ts';
import { FLAG_GRANT_HAZARDOUS } from '../effects/vocabulary.ts';
import { gdFormat, str } from '../compat/format.ts';
import { findAllocationTargetModel, modelCanBeAllocated } from './damage.ts';
import { getModelFnpVs, rollFeelNoPain } from './fnp.ts';
import { withWeaponOwner } from '../weapons/catalog.ts';

/** 11e: rolls of 1-2 fail. */
export const HAZARD_FAIL_THRESHOLD_11E = 2;

/** RulesEngine._weapon_hazardous_by_grant: effect_grant_hazardous (ranged) / effect_grant_hazardous_melee (melee). */
function weaponHazardousByGrantOwned(actorUnitId: string, weaponId: string, board: Dict, tables: WeaponTables = {}): boolean {
  const flags = dictOf(get(dictOf(get(dictOf(get(board, 'units', {})), actorUnitId, {})), 'flags', {}));
  const isMelee = str(get(getWeaponProfile(weaponId, board, tables) as Dict, 'type', 'Ranged')).toLowerCase() === 'melee';
  if (isMelee) return truthy(get(flags, 'effect_grant_hazardous_melee', false));
  return truthy(get(flags, FLAG_GRANT_HAZARDOUS, false));
}

/** RulesEngine.weapon_is_hazardous_for. */
function weaponIsHazardousForOwned(actorUnitId: string, weaponId: string, board: Dict, tables: WeaponTables = {}): boolean {
  return isHazardousWeapon(weaponId, board, tables) || weaponHazardousByGrant(actorUnitId, weaponId, board, tables);
}

function modelHasHazardousWeapon(model: Dict, board: Dict, tables: WeaponTables): boolean {
  for (const weapon of arrOf(get(model, 'weapons', []))) {
    let wid = '';
    if (isDict(weapon)) wid = str(get(weapon, 'id', get(weapon, 'weapon_id', '')));
    else if (typeof weapon === 'string') wid = weapon;
    if (wid !== '' && isHazardousWeapon(wid, board, tables)) return true;
  }
  return false;
}

function modelIsCharacter(model: Dict): boolean {
  for (const kw of arrOf(get(model, 'keywords', []))) if (str(kw).toUpperCase() === 'CHARACTER') return true;
  return truthy(get(model, 'is_character', false));
}

/**
 * RulesEngine._find_hazardous_allocation_target: (1) wounded Hazardous carrier,
 * (2) non-CHARACTER carrier, (3) CHARACTER carrier, else the first allocatable model.
 */
export function findHazardousAllocationTarget(models: readonly Dict[], board: Dict, tables: WeaponTables = {}): number {
  const cands: { idx: number; has: boolean; chr: boolean; wounded: boolean }[] = [];
  for (let i = 0; i < models.length; i++) {
    const m = dictOf(models[i]);
    if (!modelCanBeAllocated(m)) continue;
    const cur = get<any>(m, 'current_wounds', get(m, 'wounds', 1));
    const max = get<any>(m, 'wounds_max', get(m, 'wounds', 1));
    cands.push({ idx: i, has: modelHasHazardousWeapon(m, board, tables), chr: modelIsCharacter(m), wounded: cur < max });
  }
  if (cands.length === 0) return -1;
  for (const c of cands) if (c.wounded && c.has) return c.idx;
  for (const c of cands) if (c.has && !c.chr) return c.idx;
  for (const c of cands) if (c.has && c.chr) return c.idx;
  return cands[0].idx;
}

export interface HazardResult {
  hazardous_triggered: boolean;
  rolls: number[];
  ones_rolled: number;
  diffs: Change[];
  dice: Dict[];
  log_text: string;
  game_log_text?: string;
}

/** RulesEngine.resolve_hazardous_check (11e). */
function resolveHazardousCheckOwned(env: HookEnv, actorUnitId: string, weaponId: string, modelsThatFired: number, board: Dict, rng: DiceRng, tables: WeaponTables = {}): HazardResult {
  const result: HazardResult = { hazardous_triggered: false, rolls: [], ones_rolled: 0, diffs: [], dice: [], log_text: '' };
  if (!isHazardousWeapon(weaponId, board, tables) && !weaponHazardousByGrant(actorUnitId, weaponId, board, tables)) return result;
  const rolls = rng.rollD6(modelsThatFired);
  result.rolls = rolls;
  const thr = HAZARD_FAIL_THRESHOLD_11E;
  const units = dictOf(get(board, 'units', {}));
  const actorUnit = dictOf(get(units, actorUnitId, {}));
  const profile = getWeaponProfile(weaponId, board, tables) as Dict;
  // WP-M4b RITES OF THERMAL APPEASEMENT: +1 to hazard rolls (SMAbilitiesB.hazard_roll_modifier).
  const hazMod = gdIntOf(env.ctx.codex.sum('hazard_roll_modifier', env, actorUnit, str(get(profile, 'name', ''))));
  let ones = 0;
  for (const r of rolls) if (r + hazMod <= thr) ones++;
  result.ones_rolled = ones;
  const weaponName = get<any>(profile, 'name', weaponId);
  const unitName = str(get(dictOf(get(actorUnit, 'meta', {})), 'display_name', get(dictOf(get(actorUnit, 'meta', {})), 'name', actorUnitId)));
  const failBand = gdFormat('1-%d', [thr]);
  const failCountText = gdFormat('%d failed (%s)', [ones, failBand]);
  result.dice.push({
    context: 'hazardous_check', weapon_id: weaponId, weapon_name: weaponName, unit_id: actorUnitId, unit_name: unitName,
    owner: gdIntOf(get(actorUnit, 'owner', 0)), rolls, ones_rolled: ones, fail_threshold: thr, models_checked: modelsThatFired,
    triggered: ones > 0, message: gdFormat('Hazardous check for %s: rolled %s — %s', [weaponName, str(rolls), failCountText]),
  });
  if (ones === 0) {
    result.log_text = gdFormat('Hazardous check: %s safe (%s)', [weaponName, str(rolls)]);
    result.game_log_text = hazardGameLogLine(result.dice);
    return result;
  }
  result.hazardous_triggered = true;
  const models = arrOf(get(actorUnit, 'models', [])) as Dict[];
  const mwPerFail = isMonsterOrVehicle(actorUnit) ? 3 : 1;
  const totalMw = mwPerFail * ones;
  let idx = findHazardousAllocationTarget(models, board, tables);
  if (idx < 0) idx = findAllocationTargetModel(models);
  if (idx >= 0) {
    const tm = models[idx];
    const currentWounds = get<any>(tm, 'current_wounds', get(tm, 'wounds', 1));
    const fnp = getModelFnpVs(actorUnit, tm, false, true, env);
    let actualMw = totalMw;
    let fnpRolls: number[] = [];
    if (fnp > 0) {
      const fr = rollFeelNoPain(totalMw, fnp, rng, (l) => env.ctx.logger.debug(l));
      actualMw = fr.wounds_remaining;
      fnpRolls = fr.rolls;
    }
    const toApply = Math.min(actualMw, currentWounds);
    const newWounds = currentWounds - toApply;
    let casualties = 0;
    if (toApply > 0) {
      result.diffs.push({ op: 'set', path: gdFormat('units.%s.models.%d.current_wounds', [actorUnitId, idx]), value: newWounds });
      tm.current_wounds = newWounds;
    }
    if (newWounds <= 0) {
      result.diffs.push({ op: 'set', path: gdFormat('units.%s.models.%d.alive', [actorUnitId, idx]), value: false });
      tm.alive = false;
      casualties = 1;
    }
    const label = getModelDisplayLabel(tm, actorUnit);
    result.log_text = gdFormat('HAZARDOUS! %s: %s → %d mortal wounds to %s (%d wounds applied)', [weaponName, failCountText, totalMw, label, toApply]);
    result.dice.push({
      context: 'hazardous_damage', damage_type: 'mortal_wounds', unit_id: actorUnitId, unit_name: unitName, weapon_name: weaponName,
      model_label: label, mortal_wounds: totalMw, wounds_applied: toApply, casualties, fnp_rolls: fnpRolls, target_model_idx: idx,
      message: gdFormat('Hazardous: %d mortal wounds to %s', [totalMw, get(dictOf(get(actorUnit, 'meta', {})), 'name', actorUnitId)]),
    });
  } else {
    result.log_text = gdFormat('HAZARDOUS! %s: %s → no alive models to allocate to', [weaponName, failCountText]);
  }
  result.game_log_text = hazardGameLogLine(result.dice);
  return result;
}

/** RulesEngine.hazard_game_log_line: the Game Log line for one hazard check. */
export function hazardGameLogLine(hazDice: readonly unknown[]): string {
  let check: Dict | null = null;
  let damage: Dict | null = null;
  for (const d of hazDice) {
    if (!isDict(d)) continue;
    const ctx = str(get(d, 'context', ''));
    if (ctx === 'hazardous_check' && check === null) check = d;
    else if (ctx === 'hazardous_damage' && check !== null && damage === null) damage = d;
  }
  if (check === null) return '';
  const thr = gdIntOf(get(check, 'fail_threshold', 1));
  const band = thr <= 1 ? '1' : gdFormat('1-%d', [thr]);
  const rolled = arrOf(get(check, 'rolls', [])).map((r) => str(r)).join(', ');
  const unitName = str(get(check, 'unit_name', ''));
  const weapon = str(get(check, 'weapon_name', get(check, 'weapon_id', '')));
  const who = unitName !== '' ? gdFormat('%s (%s)', [unitName, weapon]) : weapon;
  const failed = gdIntOf(get(check, 'ones_rolled', 0));
  if (failed <= 0) return gdFormat('Hazardous: %s rolled %s — passed (fails on %s)', [who, rolled, band]);
  let line = gdFormat('Hazardous: %s rolled %s — %s (%s)', [who, rolled, failed === 1 ? 'failed' : gdFormat('%d failed', [failed]), band]);
  if (damage === null) return line + ': no model left to take the mortal wounds';
  const mw = gdIntOf(get(damage, 'mortal_wounds', 0));
  const applied = gdIntOf(get(damage, 'wounds_applied', mw));
  line += gdFormat(': %d mortal wound%s', [mw, mw === 1 ? '' : 's']);
  if (applied !== mw) line += gdFormat(' (%d wound%s lost)', [applied, applied === 1 ? '' : 's']);
  if (gdIntOf(get(damage, 'casualties', 0)) > 0) line += gdFormat(' — %s destroyed', [str(get(damage, 'model_label', '1 model'))]);
  return line;
}

export interface HazardRolls {
  rolls: number[];
  failures: number;
  mortal_wounds: number;
  per_model_mw: number;
}

/**
 * AttackSequence.hazard_rolls (06.03, scripts/rules/AttackSequence.gd:143):
 * `count` simultaneous D6 (one roll_d6 draw); roll + modifier <= 2 fails;
 * 1 mortal wound per failure, 3 when every alive model is MONSTER/VEHICLE
 * (unit keyword or model keyword). Used by desperate escape and disembark
 * hazards (item 2.7) and the emergency disembark (transport-destruction).
 */
export function hazardRolls(unit: Dict, count: number, rng: DiceRng, rollModifier = 0): HazardRolls {
  const out: HazardRolls = { rolls: [], failures: 0, mortal_wounds: 0, per_model_mw: 1 };
  if (count <= 0) return out;
  let allMv = true;
  let anyAlive = false;
  const unitKeywords = arrOf(get(dictOf(get(unit, 'meta', {})), 'keywords', []));
  const unitIsMv = unitKeywords.includes('MONSTER') || unitKeywords.includes('VEHICLE');
  for (const model of arrOf(get(unit, 'models', [])) as Dict[]) {
    if (!truthy(get(model, 'alive', true))) continue;
    anyAlive = true;
    const kw = arrOf(get(model, 'keywords', []));
    if (!(unitIsMv || kw.includes('MONSTER') || kw.includes('VEHICLE'))) {
      allMv = false;
      break;
    }
  }
  if (anyAlive && allMv) out.per_model_mw = 3;
  out.rolls = rng.rollD6(count);
  for (const r of out.rolls) if (r + rollModifier <= 2) out.failures++;
  out.mortal_wounds = out.failures * out.per_model_mw;
  return out;
}

// ---- GODOT DEFECT D-CAT-2 (fixed when played): the attacking unit's own weapons for every lookup inside (weapons/catalog.ts withWeaponOwner)
export function weaponHazardousByGrant(...a: Parameters<typeof weaponHazardousByGrantOwned>): ReturnType<typeof weaponHazardousByGrantOwned> {
  return withWeaponOwner(a[0], () => weaponHazardousByGrantOwned(...a));
}
export function weaponIsHazardousFor(...a: Parameters<typeof weaponIsHazardousForOwned>): ReturnType<typeof weaponIsHazardousForOwned> {
  return withWeaponOwner(a[0], () => weaponIsHazardousForOwned(...a));
}
export function resolveHazardousCheck(...a: Parameters<typeof resolveHazardousCheckOwned>): ReturnType<typeof resolveHazardousCheckOwned> {
  return withWeaponOwner(a[1], () => resolveHazardousCheckOwned(...a));
}
