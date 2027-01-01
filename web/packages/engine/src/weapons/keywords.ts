// Weapon keyword predicates (checklist 2.1, weapons/keywords).
// Sources: RulesEngine.gd:8885-9623 (pistol … precision, hunter, one shot,
// lance, extra attacks, melta, BGNT unit checks, rapid fire, keyword scope
// 24.01, lethal / sustained / devastating / twin-linked / precision),
// :9768-9827 (anti-X parsing, unit_has_keyword), :11044-11086 (conversion),
// :11135-11214 (blast, cleave, alive-model counts), :11336-11431 (ignores
// cover, torrent, hazardous).
//
// Every predicate looks the weapon up with get_weapon_profile (src/weapons/catalog.ts:
// legacy table first, then the first matching datasheet weapon) and then tests
// the profile's `special_rules` string (substring, lower case) and `keywords`.
// The substring tests are Godot's: "lance" also matches "balance" etc.
//
// Signature convention: Godot's (weapon_id, board[, target_unit]) followed by
// `tables` (the legacy WEAPON_PROFILES, which Godot consults first). Unit-level
// helpers walk get_unit_weapons and need the LoadoutContext (resolver + legacy).
// No GameState fallback (the board is always given).
//
// Not here: big_guns_never_tire_penalty_applies, validate_blast_targeting,
// get_critical_hit_threshold (engagement / distance geometry: checklist 2.2),
// the hazardous roll (2.4), the faction helpers (codex, Phase 3).

import { str as gdStr } from '../compat/format.ts';
import { toInt } from '../compat/strings.ts';
import { intDiv } from '../compat/math.ts';
import { stripEdges, toLower, toUpper } from '../data/godot-string.ts';
import { bool, get, isDict } from '../data/loadout/gd.ts';
import type { Dict } from '../data/loadout/gd.ts';
import { WS } from '../data/army/godot.ts';
import { getUnitWeapons } from '../data/loadout/index.ts';
import type { LoadoutContext } from '../data/loadout/index.ts';
import { fromWeapon } from './ability-registry.ts';
import { godotDefectOn } from '../engine/defects.ts';
import { getWeaponProfile, isEmptyProfile, isOneShotProfile } from './catalog.ts';
import type { AnyWeaponProfile, WeaponTables } from './catalog.ts';
import type { SustainedData } from '../rules/dice.ts';

const S = WS; // PCRE2 \s
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

const specialRulesLower = (p: AnyWeaponProfile): string => toLower(get<string>(p, 'special_rules', ''));
const keywordsOf = (p: AnyWeaponProfile): string[] => get<string[]>(p, 'keywords', []);

/**
 * special_rules contains `needle` (lower case), or a keyword satisfies `kwTest`.
 * GODOT DEFECT D-KW-1: a SUBSTRING test ("blasting", "balance" match "blast", "lance"). A game that plays it
 * fixed compares whole rules: special_rules split on ',' / ';' (brackets dropped) and the keywords, each equal
 * to `needle` (02.05 keywords / 24 weapon abilities are named, not substrings).
 */
function profileHas(p: AnyWeaponProfile, needle: string, kwTest: (kw: string) => boolean, board: Dict): boolean {
  if (isEmptyProfile(p)) return false;
  if (!godotDefectOn(board, 'D-KW-1')) return wholeRuleHas(get<string>(p, 'special_rules', ''), keywordsOf(p), needle);
  if (specialRulesLower(p).includes(needle)) return true;
  for (const kw of keywordsOf(p)) if (kwTest(kw)) return true;
  return false;
}

/** Fixed D-KW-1: a whole special rule or keyword equal to `needle` (lower case; "[BLAST]" reads as "blast"). */
export function wholeRuleHas(specialRules: unknown, keywords: readonly unknown[], needle: string): boolean {
  const norm = (t: unknown): string => toLower(stripEdges(String(t ?? ''))).replace(/^\[/, '').replace(/\]$/, '');
  for (const part of String(specialRules ?? '').split(/[,;]/)) if (norm(part) === needle) return true;
  for (const kw of keywords) if (norm(kw) === needle) return true;
  return false;
}

