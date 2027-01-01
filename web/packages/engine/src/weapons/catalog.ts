// Weapon catalog (checklist 2.1, weapons/catalog): weapon ids, profiles and the
// per-model weapon lists. Sources: RulesEngine.gd:8647-8895 (get_unit_weapons,
// _generate_weapon_id, get_weapon_profile), :9066-9135 (one-shot bookkeeping),
// :15535-15609 (get_unit_melee_weapons). get_unit_weapons, _generate_weapon_id
// and the loadout stamping were ported by the data layer (src/data/loadout) and
// are re-exported here.
//
// No GameState fallback: Godot reads GameState.state when `board` is empty; the
// engine always passes the board (the state it is working on).
//
// Godot behaviour copied as-is (plan §10.3):
//   D-CAT-1  get_weapon_profile consults RulesEngine.WEAPON_PROFILES (legacy debug
//            table, `tables.legacy`) FIRST: its untyped ids (boltgun, slugga,
//            choppa, …) shadow real datasheet weapons with those ids.
//   D-CAT-2  Otherwise it returns the FIRST weapon of the FIRST unit (board
//            insertion order) whose typed id, legacy id or raw name matches: two
//            datasheets with same-named weapons share one profile. (JS objects put
//            integer-like keys first; no unit id is integer-like.)
//   D-CAT-3  A weapon that has a `keywords` array that is EMPTY gets the keywords
//            derived from special_rules appended IN PLACE (a query mutates the
//            board); the profile's `keywords` is that same array.
// GODOT DEFECT D-CAT-4 (copied; fix plan .llm/defect-fix-plan.md): variable attacks / damage ints via _parse_damage ("2D6+2" -> 262).
//   D-CAT-4  Integer `attacks`/`damage` of a variable stat use _parse_damage, so
//            "2D6+2" -> 262, "2D6" -> 26 (D-DICE-1). Rolling uses the *_raw string.
// GODOT DEFECT D-CAT-5 (copied; fix plan .llm/defect-fix-plan.md): unsigned AP "2" is +2 here, -2 in _parse_ap_value.
//   D-CAT-5  An AP string without '-' is taken as written ("2" -> +2), unlike
//            _parse_ap_value ("2" -> -2).
//   D-CAT-6  get_unit_melee_weapons keys models as "m<index>", not by model id.

import { isTrackedState, stateEpoch } from '../core/epoch.ts';
import { godotDefectOn } from '../engine/defects.ts';
import { str as gdStr } from '../compat/format.ts';
import { isValidInt, toInt } from '../compat/strings.ts';
import { stripEdges, toLower, toUpper } from '../data/godot-string.ts';
import { bool, get, has, isDict } from '../data/loadout/gd.ts';
import type { Dict } from '../data/loadout/gd.ts';
import { ensureLoadoutResolved, generateWeaponId, getUnitWeapons } from '../data/loadout/index.ts';
import type { LegacyWeaponTables, LoadoutContext } from '../data/loadout/index.ts';
import { fromWeapon, toDisplayString } from './ability-registry.ts';
import type { AbilityEntry } from './ability-registry.ts';
import { parseDamage } from './parse.ts';

export { generateWeaponId, getUnitWeapons, ensureLoadoutResolved };
export type { LegacyWeaponTables, LoadoutContext };

/** What get_weapon_profile reads besides the board: Godot's legacy WEAPON_PROFILES (src/data/generated/loadout-legacy-weapons.json). */
export interface WeaponTables {
  legacy?: LegacyWeaponTables;
}

/** A datasheet weapon profile as get_weapon_profile builds it (Godot key order). */
export interface WeaponProfile {
  name: unknown;
  type: unknown;
  range: number;
  attacks: number;
  attacks_raw: unknown;
  bs: number;
  ballistic_skill: unknown;
  ws: number;
  weapon_skill: unknown;
  strength: number;
  ap: number;
  damage: number;
  damage_raw: unknown;
  special_rules: unknown;
  keywords: unknown[];
  abilities: AbilityEntry[];
}

