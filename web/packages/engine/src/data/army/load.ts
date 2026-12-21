// ArmyListManager.load_army_list (40k/autoloads/ArmyListManager.gd:67-342):
// army JSON text -> the army dict Godot keeps, for player 1 or 2. Every helper
// it calls is ported, including the codex list-build hooks (./listbuild/).
// Edition 11 only (web-migration decision 1): the 10e branches are not ported.
// Log-only steps (MA-2 breakdown, MA-3 _validate_model_profiles) change
// nothing and are left out.
import { parseGodotJsonText } from '../../state/godot-json.ts';
import { stripEdges, toLower, toUpper } from '../godot-string.ts';
import { validateAbilities } from './ability-registry.ts';
import { namesFromArmy } from './army-detachments.ts';
import type { ArmyDataTables } from './data.ts';
import { validateArmyEnhancements } from './enhancement-rules.ts';
import { WS, deepCopy, gdInt, gdStr, get, has, isArr, isDict, isStr, isValidInt } from './godot.ts';
import type { Obj } from './godot.ts';
import * as custodesEnh from './listbuild/custodes-enhancements.ts';
import * as orkEnh from './listbuild/ork-enhancements.ts';
import * as smA from './listbuild/sm-abilities-a.ts';
import * as smB from './listbuild/sm-abilities-b.ts';
import { transportCapacityKeywords } from './listbuild/sm-abilities-c.ts';
import * as smDetA from './listbuild/sm-detachments-a.ts';
import * as swAb from './listbuild/sw-abilities.ts';
import * as swEnh from './listbuild/sw-enhancements.ts';
import { sw11eArmyProblems } from './listbuild/sw-validation.ts';

/** GameState.UnitStatus (GameState.gd:17). */
export const UNIT_STATUS = Object.freeze({
  UNDEPLOYED: 0, DEPLOYING: 1, DEPLOYED: 2, MOVED: 3, SHOT: 4, CHARGED: 5, FOUGHT: 6, IN_RESERVES: 7,
});

const STATUS_FROM_STRING: { readonly [k: string]: number } = {
  UNDEPLOYED: 0, DEPLOYED: 2, MOVED: 3, SHOT: 4, CHARGED: 5, FOUGHT: 6, IN_RESERVES: 7,
};

/** ArmyListManager.GREEK_SUFFIXES (:846). */
export const GREEK_SUFFIXES = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta', 'Eta', 'Theta', 'Iota', 'Kappa', 'Lambda', 'Mu'];

/** WARGEAR_STAT_BONUSES (:899). */
export const WARGEAR_STAT_BONUSES: { readonly [name: string]: Obj } = {
  Vexilla: { stat: 'objective_control', bonus: 1, apply_to_models: false, description: '+1 OC to unit' },
  "'Ard Case": { stat: 'toughness', bonus: 2, apply_to_models: false, removes_firing_deck: true, description: '+2 Toughness, loses Firing Deck' },
};

/** ArmyListManager.ABILITY_NAME_CANON (:925). */
export const ABILITY_NAME_CANON: { readonly [name: string]: string } = { 'Da Jump (Psychic)': 'Da Jump' };

/** CUSTODES_DEEP_STRIKE_DATASHEETS (:964). */
export const CUSTODES_DEEP_STRIKE_DATASHEETS = [
  'allarus custodians', 'aquilon custodians', 'blade champion', 'custodian guard',
  'custodian guard with adrasite and pyrithite spears', 'custodian wardens', 'sagittarum custodians',
  'shield-captain', 'shield-captain in allarus terminator armour', 'trajann valoris', 'valerian', 'venatari custodians',
];

/** ENHANCEMENT_STAT_BONUSES / ENHANCEMENT_GRANTED_ABILITIES / _KEYWORDS (:1099, :1171, :1176): all empty in 11e. */
export const ENHANCEMENT_STAT_BONUSES: { readonly [name: string]: Obj } = {};
export const ENHANCEMENT_GRANTED_ABILITIES: { readonly [name: string]: readonly string[] } = {};
export const ENHANCEMENT_GRANTED_KEYWORDS: { readonly [name: string]: readonly string[] } = {};