/** Keyword-only test (pistol, assault, heavy: no special_rules check). */
function keywordIs(p: AnyWeaponProfile, upper: string): boolean {
  if (isEmptyProfile(p)) return false;
  for (const kw of keywordsOf(p)) if (toUpper(kw) === upper) return true;
  return false;
}

export function isPistolWeapon(weaponId: string, board: Dict, tables: WeaponTables = {}): boolean {
  return isPistolProfile(getWeaponProfile(weaponId, board, tables));
}

/** isPistolWeapon on a profile already built (perf, not in Godot: the caller's getWeaponProfile with the same tables). */
export function isPistolProfile(p: AnyWeaponProfile): boolean {
  return keywordIs(p, 'PISTOL');
}

export function isAssaultWeapon(weaponId: string, board: Dict, tables: WeaponTables = {}): boolean {
  return keywordIs(getWeaponProfile(weaponId, board, tables), 'ASSAULT');
}

export function isHeavyWeapon(weaponId: string, board: Dict, tables: WeaponTables = {}): boolean {
  return keywordIs(getWeaponProfile(weaponId, board, tables), 'HEAVY');
}

export function isOneShotWeapon(weaponId: string, board: Dict, tables: WeaponTables = {}): boolean {
  return isOneShotProfile(getWeaponProfile(weaponId, board, tables));
}

export function isLanceWeapon(weaponId: string, board: Dict, tables: WeaponTables = {}): boolean {
  return profileHas(getWeaponProfile(weaponId, board, tables), 'lance', (kw) => toUpper(kw) === 'LANCE', board);
}

export function hasExtraAttacks(weaponId: string, board: Dict, tables: WeaponTables = {}, unitId = ''): boolean {
  return profileHas(getWeaponProfile(weaponId, board, tables, unitId), 'extra attacks', (kw) => toLower(kw).includes('extra attacks'), board);
}

/** RulesEngine.weapon_data_has_extra_attacks: the same test on a raw weapon dict. */
export function weaponDataHasExtraAttacks(weaponData: Dict): boolean {
  if (toLower(get<string>(weaponData, 'special_rules', '')).includes('extra attacks')) return true;
  for (const kw of get<string[]>(weaponData, 'keywords', [])) if (toLower(kw).includes('extra attacks')) return true;
  return false;
}

// GODOT DEFECT D-KW-1 (copied; fix plan .llm/defect-fix-plan.md): keyword predicates are substring tests on special_rules (also #3).
export function isBlastWeapon(weaponId: string, board: Dict, tables: WeaponTables = {}): boolean {
  return profileHas(getWeaponProfile(weaponId, board, tables), 'blast', (kw) => toUpper(kw) === 'BLAST', board);
}

export function hasIgnoresCover(weaponId: string, board: Dict, tables: WeaponTables = {}): boolean {
  return profileHas(getWeaponProfile(weaponId, board, tables), 'ignores cover', (kw) => toLower(kw).includes('ignores cover'), board);
}

export function isTorrentWeapon(weaponId: string, board: Dict, tables: WeaponTables = {}): boolean {
  return profileHas(getWeaponProfile(weaponId, board, tables), 'torrent', (kw) => toUpper(kw) === 'TORRENT', board);
}

export function isHazardousWeapon(weaponId: string, board: Dict, tables: WeaponTables = {}): boolean {
  return profileHas(getWeaponProfile(weaponId, board, tables), 'hazardous', (kw) => toUpper(kw) === 'HAZARDOUS', board);
}

export function hasPrecision(weaponId: string, board: Dict, tables: WeaponTables = {}): boolean {
  return profileHas(getWeaponProfile(weaponId, board, tables), 'precision', (kw) => toLower(kw) === 'precision', board);
}

