// Weapon keyword helpers in RulesEngine.gd:11107-11410 (the 11e attack path
// reads them per weapon): [BLAST] (bonus / minimum attacks, display),
// [CLEAVE X], [IGNORES COVER], [TORRENT]. Profiles come from
// RulesEngine.get_weapon_profile (injected; session H ports it).
//
// Not here: _check_units_in_engagement_range, _is_target_in_friendly_engagement,
// validate_blast_targeting (RulesEngine.gd:11233-11330) need barricade-aware
// engagement range (rules/charge, item 2.2/2.7); attached_unit_alive_model_count
// needs the attached-unit helpers (session H, `attached`).

import { gdFormat, str } from '../compat/format.ts';
import { toInt } from '../compat/strings.ts';
import { intDiv } from '../compat/math.ts';
import { get, isEmpty, truthy } from '../effects/variant.ts';
import type { Dict } from '../effects/variant.ts';
import { godotDefectOn } from '../engine/defects.ts';
import { wholeRuleHas } from '../weapons/keywords.ts';
import type { WeaponDeps } from './deps.ts';

type ProfileDeps = Pick<WeaponDeps, 'getWeaponProfile'>;

function profileHas(weaponId: string, board: Dict, deps: ProfileDeps, needle: string, kwTest: (kw: string) => boolean): boolean {
  const profile = deps.getWeaponProfile(weaponId, board);
  if (isEmpty(profile)) return false;
  // GODOT DEFECT D-KW-1: substring tests; a game that plays it fixed compares whole rules / keywords.
  if (!godotDefectOn(board, 'D-KW-1')) return wholeRuleHas(get(profile, 'special_rules', ''), get(profile, 'keywords', []) as unknown[], needle);
  if ((get(profile, 'special_rules', '') as string).toLowerCase().includes(needle)) return true;
  for (const kw of get(profile, 'keywords', []) as string[]) if (kwTest(kw)) return true;
  return false;
}

/**
 * RulesEngine.is_blast_weapon: "blast" in special_rules (any case) or a BLAST keyword.
 * GODOT DEFECT (copied; fix after the Phase 4 freeze): a SUBSTRING test, so any
 * rules text containing "blast" ("blasting", a "Blastajet" name) counts; the same
 * holds for "torrent" (is_torrent_weapon) and "ignores cover" (has_ignores_cover).
 */
export function isBlastWeapon(weaponId: string, board: Dict, deps: ProfileDeps): boolean {
  return profileHas(weaponId, board, deps, 'blast', (kw) => kw.toUpperCase() === 'BLAST');
}

/** RulesEngine.count_alive_models */
export function countAliveModels(targetUnit: Dict): number {
  let n = 0;
  for (const m of get(targetUnit, 'models', []) as Dict[]) if (truthy(get(m, 'alive', true))) n++;
  return n;
}

/** RulesEngine.calculate_blast_bonus: +1 attack per 5 alive target models (rounded down). */
export function calculateBlastBonus(weaponId: string, targetUnit: Dict, board: Dict, deps: ProfileDeps): number {
  if (!isBlastWeapon(weaponId, board, deps)) return 0;
  return intDiv(countAliveModels(targetUnit), 5);
}

/**
 * RulesEngine.calculate_blast_minimum: at least 3 attacks against 6+ models.
 * GODOT DEFECT (suspected; copied for parity, fix after the Phase 4 freeze):
 * the "minimum 3 attacks vs 6+ models" is the 9th-edition [BLAST] rule; 10e/11e
 * [BLAST] only adds +1 attack per 5 models. Godot still applies it in the live
 * ranged paths (RulesEngine.gd:2279, 4485).
 */
export function calculateBlastMinimum(weaponId: string, baseAttacks: number, targetUnit: Dict, board: Dict, deps: ProfileDeps): number {
  if (!isBlastWeapon(weaponId, board, deps)) return baseAttacks;
  if (countAliveModels(targetUnit) >= 6 && baseAttacks < 3) return 3;
  return baseAttacks;
}

/** RulesEngine.get_cleave_value (11e 24.06): X of [CLEAVE X] from special_rules or a keyword (0 if absent). */
export function getCleaveValue(weaponId: string, board: Dict, deps: ProfileDeps): number {
  const profile = deps.getWeaponProfile(weaponId, board);
  if (isEmpty(profile)) return 0;
  const sources = [str(get(profile, 'special_rules', ''))];
  for (const kw of get(profile, 'keywords', []) as unknown[]) sources.push(str(kw));
  for (const s of sources) {
    const m = /cleave\s+(\d+)/i.exec(s);
    if (m) return toInt(m[1]);
  }
  return 0;
}

/** RulesEngine.get_blast_display (UI text). */
export function getBlastDisplay(weaponId: string, targetUnit: Dict, board: Dict, deps: ProfileDeps): string {
  if (!isBlastWeapon(weaponId, board, deps)) return '';
  const n = countAliveModels(targetUnit);
  const bonus = calculateBlastBonus(weaponId, targetUnit, board, deps);
  if (bonus > 0) return gdFormat('+%d (Blast: %d models)', [bonus, n]);
  if (n >= 6) return gdFormat('min 3 (Blast: %d models)', [n]);
  return gdFormat('(Blast: %d models)', [n]);
}

/** RulesEngine.has_ignores_cover: "ignores cover" in special_rules or in a keyword (any case). */
export function hasIgnoresCover(weaponId: string, board: Dict, deps: ProfileDeps): boolean {
  return profileHas(weaponId, board, deps, 'ignores cover', (kw) => kw.toLowerCase().includes('ignores cover'));
}

/** RulesEngine.is_torrent_weapon: "torrent" in special_rules or a TORRENT keyword. */
export function isTorrentWeapon(weaponId: string, board: Dict, deps: ProfileDeps): boolean {
  return profileHas(weaponId, board, deps, 'torrent', (kw) => kw.toUpperCase() === 'TORRENT');
}

/** RulesEngine.unit_has_torrent_weapons */
export function unitHasTorrentWeapons(unitId: string, board: Dict, deps: Pick<WeaponDeps, 'getWeaponProfile' | 'getUnitWeapons'>): boolean {
  const uw = deps.getUnitWeapons(unitId, board);
  for (const modelId of Object.keys(uw)) for (const w of uw[modelId]) if (isTorrentWeapon(w, board, deps)) return true;
  return false;
}

/** RulesEngine.get_unit_torrent_weapons: model id -> its torrent weapon ids (models without any are left out). */
export function getUnitTorrentWeapons(unitId: string, board: Dict, deps: Pick<WeaponDeps, 'getWeaponProfile' | 'getUnitWeapons'>): { [modelId: string]: string[] } {
  const out: { [modelId: string]: string[] } = {};
  const uw = deps.getUnitWeapons(unitId, board);
  for (const modelId of Object.keys(uw)) {
    const t = uw[modelId].filter((w) => isTorrentWeapon(w, board, deps));
    if (t.length > 0) out[modelId] = t;
  }
  return out;
}