/** A profile: datasheet-built, a legacy table copy (its own keys), or {} when not found. */
export type AnyWeaponProfile = WeaponProfile | Dict;

const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});
const unitsOf = (board: Dict): Dict => dictOr(get(board, 'units', {}));

/** int(s) if s is a valid int string, else `dflt` (the `x if (x != null and x.is_valid_int()) else d` pattern). */
const intOr = (s: unknown, dflt: number): number => (typeof s === 'string' && isValidInt(s) ? toInt(s) : dflt);

/** -0 -> 0 (GDScript ints have no negative zero). */
const noNegZero = (n: number): number => (n === 0 ? 0 : n);

function averageOf(s: unknown, fixed = false): number {
  const parsed = (fixed ? diceRangeOf(s) : null) ?? parseDamage(s as string);
  return Math.trunc(Math.ceil((parsed.min + parsed.max) / 2.0));
}

/**
 * Fixed D-CAT-4 (01.05: "2D6+2" is two D6 plus 2): the range of an "[N]D3/D6[+K]" stat (N 1 when left out), e.g.
 * "2D6+2" -> 4..14, "2D3" -> 2..6, "3D6+3" -> 6..21; null for anything else (_parse_damage then reads it as before).
 */
function diceRangeOf(s: unknown): { min: number; max: number } | null {
  if (typeof s !== 'string') return null;
  const m = /^\s*(\d*)\s*D\s*(3|6)\s*(?:\+\s*(\d+))?\s*$/i.exec(s);
  if (m === null) return null;
  const n = m[1] === '' ? 1 : Number(m[1]);
  const sides = Number(m[2]);
  const bonus = m[3] === undefined ? 0 : Number(m[3]);
  if (n <= 0) return null;
  return { min: n + bonus, max: n * sides + bonus };
}

/**
 * How a profile is built (the fixes this game plays; plan §5): D-CAT-3 a fresh keywords array, D-CAT-4 variable
 * attacks / damage averaged from the real dice range, D-CAT-5 an unsigned AP read as a worsening (negative).
 */
interface ProfileBuild { freshKeywords: boolean; diceAverage: boolean; unsignedApNegative: boolean }
const FAITHFUL_BUILD: ProfileBuild = { freshKeywords: false, diceAverage: false, unsignedApNegative: false };

/**
 * Perf (not in Godot): profileFromWeapon's answer per weapon dict, kept with the exact values the
 * build read (every field, the structured abilities and the keywords as JSON), and reused only while
 * they are all unchanged; each call still returns a fresh profile (abilities deep-copied, a fresh
 * keywords array unless the weapon has its own, which the build returns as is). Not kept when the
 * build appended to the weapon's own keywords (D-CAT-3): the next build reads them.
 */
interface ProfileMemo { sig: unknown[]; profile: WeaponProfile; ownKeywords: boolean }
const PROFILE_MEMO = new WeakMap<object, ProfileMemo>();
const PROFILE_FIELDS = ['name', 'type', 'range', 'attacks', 'ballistic_skill', 'weapon_skill', 'strength', 'ap', 'damage', 'special_rules'] as const;

function profileSig(weapon: Dict): unknown[] {
  const sig: unknown[] = [];
  for (const f of PROFILE_FIELDS) sig.push(has(weapon, f) ? weapon[f] : undefined, has(weapon, f));
  const ab = has(weapon, 'abilities') ? weapon.abilities : undefined;
  sig.push(ab === undefined ? undefined : JSON.stringify(ab));
  const kw = has(weapon, 'keywords') ? weapon.keywords : undefined;
  sig.push(kw, kw === undefined ? undefined : JSON.stringify(kw));
  return sig;
}

function sameSig(a: unknown[], b: unknown[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && !(Number.isNaN(a[i]) && Number.isNaN(b[i]))) return false;
  return true;
}