/** ENHANCEMENT_WEAPON_BONUSES (:1256). */
export const ENHANCEMENT_WEAPON_BONUSES: { readonly [name: string]: Obj } = {
  'Master Meknologist': { improve_bs: 1, description: "+1 BS to the bearer's ranged weapons (Big Mek only)" },
  'Supa-burny Fuel': {
    set_attacks_by_terms: [
      { terms: ['killa jet', 'burna'], attacks: '3D6' },
      { terms: ['killa jet', 'cutta'], attacks: '3' },
    ],
    description: 'killa jet burna Attacks -> 3D6, cutta Attacks -> 3 (Deffkilla Wartrike only)',
  },
};

export const STANDARD_GAME_SIZES = [500, 1000, 1500, 2000, 3000];

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

export interface ArmyLoadContext {
  tables: ArmyDataTables;
}

export interface ArmyLoadResult {
  /** What load_army_list returns: the processed army, or {} on failure. */
  army: Obj;
  /** The failure message Godot emits with army_load_failed ('' on success). */
  error: string;
  /** validate_army_construction_points result (logged by Godot; not stored). */
  construction: ConstructionResult | null;
}

export interface ConstructionResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

/** load_army_list returning only the dict, like Godot. */
export function loadArmyList(text: string, player: number, ctx: ArmyLoadContext, armyName = 'army'): Obj {
  return loadArmyListDetailed(text, player, ctx, armyName).army;
}

/** _validate_weapon_abilities (:1625). */
export function validateWeaponAbilities(army: Obj, armyName: string): string[] {
  const errors: string[] = [];
  const units = get(army, 'units', {});
  for (const unitId of Object.keys(units)) {
    for (const weapon of get(get(units[unitId], 'meta', {}), 'weapons', [])) {
      if (!isDict(weapon)) continue;
      const abilities = get(weapon, 'abilities', []);
      if (!isArr(abilities) || abilities.length === 0) continue;
      for (const err of validateAbilities(abilities)) errors.push(`${armyName} / ${unitId} / ${gdStr(get(weapon, 'name', '?'))}: ${err}`);
    }
  }
  return errors;
}

/** load_army_list (:67) over the file's text. */
export function loadArmyListDetailed(text: string, player: number, ctx: ArmyLoadContext, armyName = 'army'): ArmyLoadResult {
  const fail = (error: string): ArmyLoadResult => ({ army: {}, error, construction: null });
  if (text === '') return fail(`Army file is empty: ${armyName}`);
  let army: unknown;
  try {
    army = parseGodotJsonText(text);
  } catch (e) {
    return fail(`JSON parse error in army file ${armyName}: ${(e as Error).message}`);
  }
  if (!isDict(army)) return fail(`Army data is not a dictionary: ${armyName}`);
  if (!has(army, 'units')) return fail(`Army data missing 'units' field: ${armyName}`);
  const abilityErrors = validateWeaponAbilities(army, armyName);
  if (abilityErrors.length) return fail(`Army '${armyName}' has invalid weapon abilities:\n  ${abilityErrors.join('\n  ')}`);

  const detNames = (): string[] => namesFromArmy(army as Obj);
  const units: Obj = army.units;
  for (const unitId of Object.keys(units)) {
    const unit: Obj = units[unitId];
    unit.owner = player;
    unit.status = has(unit, 'status') && isStr(unit.status) ? (own(STATUS_FROM_STRING, unit.status) ? STATUS_FROM_STRING[unit.status] : 0) : 0;
    if (!has(unit, 'flags')) unit.flags = {};
    unit.embarked_in = null;
    unit.disembarked_this_phase = false;
    unit.attached_to = null;
    unit.attachment_data = { attached_characters: [] };
    if (has(unit, 'meta') && has(unit.meta, 'keywords') && (unit.meta.keywords as unknown[]).includes('TRANSPORT')) {
      unit.transport_data = parseTransportData(unit.meta);
    }
    ensureCorrectModelCount(unitId, unit);
    applyModelProfileWounds(unit);
    canonicalizeAbilityNames(unit);
    backfillCustodesDeepStrike(unit);
    applyWargearStatBonuses(unit);
    swAb.applyListBuild(unitId, unit);
    smB.applyListBuild(unitId, unit);
    smA.applyListBuild(unitId, unit);
    applyEnhancementStatBonuses(unit);
    applyEnhancementGrantedAbilities(unit);
    custodesEnh.applyListBuild(unitId, unit);
    swEnh.applyListBuild(unitId, unit, detNames());
    smDetA.applyListBuild(unitId, unit, detNames());
    applyEnhancementWeaponBonuses(unit);
    orkEnh.applyListBuild(ctx.tables, unitId, unit, detNames());
  }
  assignDisplayNames(army);
  const construction = validateArmyConstructionPoints(army, ctx);
  return { army, error: '', construction };
}