// ---------------------------------------------------------------- X-valued keywords

/** First match of `rx` in special_rules (lower), then in each keyword (lower); group 1 to_int, else 0. */
function firstNumber(p: AnyWeaponProfile, rx: RegExp): number {
  if (isEmptyProfile(p)) return 0;
  let m = rx.exec(specialRulesLower(p));
  if (m) return toInt(m[1]);
  for (const kw of keywordsOf(p)) {
    m = rx.exec(toLower(kw));
    if (m) return toInt(m[1]);
  }
  return 0;
}

const RX_MELTA = new RegExp(`melta${S}*([0-9]+)`);
const RX_RAPID = new RegExp(`rapid${S}*fire${S}*([0-9]+)`);
const RX_CONVERSION = new RegExp(`conversion${S}+([0-9]+)\\+?`);
const RX_CLEAVE = new RegExp(`cleave${S}+([0-9]+)`, 'i');

/** RulesEngine.get_melta_value: X of [MELTA X], else 0. */
export function getMeltaValue(weaponId: string, board: Dict, tables: WeaponTables = {}): number {
  return firstNumber(getWeaponProfile(weaponId, board, tables), RX_MELTA);
}

export function isMeltaWeapon(weaponId: string, board: Dict, tables: WeaponTables = {}): boolean {
  return getMeltaValue(weaponId, board, tables) > 0;
}

/** RulesEngine.get_rapid_fire_value: X of [RAPID FIRE X], else 0. */
export function getRapidFireValue(weaponId: string, board: Dict, tables: WeaponTables = {}): number {
  return firstNumber(getWeaponProfile(weaponId, board, tables), RX_RAPID);
}

export function isRapidFireWeapon(weaponId: string, board: Dict, tables: WeaponTables = {}): boolean {
  return getRapidFireValue(weaponId, board, tables) > 0;
}

/** RulesEngine._parse_conversion_from_string: "conversion X+" -> X, else 0. */
export function parseConversionFromString(text: string): number {
  const m = RX_CONVERSION.exec(text);
  return m ? toInt(m[1]) : 0;
}

/** RulesEngine.get_conversion_threshold: X of [CONVERSION X+], else 0. */
export function getConversionThreshold(weaponId: string, board: Dict, tables: WeaponTables = {}): number {
  return conversionThresholdOfProfile(getWeaponProfile(weaponId, board, tables));
}

/**
 * The body of get_conversion_threshold on a resolved profile (special_rules,
 * then each keyword). rules/thresholds.ts calls it with a deps-resolved profile.
 */
export function conversionThresholdOfProfile(p: AnyWeaponProfile): number {
  if (isEmptyProfile(p)) return 0;
  const r = parseConversionFromString(specialRulesLower(p));
  if (r > 0) return r;
  for (const kw of keywordsOf(p)) {
    const k = parseConversionFromString(toLower(kw));
    if (k > 0) return k;
  }
  return 0;
}

export function hasConversion(weaponId: string, board: Dict, tables: WeaponTables = {}): boolean {
  return getConversionThreshold(weaponId, board, tables) > 0;
}

/** RulesEngine.get_cleave_value (24.06): X of [CLEAVE X] (case-insensitive), else 0. */
export function getCleaveValue(weaponId: string, board: Dict, tables: WeaponTables = {}): number {
  const p = getWeaponProfile(weaponId, board, tables);
  if (isEmptyProfile(p)) return 0;
  const sources = [gdStr(get(p, 'special_rules', ''))];
  for (const kw of keywordsOf(p)) sources.push(gdStr(kw));
  for (const s of sources) {
    const m = RX_CLEAVE.exec(s);
    if (m) return toInt(m[1]);
  }
  return 0;
}

// ---------------------------------------------------------------- anti-X (24.07)

export interface AntiKeyword {
  keyword: string;
  negated?: string[];
  threshold: number;
}

