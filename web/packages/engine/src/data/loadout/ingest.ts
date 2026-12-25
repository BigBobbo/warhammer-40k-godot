// UnitLoadoutResolver's 40kdc ingest (40k/scripts/UnitLoadoutResolver.gd:
// _ensure_compositions_loaded, _ensure_options_loaded, _ingest_compositions,
// _ingest_options, _alias_entries, _datasheet_name_slug, _name_slug_of_id,
// _slug_list, _name_keyed_ids) — the static indexes Godot builds on first use.
// Runs at build time (src/data/loadout/build.ts); the runtime resolver reads
// the result (src/data/generated/loadout-index.json). The final state does not
// depend on which lazy load Godot happens to run first.
import { bool, get, int, isDict, str } from './gd.ts';
import type { Dict } from './gd.ts';
import { LEGACY_SLUG_SUFFIX, slug, stripUnitSuffix } from './names.ts';

export interface ModelRole {
  name: string;
  min: number;
  max: number;
}

export interface WargearOption {
  replaces: string[];
  bundles: string[][];
  role: string;
  max_count: number;
  any_number: boolean;
  per_n_models: number;
}

/** The resolver's static state after both lazy loads (same key order as Godot). */
export interface LoadoutIndex {
  defaults_by_unit: { [uid: string]: string[] };
  defaults_by_unit_model: { [uid: string]: { [roleSlug: string]: string[] } };
  roles_by_unit: { [uid: string]: ModelRole[] };
  options_by_unit: { [uid: string]: WargearOption[] };
  legacy_frozen_from: { [uid: string]: string };
  codex_kit_units: { [uid: string]: true };
  name_aliases: { [uid: string]: string };
}

/** Parsed 40kdc arrays (null = file missing / not an array, as _read_json_array). */
export interface LoadoutSources {
  compositions: unknown[] | null; // data/40kdc/unitCompositions.json
  wargearOptions: unknown[] | null; // data/40kdc/wargearOptions.json
  legacyCompositions: unknown[] | null; // data/40kdc/legacy/unitCompositions_1.0.19.json
  legacyWargearOptions: unknown[] | null; // data/40kdc/legacy/wargearOptions_1.0.19.json
  weapons: unknown[] | null; // data/40kdc/weapons.json
  units: unknown[] | null; // data/40kdc/units.json
}

const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const own = (d: object, k: string): boolean => Object.prototype.hasOwnProperty.call(d, k);