const CAPACITY_RE = /transport capacity of (\d+)/;
const CAPACITY_KW_RE = /capacity of \d+ ([A-Z ]+) models/;
const MULT_RE = /Each ([A-Z ]+?) model takes up the space of (\d+) models/g;
const EXCL_RE = /cannot transport models that are ([A-Z ]+?) models/g;

/** The transport_data block of load_army_list (:160-246). */
export function parseTransportData(meta: Obj): Obj {
  let capacity = 0;
  let capacityKeywords: string[] = [];
  let firingDeck = 0;
  if (has(meta, 'abilities')) {
    for (const ability of meta.abilities) {
      if (has(ability, 'name') && ability.name === 'TRANSPORT') {
        const desc = gdStr(get(ability, 'description', ''));
        const m = CAPACITY_RE.exec(desc);
        if (m) capacity = gdInt(m[1]);
        const km = CAPACITY_KW_RE.exec(desc);
        if (km) {
          for (const kw of stripEdges(km[1]).split(' ')) {
            const k = stripEdges(kw);
            if (k.length > 0) capacityKeywords.push(k);
          }
          capacityKeywords = transportCapacityKeywords(capacityKeywords);
        }
      } else if (has(ability, 'name') && parseFiringDeckValue(ability) > 0) {
        firingDeck = parseFiringDeckValue(ability);
      }
    }
  }
  const capacityMultipliers: Obj = {};
  const excludedKeywords: string[] = [];
  if (has(meta, 'abilities')) {
    for (const ability of meta.abilities) {
      if (has(ability, 'name') && ability.name === 'TRANSPORT') {
        const desc = gdStr(get(ability, 'description', ''));
        for (const mm of desc.matchAll(MULT_RE)) capacityMultipliers[stripEdges(mm[1])] = gdInt(mm[2]);
        for (const em of desc.matchAll(EXCL_RE)) excludedKeywords.push(stripEdges(em[1]));
      }
    }
  }
  return {
    capacity,
    capacity_keywords: capacityKeywords,
    capacity_multipliers: capacityMultipliers,
    excluded_keywords: excludedKeywords,
    embarked_units: [],
    firing_deck: firingDeck,
  };
}

/** _parse_firing_deck_value (:2056). */
export function parseFiringDeckValue(ability: Obj): number {
  const name = gdStr(get(ability, 'name', ''));
  if (!toUpper(name).startsWith('FIRING DECK')) return 0;
  const nm = /(\d+)/.exec(name);
  if (nm) return gdInt(nm[1]);
  const dm = /(\d+)/.exec(gdStr(get(ability, 'description', '')));
  return dm ? gdInt(dm[1]) : 0;
}

