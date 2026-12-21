// UnitLoadoutResolver (40k/scripts/UnitLoadoutResolver.gd): "which of the
// datasheet's weapons does THIS unit actually carry?". Same public API, over an
// injected LoadoutIndex (the static tables Godot builds from 40kdc; see
// ingest.ts) instead of static vars + res:// files. Godot's log lines
// ("[LOADOUT-UI] ...") are not reproduced.
import { get, isDict, isValidInt, str, stripEdges, toLower, toUpper } from './gd.ts';
import type { Dict } from './gd.ts';
import type { LoadoutIndex, ModelRole, WargearOption } from './ingest.ts';
import { LEGACY_NAME_SUFFIX, LEGACY_SLUG_SUFFIX, baseName, slug, stripUnitSuffix } from './names.ts';

const own = (d: object, k: string): boolean => Object.prototype.hasOwnProperty.call(d, k);

export interface ResolverOptions {
  /** GameConstants.edition (default 11; the web engine is 11e only). */
  edition?: number;
}

const metaOf = (unit: Dict): Dict => {
  const m = get<unknown>(unit, 'meta', {});
  return isDict(m) ? m : {};
};
const modelsOf = (unit: Dict): unknown[] => {
  const m = get<unknown>(unit, 'models', []);
  return Array.isArray(m) ? m : [];
};

export class LoadoutResolver {
  readonly index: LoadoutIndex;
  readonly edition: number;

  constructor(index: LoadoutIndex, opts: ResolverOptions = {}) {
    this.index = index;
    this.edition = opts.edition ?? 11;
  }

  /** UnitLoadoutResolver.slugify */
  slugify(s: string): string {
    return slug(s);
  }

  /** UnitLoadoutResolver.base_weapon_name */
  baseWeaponName(n: string): string {
    return baseName(n);
  }

  /** UnitLoadoutResolver.datasheet_key: the name to look this unit's kit up under. */
  datasheetKey(unit: Dict): string {
    const meta = metaOf(unit);
    const name = str(get(meta, 'name', ''));
    const unitSlug = slug(name);
    if (unitSlug === '') return name;
    const legacySlug = unitSlug + LEGACY_SLUG_SUFFIX;
    if (!own(this.index.defaults_by_unit, legacySlug)) return name;
    const menu = menuSlugs(get(meta, 'weapons', get(unit, 'weapons', [])));
    if (menu.size === 0) return name;
    if (this.kitFitsMenu(unitSlug, menu)) return name;
    let legacyFits = this.kitFitsMenu(legacySlug, menu);
    if (!legacyFits && !this.kitFitsMenu(unitSlug, menu, true)) legacyFits = this.kitFitsMenu(legacySlug, menu, true);
    if (legacyFits) {
      const legacyKit = new Set<string>();
      for (const id of this.index.defaults_by_unit[legacySlug] ?? []) legacyKit.add(stripUnitSuffix(str(id), legacySlug));
      for (const opt of this.optionsOf(legacySlug)) for (const bundle of opt.bundles) for (const s of bundle) legacyKit.add(str(s));
      for (const id of own(this.index.defaults_by_unit, unitSlug) ? this.index.defaults_by_unit[unitSlug] : []) {
        const s = stripUnitSuffix(str(id), unitSlug);
        if (menu.has(s) && !legacyKit.has(s)) return name;
      }
      return name + LEGACY_NAME_SUFFIX;
    }
    return name;
  }

  /** UnitLoadoutResolver.get_equipped_weapons: the menu entries (same objects) the unit carries. */
  getEquippedWeapons(unit: Dict): unknown[] {
    const meta = metaOf(unit);
    const weapons = get<unknown>(meta, 'weapons', get(unit, 'weapons', []));
    if (!Array.isArray(weapons) || weapons.length === 0) return [];
    const weaponSlugs = new Set<string>();
    for (const w of weapons) {
      if (!isDict(w)) continue;
      const wname = str(get(w, 'name', ''));
      weaponSlugs.add(slug(wname));
      weaponSlugs.add(slug(baseName(wname)));
    }
    const selected: string[] = []; // ordered set
    for (const s of parseWargearSlugs(get(meta, 'wargear', []))) if (weaponSlugs.has(s) && !selected.includes(s)) selected.push(s);

    if (selected.length === 0) {
      const silent = this.sm11eSilentDefaultKit(unit, meta, weapons);
      if (silent.length > 0) return silent;
      const codexKit = this.codexDefaultKitSlugs(unit);
      if (codexKit.size > 0) {
        const kitOut: unknown[] = [];
        for (const w of weapons) {
          if (!isDict(w)) continue;
          const kn = str(get(w, 'name', ''));
          if (codexKit.has(slug(kn)) || codexKit.has(slug(baseName(kn))) || str(get(w, 'granted_by', '')) !== '') kitOut.push(w);
        }
        if (kitOut.length > 0) return kitOut;
      }
      return weapons;
    }
    const allowed = new Set<string>(selected);
    for (const s of this.baseKitSlugs(unit, meta, weapons, selected)) allowed.add(s);
    const out: unknown[] = [];
    for (const w of weapons) {
      if (!isDict(w)) continue;
      const wname = str(get(w, 'name', ''));
      if (allowed.has(slug(wname)) || allowed.has(slug(baseName(wname)))) out.push(w);
      else if (str(get(w, 'granted_by', '')) !== '') out.push(w);
    }
    if (out.length === 0) return weapons;
    return out;
  }