const RX_ANTI = new RegExp(`anti-(\\w+)${S}+([0-9]+)\\+?`, 'g');
const RX_ANTI_NON = new RegExp(`anti-non-([a-z/ \\-]+?)${S}+([0-9]+)\\+?`, 'g');

/** RulesEngine._parse_anti_keywords_from_string: every "anti-X N+" and "anti-non-X/Y N+". */
export function parseAntiKeywordsFromString(text: string): AntiKeyword[] {
  const out: AntiKeyword[] = [];
  for (const m of text.matchAll(RX_ANTI)) out.push({ keyword: toUpper(m[1]), threshold: toInt(m[2]) });
  for (const m of text.matchAll(RX_ANTI_NON)) {
    const kws: string[] = [];
    for (const k of m[1].split('/')) if (stripEdges(k) !== '') kws.push(toUpper(stripEdges(k)));
    out.push({ keyword: 'non-' + kws.join('/'), negated: kws, threshold: toInt(m[2]) });
  }
  return out;
}

/** RulesEngine.get_anti_keyword_data: anti entries from special_rules, then from each keyword. */
export function getAntiKeywordData(weaponId: string, board: Dict, tables: WeaponTables = {}): AntiKeyword[] {
  const p = getWeaponProfile(weaponId, board, tables);
  if (isEmptyProfile(p)) return [];
  const out = parseAntiKeywordsFromString(specialRulesLower(p));
  for (const kw of keywordsOf(p)) out.push(...parseAntiKeywordsFromString(toLower(kw)));
  return out;
}

export function hasAntiKeyword(weaponId: string, board: Dict, tables: WeaponTables = {}): boolean {
  return getAntiKeywordData(weaponId, board, tables).length > 0;
}

// ---------------------------------------------------------------- hunter (04.01.03)

/** RulesEngine.HUNTER_FALLBACK_TARGET_KEYWORDS */
export const HUNTER_FALLBACK_TARGET_KEYWORDS: readonly string[] = Object.freeze(['MONSTER', 'VEHICLE']);

/** RulesEngine.hunter_profile_target_keywords: keywords a Hunter profile's target must have (any of), [] if not Hunter. */
export function hunterProfileTargetKeywords(weaponId: string, board: Dict, tables: WeaponTables = {}): string[] {
  const p = getWeaponProfile(weaponId, board, tables);
  if (isEmptyProfile(p)) return [];
  const out: string[] = [];
  const add = (k: unknown): void => {
    const u = toUpper(gdStr(k));
    if (!out.includes(u)) out.push(u);
  };
  const tr = get<unknown>(p, 'target_restrictions', null);
  if (isDict(tr) && Array.isArray(get(tr, 'required_keywords_any', []))) for (const k of get<unknown[]>(tr, 'required_keywords_any', [])) add(k);
  let isHunter = out.length > 0;
  const abilities = get<unknown>(p, 'abilities', []);
  if (Array.isArray(abilities)) {
    for (const ab of abilities) {
      if (isDict(ab) && gdStr(get(ab, 'id', '')) === 'hunter') {
        isHunter = true;
        let kws = get<unknown>(ab, 'keywords', get(ab, 'keyword', []));
        if (typeof kws === 'string') kws = [kws];
        if (Array.isArray(kws)) for (const k of kws) add(k);
      }
    }
  }
  if (!isHunter) {
    for (const tok of gdStr(get(p, 'special_rules', '')).split(',')) {
      if (toLower(stripEdges(tok)) === 'hunter') {
        isHunter = true;
        break;
      }
    }
  }
  if (!isHunter) return [];
  return out.length > 0 ? out : HUNTER_FALLBACK_TARGET_KEYWORDS.slice();
}

/** RulesEngine.weapon_profile_can_target: false only for a Hunter profile the target (or its attached characters) does not satisfy. */
export function weaponProfileCanTarget(weaponId: string, targetUnit: Dict, board: Dict, tables: WeaponTables = {}): boolean {
  return weaponCanTargetGiven(hunterProfileTargetKeywords(weaponId, board, tables), targetUnit, board);
}