/** _assign_display_names (:851). */
export function assignDisplayNames(army: Obj): void {
  if (!has(army, 'units') || !isDict(army.units)) return;
  const nameCounts = new Map<string, string[]>();
  for (const unitId of Object.keys(army.units)) {
    const unit = army.units[unitId];
    if (!has(unit, 'meta') || !isDict(unit.meta)) continue;
    const unitName = get(unit.meta, 'name', '');
    if (unitName === '') continue;
    if (!nameCounts.has(unitName)) nameCounts.set(unitName, []);
    nameCounts.get(unitName)!.push(unitId);
  }
  for (const [unitName, ids] of nameCounts) {
    if (ids.length <= 1) {
      army.units[ids[0]].meta.display_name = unitName;
    } else {
      ids.forEach((id, i) => {
        const suffix = i < GREEK_SUFFIXES.length ? GREEK_SUFFIXES[i] : String(i + 1);
        army.units[id].meta.display_name = `${unitName} ${suffix}`;
      });
    }
  }
}

/** _canonicalize_ability_names (:931). */
function canonicalizeAbilityNames(unit: Obj): void {
  if (!has(unit, 'meta') || !has(unit.meta, 'abilities')) return;
  for (const ability of unit.meta.abilities) {
    if (!isDict(ability)) continue;
    const name = get(ability, 'name', '');
    if (isStr(name) && own(ABILITY_NAME_CANON, name)) ability.name = ABILITY_NAME_CANON[name];
  }
}

/** _backfill_custodes_deep_strike (:979). */
function backfillCustodesDeepStrike(unit: Obj): void {
  if (!has(unit, 'meta')) return;
  const meta = unit.meta;
  if (!(get(meta, 'keywords', []) as unknown[]).some((kw) => toUpper(gdStr(kw)) === 'ADEPTUS CUSTODES')) return;
  const nameL = stripEdges(toLower(gdStr(get(meta, 'name', ''))));
  if (!CUSTODES_DEEP_STRIKE_DATASHEETS.includes(nameL)) return;
  if (!has(meta, 'abilities') || !isArr(meta.abilities)) meta.abilities = [];
  for (const ab of meta.abilities) {
    const abName = isDict(ab) ? get(ab, 'name', '') : gdStr(ab);
    if (gdStr(abName) === 'Deep Strike') return;
  }
  meta.abilities.push({ name: 'Deep Strike', type: 'Core', description: 'The unit has the Deep Strike ability.' });
}

/** _apply_wargear_stat_bonuses (:1013). */
function applyWargearStatBonuses(unit: Obj): void {
  if (!has(unit, 'meta')) return;
  const meta = unit.meta;
  if (!has(meta, 'abilities')) return;
  let stripFiringDeck = false;
  for (const ability of meta.abilities) {
    if (!isDict(ability)) continue;
    const abilityName = get(ability, 'name', '');
    if (abilityName === '' || !isStr(abilityName) || !own(WARGEAR_STAT_BONUSES, abilityName)) continue;
    const def = WARGEAR_STAT_BONUSES[abilityName];
    const abilityType = get(ability, 'type', '');
    if (abilityType !== 'Wargear' && abilityType !== 'Datasheet') continue;
    const statName: string = get(def, 'stat', '');
    const bonus: number = get(def, 'bonus', 0);
    if (statName === '' || bonus === 0) continue;
    if (has(meta, 'stats') && has(meta.stats, statName)) meta.stats[statName] = meta.stats[statName] + bonus;
    if (get(def, 'apply_to_models', false) && statName === 'wounds' && has(unit, 'models')) {
      for (const model of unit.models) {
        const oldWounds = get(model, 'wounds', 1);
        model.wounds = oldWounds + bonus;
        const oldCurrent = get(model, 'current_wounds', oldWounds);
        if (oldCurrent === oldWounds) model.current_wounds = oldCurrent + bonus;
      }
    }
    if (get(def, 'removes_firing_deck', false)) {
      if (has(unit, 'transport_data') && get(unit.transport_data, 'firing_deck', 0) > 0) unit.transport_data.firing_deck = 0;
      stripFiringDeck = true;
    }
  }
  if (stripFiringDeck) {
    for (let i = meta.abilities.length - 1; i >= 0; i--) {
      const other = meta.abilities[i];
      if (isDict(other) && gdStr(get(other, 'name', '')).startsWith('Firing Deck')) meta.abilities.splice(i, 1);
    }
  }
}