function copyAbilities(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(copyAbilities);
  if (isDict(v)) {
    const o: Dict = {};
    for (const k of Object.keys(v)) o[k] = copyAbilities(v[k]);
    return o;
  }
  return v;
}

function profileFromWeapon(weapon: Dict, build: ProfileBuild = FAITHFUL_BUILD): WeaponProfile {
  if (weapon === null || typeof weapon !== 'object') return profileFromWeaponUncached(weapon, build);
  const sig = profileSig(weapon);
  const kwBefore = sig[sig.length - 1];
  sig.push(build.freshKeywords, build.diceAverage, build.unsignedApNegative);
  const hit = PROFILE_MEMO.get(weapon);
  if (hit !== undefined && sameSig(hit.sig, sig)) {
    const p = hit.profile;
    return { ...p, keywords: hit.ownKeywords ? (weapon.keywords as unknown[]) : [...p.keywords], abilities: copyAbilities(p.abilities) as AbilityEntry[] };
  }
  const profile = profileFromWeaponUncached(weapon, build);
  const ownKeywords = has(weapon, 'keywords') && profile.keywords === weapon.keywords;
  // The build appended to the weapon's own keywords: the next one reads them (no memo now).
  if (ownKeywords && JSON.stringify(weapon.keywords) !== kwBefore) {
    PROFILE_MEMO.delete(weapon);
    return profile;
  }
  PROFILE_MEMO.set(weapon, { sig, profile: { ...profile, keywords: ownKeywords ? profile.keywords : [...profile.keywords], abilities: copyAbilities(profile.abilities) as AbilityEntry[] }, ownKeywords });
  return profile;
}

function profileFromWeaponUncached(weapon: Dict, build: ProfileBuild = FAITHFUL_BUILD): WeaponProfile {
  const freshKeywords = build.freshKeywords;
  const weaponName = get<unknown>(weapon, 'name', '');
  const weaponRange = get<unknown>(weapon, 'range', '0');
  const rangeValue = weaponRange === 'Melee' ? 0 : intOr(weaponRange, 0);

  const attacksStr = get<unknown>(weapon, 'attacks', '1');
  let attacksValue = 1;
  if (attacksStr !== null && typeof attacksStr === 'string' && isValidInt(attacksStr)) attacksValue = toInt(attacksStr);
  // GODOT DEFECT D-CAT-4: _parse_damage reads "2D6+2" as 262; fixed, the average of the real range (9)
  else if (attacksStr !== null) attacksValue = averageOf(attacksStr, build.diceAverage);

  const bsStr = get<unknown>(weapon, 'ballistic_skill', '4');
  const wsStr = get<unknown>(weapon, 'weapon_skill', '4');
  const strengthStr = get<unknown>(weapon, 'strength', '3');

  const apStr = get<unknown>(weapon, 'ap', '0') as string;
  let apValue: number;
  if (apStr.startsWith('-')) {
    const n = apStr.substring(1);
    apValue = isValidInt(n) ? noNegZero(-toInt(n)) : 0;
  } else if (build.unsignedApNegative && isValidInt(apStr) && toInt(apStr) > 0) {
    // Fixed D-CAT-5 (02.04 / 05.04: AP worsens the save): an unsigned "2" is -2, as _parse_ap_value reads it
    apValue = -toInt(apStr);
  } else {
    // GODOT DEFECT D-CAT-5: an unsigned AP is taken as written ("2" -> +2)
    apValue = intOr(apStr, 0);
  }

  const damageStr = get<unknown>(weapon, 'damage', '1');
  let damageValue = 1;
  if (damageStr !== null && typeof damageStr === 'string' && isValidInt(damageStr)) damageValue = toInt(damageStr);
  // GODOT DEFECT D-CAT-4: as attacks ("2D6" -> 26); fixed, the average of the real range
  else if (damageStr !== null) damageValue = averageOf(damageStr, build.diceAverage);

  let specialRules = get<unknown>(weapon, 'special_rules', '');
  const abilities = fromWeapon(weapon);
  const rawAbilities = get<unknown>(weapon, 'abilities', []);
  if (Array.isArray(rawAbilities) && rawAbilities.length > 0) specialRules = toDisplayString(abilities);
  // GODOT DEFECT D-CAT-3 (copied; fix plan .llm/defect-fix-plan.md): a query appends keywords into the weapon's own empty keywords array.
  // D-CAT-3: the weapon's own array when it has one (appended to in place). Fixed (freshKeywords): a new array,
  // so a query never writes into the board.
  const own = get<unknown[]>(weapon, 'keywords', []);
  const keywords = freshKeywords && own.length === 0 ? [] : own;
  if (keywords.length === 0 && specialRules !== '') {
    for (const part of (specialRules as string).split(',')) {
      const keyword = toUpper(stripEdges(part));
      const spacePos = keyword.indexOf(' ');
      if (spacePos > 0) {
        const base = keyword.substring(0, spacePos);
        keywords.push(['PISTOL', 'ASSAULT', 'HEAVY', 'RAPID', 'TORRENT', 'BLAST'].includes(base) ? base : keyword);
      } else {
        keywords.push(keyword);
      }
    }
  }
  return {
    name: weaponName,
    type: get(weapon, 'type', ''),
    range: rangeValue,
    attacks: attacksValue,
    attacks_raw: attacksStr,
    bs: intOr(bsStr, 4),
    ballistic_skill: bsStr,
    ws: intOr(wsStr, 4),
    weapon_skill: wsStr,
    strength: intOr(strengthStr, 3),
    ap: apValue,
    damage: damageValue,
    damage_raw: damageStr,
    special_rules: specialRules,
    keywords,
    abilities,
  };
}