/**
 * weaponProfileCanTarget with the weapon's hunterProfileTargetKeywords already in hand (perf, not in
 * Godot: a caller that asks for one weapon against many targets computes them once; they depend on the
 * profile only, which a build's D-CAT-3 keyword append cannot change: target_restrictions, abilities
 * and special_rules are read before it).
 */
export function weaponCanTargetGiven(required: readonly string[], targetUnit: Dict, board: Dict): boolean {
  if (required.length === 0) return true;
  const kws: string[] = [];
  for (const k of get<unknown[]>(dictOr(get(targetUnit, 'meta', {})), 'keywords', [])) kws.push(toUpper(gdStr(k)));
  const units = dictOr(get(board, 'units', {}));
  for (const cid of get<unknown[]>(dictOr(get(targetUnit, 'attachment_data', {})), 'attached_characters', [])) {
    for (const k of get<unknown[]>(dictOr(get(dictOr(get(units, gdStr(cid), {})), 'meta', {})), 'keywords', [])) kws.push(toUpper(gdStr(k)));
  }
  return required.some((r) => kws.includes(r));
}

// ---------------------------------------------------------------- keyword scope (24.01, ISS-070)

/** RulesEngine.get_weapon_ability_scope: scope keywords of the ability named by `token`, [] if unscoped. */
export function getWeaponAbilityScope(weaponId: string, board: Dict, token: string, tables: WeaponTables = {}): string[] {
  const p = getWeaponProfile(weaponId, board, tables);
  if (isEmptyProfile(p)) return [];
  const tl = toLower(token);
  for (const ab of fromWeapon(p as Dict)) {
    if (!isDict(ab)) continue;
    const nm = toLower(gdStr(get(ab, 'id', ''))).replaceAll('_', ' ');
    if (nm.includes(tl)) {
      const sc = get<unknown>(ab, 'scope', []);
      if (Array.isArray(sc) && sc.length > 0) return sc.map((k) => toUpper(gdStr(k)));
    }
  }
  for (const part of toLower(gdStr(get(p, 'special_rules', ''))).split(',')) {
    const q = stripEdges(part);
    if (q.startsWith(tl) && q.includes(':')) {
      const kw = stripEdges(q.split(':')[1]);
      if (kw !== '') return [toUpper(kw)];
    }
  }
  return [];
}

/** RulesEngine._ability_scope_matches */
export function abilityScopeMatches(scope: readonly string[], targetUnit: Dict): boolean {
  if (scope.length === 0) return true;
  if (Object.keys(targetUnit).length === 0) return true;
  const tk = get<unknown[]>(dictOr(get(targetUnit, 'meta', {})), 'keywords', []).map((k) => toUpper(gdStr(k)));
  return scope.some((s) => tk.includes(s));
}

/** RulesEngine._ability_suppressed_by_scope: a scoped ability that does NOT apply to this target. */
export function abilitySuppressedByScope(weaponId: string, board: Dict, token: string, targetUnit: Dict, tables: WeaponTables = {}): boolean {
  if (Object.keys(targetUnit).length === 0) return false;
  const scope = getWeaponAbilityScope(weaponId, board, token, tables);
  return scope.length > 0 && !abilityScopeMatches(scope, targetUnit);
}

export function hasLethalHits(weaponId: string, board: Dict, targetUnit: Dict = {}, tables: WeaponTables = {}): boolean {
  if (abilitySuppressedByScope(weaponId, board, 'lethal hits', targetUnit, tables)) return false;
  return profileHas(getWeaponProfile(weaponId, board, tables), 'lethal hits', (kw) => toLower(kw) === 'lethal hits', board);
}

export function hasDevastatingWounds(weaponId: string, board: Dict, targetUnit: Dict = {}, tables: WeaponTables = {}): boolean {
  if (abilitySuppressedByScope(weaponId, board, 'devastating wounds', targetUnit, tables)) return false;
  return profileHas(getWeaponProfile(weaponId, board, tables), 'devastating wounds', (kw) => toLower(kw).includes('devastating wounds'), board);
}