const enhNameOf = (enh: unknown): string => (isStr(enh) ? enh : isDict(enh) ? get(enh, 'name', '') : '');

/** _apply_enhancement_stat_bonuses (:1112): the 11e table is empty, so this only walks. */
function applyEnhancementStatBonuses(unit: Obj): void {
  if (!has(unit, 'meta')) return;
  const meta = unit.meta;
  for (const enh of get(meta, 'enhancements', [])) {
    const name = enhNameOf(enh);
    if (name === '' || !own(ENHANCEMENT_STAT_BONUSES, name)) continue;
    const def = ENHANCEMENT_STAT_BONUSES[name];
    const statName: string = get(def, 'stat', '');
    const bonus: number = get(def, 'bonus', 0);
    if (statName === '' || bonus === 0) continue;
    if (has(meta, 'stats') && has(meta.stats, statName)) meta.stats[statName] = meta.stats[statName] + bonus;
    if (get(def, 'apply_to_models', false) && statName === 'wounds' && has(unit, 'models')) {
      for (const model of unit.models) {
        const oldWounds = get(model, 'wounds', 1);
        model.wounds = oldWounds + bonus;
        const oldCurrent = get(model, 'current_wounds', oldWounds);
        if (oldCurrent >= oldWounds) model.current_wounds = model.wounds;
      }
    }
  }
}

/** _apply_enhancement_granted_abilities (:1201): both 11e tables are empty. */
function applyEnhancementGrantedAbilities(unit: Obj): void {
  if (!has(unit, 'meta')) return;
  const meta = unit.meta;
  for (const enh of get(meta, 'enhancements', [])) {
    const name = gdStr(enhNameOf(enh));
    if (name === '') continue;
    for (const abilityName of own(ENHANCEMENT_GRANTED_ABILITIES, name) ? ENHANCEMENT_GRANTED_ABILITIES[name] : []) {
      if (!has(meta, 'abilities') || !isArr(meta.abilities)) meta.abilities = [];
      const already = meta.abilities.some((ab: unknown) => toLower(isStr(ab) ? ab : isDict(ab) ? gdStr(get(ab, 'name', '')) : '') === toLower(abilityName));
      if (!already) meta.abilities.push(abilityName);
    }
    for (const kw of own(ENHANCEMENT_GRANTED_KEYWORDS, name) ? ENHANCEMENT_GRANTED_KEYWORDS[name] : []) {
      if (!has(meta, 'keywords') || !isArr(meta.keywords)) meta.keywords = [];
      if (!meta.keywords.some((k: unknown) => toUpper(gdStr(k)) === toUpper(kw))) meta.keywords.push(kw);
    }
  }
}

/** _apply_enhancement_weapon_bonuses (:1275). */
function applyEnhancementWeaponBonuses(unit: Obj): void {
  if (!has(unit, 'meta')) return;
  const meta = unit.meta;
  const enhancements: unknown[] = get(meta, 'enhancements', []);
  if (enhancements.length === 0) return;
  const weapons = get(meta, 'weapons', []);
  if (!isArr(weapons) || weapons.length === 0) return;
  for (const enh of enhancements) {
    const name = enhNameOf(enh);
    if (name === '' || !own(ENHANCEMENT_WEAPON_BONUSES, name)) continue;
    const def = ENHANCEMENT_WEAPON_BONUSES[name];
    const improveBs = gdInt(get(def, 'improve_bs', 0));
    if (improveBs > 0) {
      for (const weapon of weapons) {
        if (toLower(gdStr(get(weapon, 'type', ''))) !== 'ranged') continue;
        const bsStr = gdStr(get(weapon, 'ballistic_skill', ''));
        if (!isValidInt(bsStr)) continue;
        weapon.ballistic_skill = String(Math.max(2, gdInt(bsStr) - improveBs));
      }
    }
    for (const rule of get(def, 'set_attacks_by_terms', [])) {
      const terms: string[] = get(rule, 'terms', []);
      const newAttacks = gdStr(get(rule, 'attacks', ''));
      if (terms.length === 0 || newAttacks === '') continue;
      for (const weapon of weapons) {
        const wname = toLower(gdStr(get(weapon, 'name', '')));
        if (!terms.every((t) => wname.includes(toLower(t)))) continue;
        weapon.attacks = newAttacks;
        if (has(weapon, 'attacks_raw')) weapon.attacks_raw = newAttacks;
      }
    }
  }
}