/**
 * RulesEngine.get_weapon_profile(weapon_id, board) (RulesEngine.gd:8760):
 * "__fd<i>" aliases resolve to the base id; then the legacy table (D-CAT-1);
 * then the first matching datasheet weapon on the board (D-CAT-2); else {}.
 */
// GODOT DEFECT D-CAT-1 (copied; fix plan .llm/defect-fix-plan.md): legacy WEAPON_PROFILES ids shadow datasheet weapons of the same id.
export function getWeaponProfile(weaponId: string, board: Dict, tables: WeaponTables = {}, unitId = ''): AnyWeaponProfile {
  const fd = weaponId.indexOf('__fd');
  if (fd > 0) return getWeaponProfile(weaponId.substring(0, fd), board, tables, unitId);
  // GODOT DEFECT LEADER-WEAPON fixed: "<character>~<id>" (data/loadout getUnitWeapons) is that character's own weapon
  const tie = weaponId.indexOf('~');
  if (tie > 0) return getWeaponProfile(weaponId.substring(tie + 1), board, tables, weaponId.substring(0, tie));
  const legacy = tables.legacy?.WEAPON_PROFILES;
  // Fixed D-CAT-1 (02.04: a unit's weapons are its datasheet's): the board's datasheet weapon first, the
  // legacy table only for an id no datasheet on the board has. GODOT DEFECT D-CAT-1 keeps the table first.
  if (legacy && has(legacy, weaponId) && (godotDefectOn(board, 'D-CAT-1') || boardWeaponFor(weaponId, board) === null)) {
    const profile: Dict = { ...legacy[weaponId] };
    if (!has(profile, 'attacks_raw')) profile.attacks_raw = gdStr(get(profile, 'attacks', 1));
    if (!has(profile, 'damage_raw')) profile.damage_raw = gdStr(get(profile, 'damage', 1));
    if (!has(profile, 'abilities')) profile.abilities = fromWeapon(profile);
    return profile;
  }
  // Fixed D-CAT-2 (02.04: each datasheet's weapons are its own): the attacking unit's own weapon (then its
  // attached characters'), so same-named weapons on other datasheets do not lend it their profile.
  // GODOT DEFECT D-CAT-2: the first matching weapon of the first unit on the board, whoever attacks.
  const owner = unitId !== '' ? unitId : weaponOwner;
  const own = owner !== '' && !godotDefectOn(board, 'D-CAT-2') ? unitWeaponFor(weaponId, board, owner) : null;
  const found = own ?? boardWeaponFor(weaponId, board);
  // GODOT DEFECT D-CAT-3: Godot appends the derived keywords into the weapon's own empty array (a write by a query).
  // GODOT DEFECT D-CAT-4 / GODOT DEFECT D-CAT-5 (copied; fix plan .llm/defect-fix-plan.md): Godot averages 'D6+N' as N and reads an unsigned AP '2' as +2.
  return found === null ? {} : profileFromWeapon(found, { freshKeywords: !godotDefectOn(board, 'D-CAT-3'), diceAverage: !godotDefectOn(board, 'D-CAT-4'), unsignedApNegative: !godotDefectOn(board, 'D-CAT-5') });
}