  /** UnitLoadoutResolver.get_equipped_weapon_names */
  getEquippedWeaponNames(unit: Dict): string[] {
    const names: string[] = [];
    for (const w of this.getEquippedWeapons(unit)) if (isDict(w)) names.push(str(get(w, 'name', '')));
    return names;
  }

  /** UnitLoadoutResolver.match_model_role */
  matchModelRole(unitName: string, roleNames: readonly unknown[]): string {
    const unitSlug = slug(unitName);
    if (unitSlug === '') return '';
    const perModel = own(this.index.defaults_by_unit_model, unitSlug) ? this.index.defaults_by_unit_model[unitSlug] : null;
    if (!perModel) return '';
    const keys = Object.keys(perModel);
    if (keys.length === 0) return '';
    for (const candidate of roleNames) {
      const s = slug(str(candidate));
      if (s !== '' && own(perModel, s)) return s;
    }
    if (keys.length === 1) return keys[0];
    return '';
  }

  /** UnitLoadoutResolver.get_role_default_weapon_slugs */
  getRoleDefaultWeaponSlugs(unitName: string, roleSlug: string): string[] {
    const unitSlug = slug(unitName);
    if (unitSlug === '' || roleSlug === '') return [];
    const perModel = own(this.index.defaults_by_unit_model, unitSlug) ? this.index.defaults_by_unit_model[unitSlug] : null;
    if (!perModel || !own(perModel, roleSlug)) return [];
    const out: string[] = [];
    for (const id of perModel[roleSlug]) {
      const s = stripUnitSuffix(str(id), unitSlug);
      if (s !== '' && !out.includes(s)) out.push(s);
    }
    return out;
  }

  /** UnitLoadoutResolver.get_wargear_options (the index's own arrays; do not mutate). */
  getWargearOptions(unitName: string): readonly WargearOption[] {
    const unitSlug = slug(unitName);
    if (unitSlug === '') return [];
    return this.optionsOf(unitSlug);
  }

  /** UnitLoadoutResolver.get_model_roles (the index's own array; do not mutate). */
  getModelRoles(unitName: string): readonly ModelRole[] {
    const unitSlug = slug(unitName);
    if (unitSlug === '') return [];
    return own(this.index.roles_by_unit, unitSlug) ? this.index.roles_by_unit[unitSlug] : [];
  }

  private optionsOf(uid: string): readonly WargearOption[] {
    return own(this.index.options_by_unit, uid) ? this.index.options_by_unit[uid] : [];
  }

  private kitFitsMenu(uidSlug: string, menu: Set<string>, tolerant = false): boolean {
    const raw = own(this.index.defaults_by_unit, uidSlug) ? this.index.defaults_by_unit[uidSlug] : null;
    if (!raw || raw.length === 0) return false;
    for (const id of raw) {
      const s = stripUnitSuffix(str(id), uidSlug);
      if (s === '' || menu.has(s)) continue;
      if (!tolerant) return false;
      let found = menu.has(s + 's');
      if (!found) {
        for (const m of menu) {
          if (m.endsWith('-' + s)) {
            found = true;
            break;
          }
        }
      }
      if (!found) return false;
    }
    return true;
  }

  private sm11eSilentDefaultKit(unit: Dict, meta: Dict, weapons: unknown[]): unknown[] {
    const wargear = get<unknown>(meta, 'wargear', []);
    if (this.edition < 11 || !(Array.isArray(wargear) && wargear.length === 0)) return [];
    const kws = get<unknown>(meta, 'keywords', []);
    if (!(Array.isArray(kws) && kws.some((k) => toUpper(str(k)) === 'ADEPTUS ASTARTES'))) return [];
    const unitSlug = slug(this.datasheetKey(unit));
    const raw = own(this.index.defaults_by_unit, unitSlug) ? this.index.defaults_by_unit[unitSlug] : [];
    if (raw.length === 0) return [];
    const menu = menuSlugs(weapons);
    const kit = new Set<string>();
    for (const id of raw) {
      const s = stripUnitSuffix(str(id), unitSlug);
      if (s === '') continue;
      if (!menu.has(s)) return [];
      kit.add(s);
    }
    const out: unknown[] = [];
    for (const w of weapons) {
      if (!isDict(w)) continue;
      const wname = str(get(w, 'name', ''));
      if (kit.has(slug(wname)) || kit.has(slug(baseName(wname))) || str(get(w, 'granted_by', '')) !== '') out.push(w);
    }
    return out;
  }