/** _apply_model_profile_wounds (:1349). */
function applyModelProfileWounds(unit: Obj): void {
  if (!has(unit, 'meta') || !isDict(unit.meta)) return;
  if (!has(unit.meta, 'model_profiles') || !isDict(unit.meta.model_profiles)) return;
  if (!has(unit, 'models') || !isArr(unit.models)) return;
  const profiles = unit.meta.model_profiles;
  for (const model of unit.models) {
    if (!isDict(model)) continue;
    const modelType = get(model, 'model_type', '');
    if (modelType === '' || !isStr(modelType) || !has(profiles, modelType)) continue;
    const override = gdInt(get(get(profiles[modelType], 'stats_override', {}), 'wounds', -1));
    if (override <= 0) continue;
    const jsonWounds = gdInt(get(model, 'wounds', 1));
    if (jsonWounds !== override) {
      model.wounds = override;
      const current = gdInt(get(model, 'current_wounds', jsonWounds));
      if (current === jsonWounds) model.current_wounds = override;
    }
  }
}

/** _ensure_correct_model_count (:1486). */
function ensureCorrectModelCount(_unitId: string, unit: Obj): void {
  if (!has(unit, 'models') || !isArr(unit.models)) return;
  if (!has(unit, 'meta') || !isDict(unit.meta)) return;
  const expected = expectedModelCount(unit.meta);
  if (expected <= 0) return;
  const current = unit.models.length;
  if (current >= expected || current === 0) return; // Godot: models[-1] on an empty array errors out of the function
  const template = unit.models[current - 1];
  for (let i = current; i < expected; i++) {
    const m = deepCopy(template);
    m.id = `m${i + 1}`;
    m.position = null;
    m.alive = true;
    m.current_wounds = get(m, 'wounds', 1);
    unit.models.push(m);
  }
}

const COMP_RE = new RegExp(`^(\\d+)(?:${WS}*-${WS}*(\\d+))?${WS}+(.+)$`);
const WARGEAR_COUNT_RE = new RegExp(`^(\\d+)x${WS}+(.+)$`);

/** _parse_composition_entry (:1567). */
export function parseCompositionEntry(desc: string): { min_count: number; max_count: number; name: string } {
  const m = COMP_RE.exec(desc);
  if (!m) return { min_count: 0, max_count: 0, name: '' };
  const min = gdInt(m[1]);
  const max = m[2] !== undefined && m[2] !== '' ? gdInt(m[2]) : min;
  let name = stripEdges(m[3]);
  const heroIdx = name.indexOf(' \u2013 ');
  if (heroIdx > 0) name = stripEdges(name.slice(0, heroIdx));
  return { min_count: min, max_count: max, name };
}

/** _normalize_model_name (:1611). */
function normalizeModelName(name: string): string {
  let n = stripEdges(toLower(name));
  if (n.endsWith('z') && n.length > 2) n = n.slice(0, -1);
  else if (n.endsWith('s') && n.length > 2) n = n.slice(0, -1);
  return n;
}

/** _find_wargear_model_count (:1587). */
function findWargearModelCount(wargear: unknown[], modelName: string): number {
  const want = normalizeModelName(modelName);
  if (want === '') return 0;
  for (const g of wargear) {
    const m = WARGEAR_COUNT_RE.exec(gdStr(g));
    if (!m) continue;
    if (normalizeModelName(stripEdges(m[2])) === want) return gdInt(m[1]);
  }
  return 0;
}