/**
 * The first datasheet weapon on the board whose id / name matches (D-CAT-2), or null.
 * Kept per weapon id for TRACKED states and their epoch (core/epoch.ts): the scan reads
 * only the units' meta.weapons, and any applied batch starts afresh. The profile is still
 * built per call (a fresh dict, as before).
 */
const boardWeaponMemo = new WeakMap<object, { epoch: number; byId: Map<string, Dict | null> }>();

// GODOT DEFECT D-CAT-2 (copied; fix plan .llm/defect-fix-plan.md): the first matching weapon of the first unit on the board wins (same-named weapons collide).
function boardWeaponFor(weaponId: string, board: Dict): Dict | null {
  let byId: Map<string, Dict | null> | null = null;
  if (isTrackedState(board)) {
    const epoch = stateEpoch(board);
    let m = boardWeaponMemo.get(board);
    if (m === undefined || m.epoch !== epoch) {
      m = { epoch, byId: new Map() };
      boardWeaponMemo.set(board, m);
    }
    byId = m.byId;
    const hit = byId.get(weaponId);
    if (hit !== undefined) return hit;
  }
  let found: Dict | null = null;
  const units = unitsOf(board);
  scan: for (const unitId of Object.keys(units)) {
    const weapons = get<unknown[]>(dictOr(get(units[unitId], 'meta', {})), 'weapons', []);
    for (const w of weapons) {
      const weapon = w as Dict;
      const weaponName = get<string>(weapon, 'name', '');
      const wType = get<string>(weapon, 'type', '');
      const ids = weaponIdsOf(weapon, weaponName, wType);
      if (ids.typed === weaponId || ids.bare === weaponId || weaponName === weaponId) {
        found = weapon;
        break scan;
      }
    }
  }
  if (byId !== null) byId.set(weaponId, found);
  return found;
}

/**
 * The unit whose weapons are being used (D-CAT-2): set for the length of an attack / a targeting / a validation by
 * withWeaponOwner, so every weapon lookup inside it (the keyword predicates included) reads that unit's own datasheet
 * when the fix is played. '' outside any. Synchronous code only (restored in a finally).
 */
let weaponOwner = '';

/** Run `fn` with `unitId`'s weapons the ones looked up (D-CAT-2 fixed; Godot-faithful games ignore it). */
export function withWeaponOwner<T>(unitId: string, fn: () => T): T {
  if (unitId === '' || unitId === weaponOwner) return fn();
  const prev = weaponOwner;
  weaponOwner = unitId;
  try {
    return fn();
  } finally {
    weaponOwner = prev;
  }
}

/** The owner a lookup on `board` answers for now: '' when Godot-faithful (D-CAT-2) or outside withWeaponOwner (a cache key part). */
export function weaponOwnerKey(board: Dict): string {
  // GODOT DEFECT D-CAT-2 (copied; fix plan .llm/defect-fix-plan.md): faithful lookups ignore the owner, so the cache key drops it.
  return weaponOwner !== '' && !godotDefectOn(board, 'D-CAT-2') ? weaponOwner : '';
}

/**
 * Fixed D-CAT-2: the weapon of `unitId` (else of a CHARACTER attached to it: an attached unit attacks as one) whose
 * id / name matches, or null.
 */