export function buildLoadoutIndex(src: LoadoutSources): LoadoutIndex {
  const idx: LoadoutIndex = {
    defaults_by_unit: {},
    defaults_by_unit_model: {},
    roles_by_unit: {},
    options_by_unit: {},
    legacy_frozen_from: {},
    codex_kit_units: {},
    name_aliases: {},
  };
  let weaponNameById: Map<string, string> | null = null;
  let unitNameById: Map<string, string> | null = null;

  const nameSlugOfId = (id: string): string => {
    if (!weaponNameById) {
      weaponNameById = new Map();
      for (const w of src.weapons ?? []) {
        if (isDict(w) && str(get(w, 'id', '')) !== '') weaponNameById.set(str(w.id), str(get(w, 'name', '')));
      }
    }
    const n = weaponNameById.get(id) ?? '';
    return n !== '' ? slug(n) : '';
  };
  const datasheetNameSlug = (unitId: string): string => {
    if (!unitNameById) {
      unitNameById = new Map();
      for (const u of src.units ?? []) {
        if (isDict(u) && str(get(u, 'faction_id', '')) === 'adeptus-astartes' && str(get(u, 'source', '')).startsWith('wahapedia-11e')) {
          unitNameById.set(str(get(u, 'id', '')), str(get(u, 'name', '')));
        }
      }
    }
    const n = unitNameById.get(unitId) ?? '';
    return n !== '' ? slug(n) : '';
  };
  const isCodexNameKeyed = (e: Dict): boolean =>
    str(get(e, 'faction_id', '')) === 'adeptus-astartes' && str(get(e, 'source', '')).startsWith('wahapedia-11e');

  const aliasEntries = (parsed: unknown[]): unknown[] => {
    const out: unknown[] = [];
    for (const entry of parsed) {
      if (!isDict(entry)) continue;
      const uid = str(get(entry, 'unit_id', ''));
      if (!own(idx.name_aliases, uid)) continue;
      const e = structuredClone(entry);
      e.unit_id = idx.name_aliases[uid];
      out.push(e);
    }
    return out;
  };

  const ingestCompositions = (parsed: unknown[], suffix: string): void => {
    for (const entry of parsed) {
      if (!isDict(entry)) continue;
      let uid = str(get(entry, 'unit_id', ''));
      if (uid === '') continue;
      uid += suffix;
      const ids: string[] = own(idx.defaults_by_unit, uid) ? idx.defaults_by_unit[uid] : [];
      const variantSeen = own(idx.roles_by_unit, uid) || own(idx.defaults_by_unit_model, uid);
      const nameKeyed = suffix === '' && isCodexNameKeyed(entry);
      if (nameKeyed && !variantSeen) idx.codex_kit_units[uid] = true;
      const nameAlias = nameKeyed ? datasheetNameSlug(uid) : '';
      if (nameAlias !== '' && nameAlias !== uid) idx.name_aliases[uid] = nameAlias;
      const perModel: { [role: string]: string[] } = {};
      const roles: ModelRole[] = [];
      for (const m of arr(get(entry, 'models', []))) {
        if (!isDict(m)) continue;
        const roleSlug = slug(str(get(m, 'name', '')));
        if (roleSlug !== '') {
          roles.push({ name: str(get(m, 'name', '')), min: int(get(m, 'min', 0)), max: int(get(m, 'max', get(m, 'min', 0))) });
        }
        const roleIds: string[] = own(perModel, roleSlug) ? perModel[roleSlug] : [];
        for (const wid of arr(get(m, 'default_weapon_ids', []))) {
          let s = str(wid);
          if (s === '') continue;
          if (nameKeyed) {
            const ns = nameSlugOfId(s);
            if (ns !== '') s = ns;
          }
          if (!ids.includes(s)) ids.push(s);
          if (roleSlug !== '' && !roleIds.includes(s)) roleIds.push(s);
        }
        if (roleSlug !== '' && roleIds.length > 0) perModel[roleSlug] = roleIds;
      }
      if (ids.length > 0) idx.defaults_by_unit[uid] = ids;
      if (!variantSeen) {
        if (Object.keys(perModel).length > 0) idx.defaults_by_unit_model[uid] = perModel;
        if (roles.length > 0) idx.roles_by_unit[uid] = roles;
      }
    }
  };

  const nameKeyedIds = (ids: unknown): string[] => {
    const out: string[] = [];
    if (!Array.isArray(ids)) return out;
    for (const id of ids) {
      const ns = nameSlugOfId(str(id));
      out.push(ns !== '' ? ns : str(id));
    }
    return out;
  };
  const slugList = (ids: unknown, unitSlug: string): string[] => {
    const out: string[] = [];
    if (!Array.isArray(ids)) return out;
    for (const id of ids) {
      const s = stripUnitSuffix(slug(str(id)), unitSlug);
      if (s !== '' && !out.includes(s)) out.push(s);
    }
    return out;
  };

  const ingestOptions = (parsed: unknown[], suffix: string): void => {
    for (const entry of parsed) {
      if (!isDict(entry)) continue;
      let uid = str(get(entry, 'unit_id', ''));
      if (uid === '') continue;
      uid += suffix;
      const bundles: string[][] = [];
      const nk = suffix === '' && isCodexNameKeyed(entry);
      const fixed = get<unknown>(entry, 'replacement', null);
      if (Array.isArray(fixed) && fixed.length > 0) bundles.push(slugList(nk ? nameKeyedIds(fixed) : fixed, uid));
      const choices = get<unknown>(entry, 'replacement_choice', null);
      if (Array.isArray(choices)) {
        for (const choice of choices) {
          if (Array.isArray(choice) && choice.length > 0) bundles.push(slugList(nk ? nameKeyedIds(choice) : choice, uid));
        }
      }
      if (bundles.length === 0) continue;
      let constraint = get<unknown>(entry, 'model_constraint', {});
      if (!isDict(constraint)) constraint = {};
      const options: WargearOption[] = own(idx.options_by_unit, uid) ? idx.options_by_unit[uid] : [];
      const replaces = get<unknown>(entry, 'replaces', []);
      options.push({
        replaces: slugList(nk ? nameKeyedIds(replaces) : replaces, uid),
        bundles,
        role: slug(str(get(constraint, 'model_name', ''))),
        max_count: int(get(constraint, 'max_count', -1)),
        any_number: bool(get(constraint, 'any_number', false)),
        per_n_models: int(get(constraint, 'per_n_models', -1)),
      });
      idx.options_by_unit[uid] = options;
    }
  };

  // _ensure_compositions_loaded
  if (src.compositions) {
    ingestCompositions(src.compositions, '');
    ingestCompositions(aliasEntries(src.compositions), '');
  }
  if (src.legacyCompositions) {
    ingestCompositions(src.legacyCompositions, LEGACY_SLUG_SUFFIX);
    for (const entry of src.legacyCompositions) {
      if (isDict(entry) && str(get(entry, 'frozen_from', '')) !== '') {
        idx.legacy_frozen_from[str(get(entry, 'unit_id', '')) + LEGACY_SLUG_SUFFIX] = str(entry.frozen_from);
      }
    }
  }
  // _ensure_options_loaded (compositions already loaded, so aliases exist)
  if (src.wargearOptions) {
    ingestOptions(src.wargearOptions, '');
    ingestOptions(aliasEntries(src.wargearOptions), '');
  }
  if (src.legacyWargearOptions) ingestOptions(src.legacyWargearOptions, LEGACY_SLUG_SUFFIX);
  return idx;
}