export function hasTwinLinked(weaponId: string, board: Dict, targetUnit: Dict = {}, tables: WeaponTables = {}): boolean {
  if (abilitySuppressedByScope(weaponId, board, 'twin-linked', targetUnit, tables)) return false;
  return profileHas(getWeaponProfile(weaponId, board, tables), 'twin-linked', (kw) => toLower(kw).includes('twin-linked'), board);
}

// ---------------------------------------------------------------- sustained hits (24.33)

const RX_SUSTAINED = new RegExp(`sustained hits${S}*(d?)([0-9]+)`, 'g');

/** RulesEngine._parse_sustained_hits_from_string (ISS-072): the highest of every instance, never the sum. */
export function parseSustainedHitsFromString(text: string): { value: number; is_dice: boolean } {
  let best = { value: 0, is_dice: false };
  for (const m of text.matchAll(RX_SUSTAINED)) {
    const value = toInt(m[2]);
    if (value > best.value) best = { value, is_dice: m[1] === 'd' };
  }
  return best;
}

/** RulesEngine.get_sustained_hits_value: {value, is_dice}; {value: 0} alone when the scope gate suppresses it. */
export function getSustainedHitsValue(weaponId: string, board: Dict, targetUnit: Dict = {}, tables: WeaponTables = {}): SustainedData {
  if (abilitySuppressedByScope(weaponId, board, 'sustained hits', targetUnit, tables)) return { value: 0 };
  const p = getWeaponProfile(weaponId, board, tables);
  if (isEmptyProfile(p)) return { value: 0, is_dice: false };
  let r = parseSustainedHitsFromString(specialRulesLower(p));
  if (r.value > 0) return r;
  for (const kw of keywordsOf(p)) {
    r = parseSustainedHitsFromString(toLower(kw));
    if (r.value > 0) return r;
  }
  return { value: 0, is_dice: false };
}

export function hasSustainedHits(weaponId: string, board: Dict, targetUnit: Dict = {}, tables: WeaponTables = {}): boolean {
  return getSustainedHitsValue(weaponId, board, targetUnit, tables).value > 0;
}

/** RulesEngine.get_sustained_hits_display: "SH 1" / "SH D3" / "". */
export function getSustainedHitsDisplay(weaponId: string, board: Dict, tables: WeaponTables = {}): string {
  const s = getSustainedHitsValue(weaponId, board, {}, tables);
  if (s.value <= 0) return '';
  return s.is_dice ? `SH D${s.value}` : `SH ${s.value}`;
}

// ---------------------------------------------------------------- unit keywords

/** RulesEngine.unit_has_keyword (case-insensitive). */
export function unitHasKeyword(unit: Dict, keyword: string): boolean {
  const want = toUpper(keyword);
  for (const kw of get<string[]>(dictOr(get(unit, 'meta', {})), 'keywords', [])) if (toUpper(kw) === want) return true;
  return false;
}

/** RulesEngine.is_monster_or_vehicle */
export function isMonsterOrVehicle(unit: Dict): boolean {
  for (const kw of get<string[]>(dictOr(get(unit, 'meta', {})), 'keywords', [])) {
    const u = toUpper(kw);
    if (u === 'MONSTER' || u === 'VEHICLE') return true;
  }
  return false;
}

/** RulesEngine.big_guns_never_tire_applies (unit type only). */
export function bigGunsNeverTireApplies(unit: Dict): boolean {
  return isMonsterOrVehicle(unit);
}

/** RulesEngine.big_guns_never_tire_active: flags.in_engagement and MONSTER/VEHICLE. */
export function bigGunsNeverTireActive(unit: Dict): boolean {
  if (!bool(get(dictOr(get(unit, 'flags', {})), 'in_engagement', false))) return false;
  return isMonsterOrVehicle(unit);
}