function unitWeaponFor(weaponId: string, board: Dict, unitId: string): Dict | null {
  const units = unitsOf(board);
  const unit = units[unitId];
  if (unit === undefined || unit === null || typeof unit !== 'object') return null;
  const order = [unitId];
  const ad = dictOr(get(unit, 'attachment_data', {}));
  for (const c of get<unknown[]>(ad, 'attached_characters', [])) if (typeof c === 'string' && !order.includes(c)) order.push(c);
  for (const uid of order) {
    for (const w of get<unknown[]>(dictOr(get(units[uid], 'meta', {})), 'weapons', [])) {
      const weapon = w as Dict;
      const weaponName = get<string>(weapon, 'name', '');
      const ids = weaponIdsOf(weapon, weaponName, get<string>(weapon, 'type', ''));
      if (ids.typed === weaponId || ids.bare === weaponId || weaponName === weaponId) return weapon;
    }
  }
  return null;
}

/**
 * Perf (not in Godot): a weapon dict's two generated ids, kept per dict and re-made whenever its
 * name or type differs from the one they were made from (so an in-place rename is seen).
 */
interface WeaponIds { name: string; type: string; typed: string; bare: string }
const weaponIdsMemo = new WeakMap<object, WeaponIds>();
function weaponIdsOf(weapon: Dict, name: string, type: string): WeaponIds {
  if (weapon === null || typeof weapon !== 'object') return { name, type, typed: generateWeaponId(name, type), bare: generateWeaponId(name) };
  const hit = weaponIdsMemo.get(weapon);
  if (hit !== undefined && hit.name === name && hit.type === type) return hit;
  const ids = { name, type, typed: generateWeaponId(name, type), bare: generateWeaponId(name) };
  weaponIdsMemo.set(weapon, ids);
  return ids;
}

/** True for get_weapon_profile's "not found" result ({}). */
export function isEmptyProfile(p: AnyWeaponProfile): boolean {
  return Object.keys(p).length === 0;
}

/**
 * RulesEngine.get_unit_melee_weapons(unit_id, board) (RulesEngine.gd:15535):
 * "m<index>" -> melee weapon NAMES (D-CAT-6) for alive models; resolved
 * melee_loadout first, then the model profile's list, else every melee weapon;
 * enhancement-granted melee weapons are always added. Resolves loadouts in place.
 */
export function getUnitMeleeWeapons(unitId: string, board: Dict, ctx: LoadoutContext): { [modelKey: string]: unknown[] } {
  const out: { [modelKey: string]: unknown[] } = {};
  const unit = dictOr(get(unitsOf(board), unitId, {}));
  if (Object.keys(unit).length === 0) return out;
  ensureLoadoutResolved(unit, ctx);
  const models = get<unknown[]>(unit, 'models', []);
  const meta = dictOr(get(unit, 'meta', {}));
  const weaponsData = get<unknown[]>(meta, 'weapons', []) as Dict[];
  const modelProfiles = dictOr(get(meta, 'model_profiles', {}));
  const isMelee = (w: Dict): boolean => toLower(get<string>(w, 'type', '')) === 'melee';

  const allMelee: unknown[] = [];
  for (const w of weaponsData) {
    if (!isMelee(w)) continue;
    const wname = get<unknown>(w, 'name', 'Unknown Weapon');
    if (!allMelee.includes(wname)) allMelee.push(wname);
  }
  for (let i = 0; i < models.length; i++) {
    const model = models[i] as Dict;
    if (!bool(get(model, 'alive', true))) continue;
    let modelWeapons: unknown[] = [];
    const resolved = get<unknown>(model, 'melee_loadout', null);
    const modelType = get<unknown>(model, 'model_type', '');
    if (Array.isArray(resolved)) {
      for (const w of weaponsData) {
        if (isMelee(w) && resolved.includes(get(w, 'name', ''))) {
          const wname = get<unknown>(w, 'name', 'Unknown Weapon');
          if (!modelWeapons.includes(wname)) modelWeapons.push(wname);
        }
      }
    } else if (Object.keys(modelProfiles).length > 0 && modelType !== '' && typeof modelType === 'string' && has(modelProfiles, modelType)) {
      const names = get<unknown[]>(dictOr(modelProfiles[modelType]), 'weapons', []);
      for (const w of weaponsData) {
        if (isMelee(w) && names.includes(get(w, 'name', ''))) {
          const wname = get<unknown>(w, 'name', 'Unknown Weapon');
          if (!modelWeapons.includes(wname)) modelWeapons.push(wname);
        }
      }
    } else {
      modelWeapons = allMelee.slice();
    }
    for (const w of weaponsData) {
      if (isMelee(w) && gdStr(get(w, 'granted_by', '')) !== '') {
        const gname = get<unknown>(w, 'name', 'Unknown Weapon');
        if (!modelWeapons.includes(gname)) modelWeapons.push(gname);
      }
    }
    if (modelWeapons.length > 0) out[`m${i}`] = modelWeapons;
  }
  return out;
}