/** _get_expected_model_count (:1518). */
export function expectedModelCount(meta: Obj): number {
  const comp: unknown[] = get(meta, 'unit_composition', []);
  if (comp.length === 0) return -1;
  const wargear: unknown[] = get(meta, 'wargear', []);
  const options: ReturnType<typeof parseCompositionEntry>[][] = [];
  let cur: ReturnType<typeof parseCompositionEntry>[] = [];
  for (const c of comp) {
    const desc = gdStr(get(c, 'description', ''));
    if (toUpper(stripEdges(desc)) === 'OR') {
      if (cur.length) options.push(cur);
      cur = [];
      continue;
    }
    for (const part of desc.split(' and ')) {
      const parsed = parseCompositionEntry(stripEdges(part));
      if (parsed.min_count > 0) cur.push(parsed);
    }
  }
  if (cur.length) options.push(cur);
  if (options.length === 0) return -1;
  let best = 0;
  for (const option of options) {
    let total = 0;
    for (const e of option) {
      const wc = findWargearModelCount(wargear, e.name);
      total += wc > 0 && wc >= e.min_count && wc <= e.max_count ? wc : e.min_count;
    }
    if (total > best) best = total;
  }
  return best > 0 ? best : -1;
}

/** validate_army_construction_points (:1890), edition 11. */
export function validateArmyConstructionPoints(army: Obj, ctx: ArmyLoadContext): ConstructionResult {
  const result: ConstructionResult = { valid: true, errors: [], warnings: [] };
  if (!has(army, 'faction') || !isDict(army.faction)) {
    result.valid = false;
    result.errors.push("Missing or invalid 'faction' field — army construction cannot be validated");
    return result;
  }
  const faction = army.faction;
  const factionName = gdStr(get(faction, 'name', 'Unknown'));
  const declaredPoints = gdInt(get(faction, 'points', -1));
  if (declaredPoints < 0) {
    result.valid = false;
    result.errors.push(`Faction '${factionName}' has no 'points' field — army points limit is required`);
  }
  const detachment = gdStr(get(faction, 'detachment', ''));
  if (detachment === '') result.warnings.push(`No detachment declared for faction '${factionName}' — detachment rules will not apply`);
  // FactionAbilityManager has no is_valid_detachment(): Godot skips that check.
  if (!has(army, 'units') || !isDict(army.units)) return result;
  let total = 0;
  const missing: string[] = [];
  for (const unitId of Object.keys(army.units)) {
    const unit = army.units[unitId];
    if (!isDict(unit)) continue;
    const meta = get(unit, 'meta', {});
    const unitName = gdStr(get(meta, 'name', unitId));
    const points = gdInt(get(meta, 'points', -1));
    if (points < 0) missing.push(`${unitName} (${unitId})`);
    else if (points === 0) result.warnings.push(`Unit '${unitName}' (${unitId}) has 0 points cost`);
    else total += points;
  }
  if (missing.length) result.warnings.push(`Units missing points cost: ${missing.join(', ')}`);
  const orkOwns = orkEnh.ownsArmyValidation(ctx.tables, army);
  if (!orkOwns) result.warnings.push(...validateArmyEnhancements(ctx.tables, army).warnings);
  if (orkOwns) result.warnings.push(...orkEnh.validateArmy(ctx.tables, army).warnings);
  if (declaredPoints >= 0 && missing.length === 0) {
    if (total > declaredPoints) result.warnings.push(`Army exceeds declared points limit: ${total} / ${declaredPoints} pts (+${total - declaredPoints} over)`);
    if (declaredPoints > 0 && !STANDARD_GAME_SIZES.includes(declaredPoints)) {
      result.warnings.push(`Declared points limit (${declaredPoints}) is not a standard game size ([${STANDARD_GAME_SIZES.join(', ')}])`);
    }
  }
  result.warnings.push(...sw11eArmyProblems(army));
  return result;
}