/** RulesEngine.count_alive_models */
export function countAliveModels(unit: Dict): number {
  let n = 0;
  for (const m of get<unknown[]>(unit, 'models', [])) if (bool(get(m, 'alive', true))) n++;
  return n;
}

/** RulesEngine.calculate_blast_bonus (10e form, still called): +1 per five alive target models. */
export function calculateBlastBonus(weaponId: string, targetUnit: Dict, board: Dict, tables: WeaponTables = {}): number {
  if (!isBlastWeapon(weaponId, board, tables)) return 0;
  return intDiv(countAliveModels(targetUnit), 5);
}

/** RulesEngine.calculate_blast_minimum (10e form): at least 3 attacks vs 6+ models. */
export function calculateBlastMinimum(weaponId: string, baseAttacks: number, targetUnit: Dict, board: Dict, tables: WeaponTables = {}): number {
  if (!isBlastWeapon(weaponId, board, tables)) return baseAttacks;
  if (countAliveModels(targetUnit) >= 6 && baseAttacks < 3) return 3;
  return baseAttacks;
}

// ---------------------------------------------------------------- unit weapon filters

type UnitWeapons = { [modelId: string]: string[] };

function unitAny(unitId: string, board: Dict, ctx: LoadoutContext, pred: (w: string) => boolean): boolean {
  const uw = getUnitWeapons(unitId, board, ctx);
  for (const mid of Object.keys(uw)) for (const w of uw[mid]) if (pred(w)) return true;
  return false;
}

function unitFilter(unitId: string, board: Dict, ctx: LoadoutContext, pred: (w: string) => boolean): UnitWeapons {
  const uw = getUnitWeapons(unitId, board, ctx);
  const out: UnitWeapons = {};
  for (const mid of Object.keys(uw)) {
    const ws = uw[mid].filter(pred);
    if (ws.length > 0) out[mid] = ws;
  }
  return out;
}

export const unitHasPistolWeapons = (unitId: string, board: Dict, ctx: LoadoutContext): boolean => unitAny(unitId, board, ctx, (w) => isPistolWeapon(w, board, ctx));
export const getUnitPistolWeapons = (unitId: string, board: Dict, ctx: LoadoutContext): UnitWeapons => unitFilter(unitId, board, ctx, (w) => isPistolWeapon(w, board, ctx));
export const unitHasAssaultWeapons = (unitId: string, board: Dict, ctx: LoadoutContext): boolean => unitAny(unitId, board, ctx, (w) => isAssaultWeapon(w, board, ctx));
export const getUnitAssaultWeapons = (unitId: string, board: Dict, ctx: LoadoutContext): UnitWeapons => unitFilter(unitId, board, ctx, (w) => isAssaultWeapon(w, board, ctx));
export const unitHasHeavyWeapons = (unitId: string, board: Dict, ctx: LoadoutContext): boolean => unitAny(unitId, board, ctx, (w) => isHeavyWeapon(w, board, ctx));
export const getUnitHeavyWeapons = (unitId: string, board: Dict, ctx: LoadoutContext): UnitWeapons => unitFilter(unitId, board, ctx, (w) => isHeavyWeapon(w, board, ctx));
export const unitHasTorrentWeapons = (unitId: string, board: Dict, ctx: LoadoutContext): boolean => unitAny(unitId, board, ctx, (w) => isTorrentWeapon(w, board, ctx));
export const getUnitTorrentWeapons = (unitId: string, board: Dict, ctx: LoadoutContext): UnitWeapons => unitFilter(unitId, board, ctx, (w) => isTorrentWeapon(w, board, ctx));
/** RulesEngine.unit_has_non_pistol_weapons (BGNT shooting). */
export const unitHasNonPistolWeapons = (unitId: string, board: Dict, ctx: LoadoutContext): boolean => unitAny(unitId, board, ctx, (w) => !isPistolWeapon(w, board, ctx));