// ---------------------------------------------------------------- one shot (T4-2)

const oneShotFired = (unit: Dict): Dict => dictOr(get(dictOr(get(unit, 'flags', {})), 'one_shot_fired', {}));

/** RulesEngine.has_fired_one_shot */
export function hasFiredOneShot(unit: Dict, modelId: string, weaponId: string): boolean {
  return get<unknown[]>(oneShotFired(unit), modelId, []).includes(weaponId);
}

function deepDup<T>(v: T): T {
  if (Array.isArray(v)) return v.map(deepDup) as T;
  if (isDict(v)) {
    const o: Dict = {};
    for (const k of Object.keys(v)) o[k] = deepDup(v[k]);
    return o as T;
  }
  return v;
}

/** RulesEngine.mark_one_shot_fired_diffs: a `set` of units.<id>.flags.one_shot_fired with this weapon added (none if already there). */
export function markOneShotFiredDiffs(unitId: string, unit: Dict, modelId: string, weaponId: string): { op: string; path: string; value: Dict }[] {
  const fired = oneShotFired(unit);
  if (!has(fired, modelId)) {
    const next = deepDup(fired);
    next[modelId] = [weaponId];
    return [{ op: 'set', path: `units.${unitId}.flags.one_shot_fired`, value: next }];
  }
  const existing = (fired[modelId] as unknown[]).slice();
  if (existing.includes(weaponId)) return [];
  existing.push(weaponId);
  const next = deepDup(fired);
  next[modelId] = existing;
  return [{ op: 'set', path: `units.${unitId}.flags.one_shot_fired`, value: next }];
}

/** RulesEngine.filter_fired_one_shot_weapons: drop one-shot weapons a model has already fired. */
export function filterFiredOneShotWeapons(
  unitId: string,
  unitWeapons: { [modelId: string]: string[] },
  board: Dict,
  tables: WeaponTables = {},
): { [modelId: string]: string[] } {
  const unit = dictOr(get(unitsOf(board), unitId, {}));
  if (Object.keys(unit).length === 0) return unitWeapons;
  const out: { [modelId: string]: string[] } = {};
  for (const modelId of Object.keys(unitWeapons)) {
    out[modelId] = unitWeapons[modelId].filter((w) => !(isOneShotProfile(getWeaponProfile(w, board, tables)) && hasFiredOneShot(unit, modelId, w)));
  }
  return out;
}

/** The one-shot test on a profile (RulesEngine.is_one_shot_weapon after the lookup). */
export function isOneShotProfile(profile: AnyWeaponProfile): boolean {
  if (isEmptyProfile(profile)) return false;
  if (toLower(get<string>(profile, 'special_rules', '')).includes('one shot')) return true;
  for (const kw of get<unknown[]>(profile, 'keywords', [])) if (toUpper(kw as string) === 'ONE SHOT') return true;
  return false;
}