  private codexDefaultKitSlugs(unit: Dict): Set<string> {
    const out = new Set<string>();
    if (modelsOf(unit).length !== 1) return out;
    const unitSlug = slug(str(get(metaOf(unit), 'name', '')));
    if (unitSlug === '' || !own(this.index.codex_kit_units, unitSlug)) return out;
    const perModel = own(this.index.defaults_by_unit_model, unitSlug) ? this.index.defaults_by_unit_model[unitSlug] : null;
    if (!perModel) return out;
    const vals = Object.values(perModel);
    if (vals.length !== 1) return out;
    for (const id of vals[0]) out.add(stripUnitSuffix(str(id), unitSlug));
    return out;
  }

  private baseKitSlugs(unit: Dict, meta: Dict, weapons: unknown[], selected: readonly string[]): string[] {
    const unitSlug = slug(this.datasheetKey(unit));
    if (unitSlug === '') return [];
    const raw = own(this.index.defaults_by_unit, unitSlug) ? this.index.defaults_by_unit[unitSlug] : [];
    if (raw.length === 0) return [];
    const defaults: string[] = [];
    for (const id of raw) {
      const s = stripUnitSuffix(str(id), unitSlug);
      if (s !== '' && !defaults.includes(s)) defaults.push(s);
    }
    if (modelsOf(unit).length !== 1) return defaults;

    const typeOf = weaponTypeIndex(weapons);
    const tOf = (s: string): string => str(typeOf.get(s) ?? '');
    const selectedByType = new Map<string, number>();
    for (const s of selected) selectedByType.set(tOf(s), (selectedByType.get(tOf(s)) ?? 0) + 1);
    const defaultsByType = new Map<string, number>();
    for (const s of defaults) defaultsByType.set(tOf(s), (defaultsByType.get(tOf(s)) ?? 0) + 1);

    const replaced = new Set<string>();
    const optionRows = unitSlug.endsWith(LEGACY_SLUG_SUFFIX) ? [] : this.optionsOf(unitSlug);
    const wargearItems = new Set(parseWargearSlugs(get(meta, 'wargear', [])));
    const sel = new Set(selected);
    for (const opt of optionRows) {
      let taken = false;
      for (const bundle of opt.bundles) for (const b of bundle) if ((sel.has(b) || wargearItems.has(b)) && !defaults.includes(b)) taken = true;
      if (taken) for (const r of opt.replaces) if (!sel.has(r)) replaced.add(r);
    }
    const kept: string[] = [];
    for (const s of defaults) {
      if (sel.has(s)) continue;
      if (replaced.has(s)) continue;
      const t = tOf(s);
      const nSel = selectedByType.get(t) ?? 0;
      if (nSel > 0 && nSel === (defaultsByType.get(t) ?? 0)) continue;
      kept.push(s);
    }
    return kept;
  }
}

/** _menu_slugs: every slug a weapon menu answers to (full and base names). */
export function menuSlugs(weapons: unknown): Set<string> {
  const out = new Set<string>();
  if (!Array.isArray(weapons)) return out;
  for (const w of weapons) {
    if (!isDict(w)) continue;
    const wname = str(get(w, 'name', ''));
    if (wname === '') continue;
    out.add(slug(wname));
    out.add(slug(baseName(wname)));
  }
  return out;
}

/** _weapon_type_index: slug (full, then base if new) -> lower-cased type. */
function weaponTypeIndex(weapons: unknown[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const w of weapons) {
    if (!isDict(w)) continue;
    const wname = str(get(w, 'name', ''));
    const t = toLower(str(get(w, 'type', '')));
    out.set(slug(wname), t);
    const b = slug(baseName(wname));
    if (!out.has(b)) out.set(b, t);
  }
  return out;
}

/**
 * "Nx " count prefix of a wargear part: [count, rest] when the first word is
 * <int>x, else null. Shared shape of the three wargear parsers.
 */
export function splitCount(txt: string): [number, string] | null {
  const space = txt.indexOf(' ');
  if (space <= 0) return null;
  const head = txt.slice(0, space);
  if (!head.endsWith('x') || !isValidInt(head.slice(0, -1))) return null;
  return [Number.parseInt(head.slice(0, -1), 10), txt.slice(space + 1)];
}

/** _parse_wargear_slugs: "1x Deff rolla" -> "deff-rolla"; "2x Loota (KMB)" -> "loota". */
export function parseWargearSlugs(wargear: unknown): string[] {
  const out: string[] = [];
  if (!Array.isArray(wargear)) return out;
  for (const entry of wargear) {
    for (const part of str(entry).split(',')) {
      let txt = stripEdges(part);
      if (txt === '') continue;
      const c = splitCount(txt);
      if (c) txt = stripEdges(c[1]);
      const paren = txt.indexOf('(');
      if (paren > 0) txt = stripEdges(txt.slice(0, paren));
      const s = slug(txt);
      if (s !== '' && !out.includes(s)) out.push(s);
    }
  }
  return out;
}

