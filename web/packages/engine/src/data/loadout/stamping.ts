// Per-model loadout resolution from 40k/autoloads/RulesEngine.gd (MA-LOADOUT):
// _get_model_weapon_ids, _ensure_loadout_resolved, _resolve_single_model_loadout,
// _model_allows_weapon(s), _role_weapon_menus, _kits_match_weapons,
// _role_menu_allows, _resolve_type_loadout, _resolve_type_from_datasheet_defaults,
// _datasheet_model_kits, _positional_roles(_fill_from_last),
// get_special_weapon_model_ids, _loadout_signature, get_unit_weapons,
// attached_unit_component_ids / attached_character_ids, _generate_weapon_id.
//
// Mutates units in place exactly as Godot does (stamps `_loadout_version`,
// `_loadout_checked` on the unit and `ranged_loadout` / `melee_loadout` on its
// models). Godot's "[MA-LOADOUT]" log lines are not reproduced.
//
// Not ported here: get_weapon_profile (needs AbilityRegistry.from_weapon /
// to_display_string and _parse_damage: rules-engine work).
import { bool, erase, get, godotSort, has, inArr, int, isDict, isValidInt, str, stringLess, stripEdges, toLower, toUpper } from './gd.ts';
import type { Dict } from './gd.ts';
import type { LoadoutResolver } from './resolver.ts';
import { godotDefectOn } from '../../engine/defects.ts';

/** RulesEngine.LOADOUT_RESOLVER_VERSION */
export const LOADOUT_RESOLVER_VERSION = 3;

/** RulesEngine.WEAPON_PROFILES / UNIT_WEAPONS (src/data/generated/loadout-legacy-weapons.json). */
export interface LegacyWeaponTables {
  WEAPON_PROFILES: { [id: string]: Dict };
  UNIT_WEAPONS: { [unitId: string]: { [modelId: string]: string[] } };
}

export interface LoadoutContext {
  resolver: LoadoutResolver;
  legacy?: LegacyWeaponTables;
}

const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});
const arrOr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const metaOf = (u: Dict): Dict => dictOr(get(u, 'meta', {}));
const modelsOf = (u: Dict): Dict[] => arrOr(get(u, 'models', [])) as Dict[];
const profilesOf = (u: Dict): Dict => dictOr(get(metaOf(u), 'model_profiles', {}));
const typeKey = (v: unknown): string | null => (typeof v === 'string' ? v : null);

const weaponIdCache = new Map<string, string>();

/** RulesEngine._generate_weapon_id (memoised like Godot; pure). */
export function generateWeaponId(weaponName: string, weaponType = ''): string {
  const key = weaponName + '\u0001' + weaponType;
  const hit = weaponIdCache.get(key);
  if (hit !== undefined) return hit;
  let id = toLower(weaponName);
  id = id.replaceAll(' ', '_').replaceAll('-', '_').replaceAll('–', '_').replaceAll("'", '');
  if (weaponType !== '') id += '_' + toLower(weaponType);
  weaponIdCache.set(key, id);
  return id;
}

/** What decides how a weapon's attacks resolve, in one string (the order of its rules does not matter). */
function weaponSignature(w: Dict): string {
  const rules = String(get<unknown>(w, 'special_rules', '') ?? '').toLowerCase().split(',').map((r) => r.trim()).filter((r) => r !== '').sort();
  const words = (arrOr(get(w, 'keywords', [])) as unknown[]).map((k) => String(k).toLowerCase()).sort();
  const values = ['type', 'range', 'attacks', 'ballistic_skill', 'weapon_skill', 'strength', 'ap', 'damage'].map((f) => String(get<unknown>(w, f, '') ?? ''));
  return JSON.stringify([values, rules, words, get<unknown>(w, 'abilities', [])]);
}

function weaponOfId(unit: Dict, weaponId: string): Dict | null {
  for (const w of arrOr(get(metaOf(unit), 'weapons', [])) as Dict[]) {
    const name = String(get<unknown>(w, 'name', ''));
    if (generateWeaponId(name, String(get<unknown>(w, 'type', ''))) === weaponId || generateWeaponId(name) === weaponId || name === weaponId) return w;
  }
  return null;
}

/**
 * LEADER-WEAPON: the id an attached character's weapon goes by in its Attached unit: "<character>~<id>" when a unit looked
 * up before it (the bodyguard, an earlier character) has a weapon of that id with other characteristics, else the id itself.
 */
function ownWeaponId(weaponId: string, owner: Dict, ownerId: string, before: readonly Dict[]): string {
  const mine = weaponOfId(owner, weaponId);
  if (mine === null) return weaponId;
  for (const other of before) {
    const theirs = weaponOfId(other, weaponId);
    if (theirs !== null) return weaponSignature(theirs) === weaponSignature(mine) ? weaponId : `${ownerId}~${weaponId}`;
  }
  return weaponId;
}

/** RulesEngine._get_model_weapon_ids(unit, model, "Ranged" | "Melee") */
export function getModelWeaponIds(unit: Dict, model: Dict, weaponTypeFilter: string): string[] {
  const weaponsData = arrOr(get(metaOf(unit), 'weapons', []));
  const mp = profilesOf(unit);
  const mt = get<unknown>(model, 'model_type', '');
  const mtk = typeKey(mt);
  const useProfile = Object.keys(mp).length > 0 && mt !== '' && mtk !== null && has(mp, mtk);
  const allowed = useProfile ? arrOr(get(dictOr(mp[mtk!]), 'weapons', [])) : [];
  const tf = toLower(weaponTypeFilter);
  const rr = get<unknown>(model, 'ranged_loadout', null);
  const rm = get<unknown>(model, 'melee_loadout', null);
  const useRR = tf === 'ranged' && Array.isArray(rr);
  const useRM = tf === 'melee' && Array.isArray(rm);
  const ids: string[] = [];
  for (const weapon of weaponsData) {
    const w = weapon as Dict;
    const wtype = str(get(w, 'type', ''));
    if (toLower(wtype) !== tf) continue;
    const wname = str(get(w, 'name', ''));
    const granted = str(get(w, 'granted_by', '')) !== '';
    if (granted) {
      // carried whatever the loadout says
    } else if (useRR) {
      if (!inArr(rr as unknown[], wname)) continue;
    } else if (useRM) {
      if (!inArr(rm as unknown[], wname)) continue;
    } else if (useProfile && !inArr(allowed, wname)) continue;
    const id = generateWeaponId(wname, wtype);
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** RulesEngine._ensure_loadout_resolved (in place). */
export function ensureLoadoutResolved(unit: Dict, ctx: LoadoutContext): void {
  if (int(get(unit, '_loadout_version', 0)) >= LOADOUT_RESOLVER_VERSION) return;
  unit._loadout_version = LOADOUT_RESOLVER_VERSION;
  unit._loadout_checked = true;
  if (modelsOf(unit).length < 2) {
    resolveSingleModelLoadout(unit, ctx);
    return;
  }
  resolveTypeLoadout(unit, 'Ranged', 'ranged_loadout', ctx);
  resolveTypeLoadout(unit, 'Melee', 'melee_loadout', ctx);
}

function resolveSingleModelLoadout(unit: Dict, ctx: LoadoutContext): void {
  const models = modelsOf(unit);
  if (models.length !== 1) return;
  const menu = get<unknown>(metaOf(unit), 'weapons', []);
  if (!Array.isArray(menu) || menu.length === 0) return;
  const equipped = ctx.resolver.getEquippedWeapons(unit);
  if (equipped.length >= menu.length) return;
  for (const [typeName, key] of [['Ranged', 'ranged_loadout'], ['Melee', 'melee_loadout']]) {
    const tfl = toLower(typeName);
    const menuNames: string[] = [];
    for (const w of menu) {
      if (isDict(w) && toLower(str(get(w, 'type', ''))) === tfl) {
        const n = str(get(w, 'name', ''));
        if (!menuNames.includes(n)) menuNames.push(n);
      }
    }
    const kept: string[] = [];
    for (const w of equipped) {
      if (isDict(w) && toLower(str(get(w, 'type', ''))) === tfl) {
        const n = str(get(w, 'name', ''));
        if (!kept.includes(n)) kept.push(n);
      }
    }
    if (kept.length >= menuNames.length) continue;
    models[0][key] = kept;
  }
}

/** RulesEngine._model_allows_weapon */
export function modelAllowsWeapon(unit: Dict, model: Dict, weaponName: string): boolean {
  const mp = profilesOf(unit);
  const mt = get<unknown>(model, 'model_type', '');
  const mtk = typeKey(mt);
  if (Object.keys(mp).length === 0 || mt === '' || mtk === null || !has(mp, mtk)) return true;
  return inArr(arrOr(get(dictOr(mp[mtk]), 'weapons', [])), weaponName);
}

function modelAllowsWeapons(unit: Dict, model: Dict, names: readonly unknown[]): boolean {
  for (const wn of names) if (!modelAllowsWeapon(unit, model, str(wn))) return false;
  return true;
}

/** RulesEngine._role_weapon_menus: per model index, the slugs its role can hold; null for Godot's {}. */
export function roleWeaponMenus(unit: Dict, ctx: LoadoutContext): Set<string>[] | null {
  const r = ctx.resolver;
  const models = modelsOf(unit);
  const dsKey = r.datasheetKey(unit);
  const positional = positionalRoles(dsKey, models.length, ctx);
  if (positional.length !== models.length || !kitsMatchWeapons(unit, ctx)) return null;
  const options = r.getWargearOptions(dsKey);
  const out: Set<string>[] = [];
  for (let i = 0; i < models.length; i++) {
    const role = r.matchModelRole(dsKey, [str(positional[i])]);
    if (role === '') return null;
    const menu = new Set<string>();
    for (const sl of r.getRoleDefaultWeaponSlugs(dsKey, role)) menu.add(str(sl));
    for (const opt of options) {
      const rf = str(opt.role);
      if (rf !== '' && rf !== role) continue;
      for (const bundle of opt.bundles) for (const b of bundle) menu.add(str(b));
    }
    out.push(menu);
  }
  return models.length === 0 ? null : out;
}

/** RulesEngine._kits_match_weapons */
export function kitsMatchWeapons(unit: Dict, ctx: LoadoutContext): boolean {
  const r = ctx.resolver;
  const names = new Set<string>();
  for (const w of arrOr(get(metaOf(unit), 'weapons', []))) {
    if (!isDict(w)) continue;
    const n = str(get(w, 'name', ''));
    names.add(r.slugify(n));
    names.add(r.slugify(r.baseWeaponName(n)));
  }
  const dsKey = r.datasheetKey(unit);
  const roles = r.getModelRoles(dsKey);
  if (roles.length === 0) return false;
  for (const role0 of roles) {
    const role = r.slugify(str(role0.name));
    const kit = r.getRoleDefaultWeaponSlugs(dsKey, role);
    if (kit.length === 0) return false;
    for (const sl of kit) if (!names.has(str(sl))) return false;
  }
  return true;
}

function roleMenuAllows(menus: Set<string>[], mi: number, weaponName: string, ctx: LoadoutContext): boolean {
  const menu = menus[mi] ?? new Set<string>();
  const r = ctx.resolver;
  return menu.has(r.slugify(weaponName)) || menu.has(r.slugify(r.baseWeaponName(weaponName)));
}

/** "Nx name" -> [count text, name] (no paren stripping), as _resolve_type_loadout reads wargear. */
function resolveTypeLoadout(unit: Dict, typeFilter: string, loadoutKey: string, ctx: LoadoutContext): void {
  const r = ctx.resolver;
  const meta = metaOf(unit);
  const models = modelsOf(unit);
  const tfl = toLower(typeFilter);
  const typeNames = new Set<string>();
  const fullSlug = new Map<string, string>();
  const baseGroup = new Map<string, string[]>();
  for (const w0 of arrOr(get(meta, 'weapons', []))) {
    const w = w0 as Dict;
    if (toLower(str(get(w, 'type', ''))) === tfl) {
      const wn = str(get(w, 'name', ''));
      typeNames.add(wn);
      fullSlug.set(r.slugify(wn), wn);
      const bs = r.slugify(r.baseWeaponName(wn));
      const grp = baseGroup.get(bs) ?? [];
      if (!grp.includes(wn)) grp.push(wn);
      baseGroup.set(bs, grp);
    }
  }
  if (typeNames.size === 0) return;

  let overReports = false;
  for (const m of models) {
    if (getModelWeaponIds(unit, m, typeFilter).length > 1) {
      overReports = true;
      break;
    }
  }
  if (!overReports) return;

  const counts = new Map<string, number>();
  let total = 0;
  const gunNames = new Map<string, string[]>();
  for (const entry of arrOr(get(meta, 'wargear', []))) {
    for (const part of str(entry).split(',')) {
      const txt = stripEdges(part);
      const space = txt.indexOf(' ');
      if (space <= 0) continue;
      const head = txt.slice(0, space);
      if (!head.endsWith('x')) continue;
      const numStr = head.slice(0, -1);
      if (!isValidInt(numStr)) continue;
      const name = stripEdges(txt.slice(space + 1));
      let key = '';
      if (typeNames.has(name)) {
        key = name;
        gunNames.set(key, [name]);
      } else {
        const s = r.slugify(name);
        if (fullSlug.has(s)) {
          key = fullSlug.get(s)!;
          gunNames.set(key, [key]);
        } else if (baseGroup.has(s)) {
          const grp = baseGroup.get(s)!;
          key = r.baseWeaponName(grp[0]);
          gunNames.set(key, grp.slice());
        }
      }
      if (key !== '') {
        const n = Number.parseInt(numStr, 10);
        counts.set(key, (counts.get(key) ?? 0) + n);
        total += n;
      }
    }
  }

  const modelCount = models.length;
  if (counts.size === 0) {
    resolveTypeFromDatasheetDefaults(unit, typeFilter, loadoutKey, ctx);
    return;
  }
  const distinct = [...counts.keys()];

  // CASE A
  if (total === modelCount) {
    const ordered = godotSort(distinct.slice(), (a, b) => counts.get(a)! < counts.get(b)!);
    const assigned = new Map<number, string>();
    const used = new Set<number>();
    const roleMenu = roleWeaponMenus(unit, ctx);
    for (const name of ordered) {
      for (let k = 0; k < counts.get(name)!; k++) {
        let placed = false;
        for (let mi = 0; mi < modelCount; mi++) {
          if (used.has(mi)) continue;
          if (roleMenu && !roleMenuAllows(roleMenu, mi, name, ctx)) continue;
          if (modelAllowsWeapons(unit, models[mi], gunNames.get(name)!)) {
            used.add(mi);
            assigned.set(mi, name);
            placed = true;
            break;
          }
        }
        if (!placed) {
          resolveTypeFromDatasheetDefaults(unit, typeFilter, loadoutKey, ctx);
          return;
        }
      }
    }
    for (let mi = 0; mi < modelCount; mi++) models[mi][loadoutKey] = gunNames.get(assigned.get(mi)!)!.slice();
    return;
  }

  // CASE B
  let uniform = true;
  for (const name of distinct) {
    if (counts.get(name) !== modelCount) {
      uniform = false;
      break;
    }
  }
  if (uniform && total === distinct.length * modelCount) {
    const gunSet: string[] = [];
    for (const name of distinct) for (const pn of gunNames.get(name)!) if (!gunSet.includes(pn)) gunSet.push(pn);
    for (const m of models) for (const name of gunSet) if (!modelAllowsWeapon(unit, m, name)) return;
    for (const m of models) m[loadoutKey] = gunSet.slice();
    return;
  }

  // CASE C
  if (distinct.length === 1 && total < modelCount) {
    const name = distinct[0];
    let allAllowed = true;
    for (const m of models) {
      if (!modelAllowsWeapons(unit, m, gunNames.get(name)!)) {
        allAllowed = false;
        break;
      }
    }
    if (allAllowed) {
      for (const m of models) m[loadoutKey] = gunNames.get(name)!.slice();
      return;
    }
    resolveTypeFromDatasheetDefaults(unit, typeFilter, loadoutKey, ctx);
    return;
  }
  resolveTypeFromDatasheetDefaults(unit, typeFilter, loadoutKey, ctx);
}

function resolveTypeFromDatasheetDefaults(unit: Dict, typeFilter: string, loadoutKey: string, ctx: LoadoutContext): boolean {
  const r = ctx.resolver;
  const meta = metaOf(unit);
  const models = modelsOf(unit);
  const tlow = toLower(typeFilter);
  const typeWeaponNames: string[] = [];
  for (const w of arrOr(get(meta, 'weapons', []))) {
    if (!isDict(w)) continue;
    if (toLower(str(get(w, 'type', ''))) === tlow) {
      const n = str(get(w, 'name', ''));
      if (n !== '' && !typeWeaponNames.includes(n)) typeWeaponNames.push(n);
    }
  }
  if (typeWeaponNames.length === 0) return false;
  const kits = datasheetModelKits(unit, ctx);
  if (kits.length === 0) return false;
  const picks: string[][] = [];
  let anyPick = false;
  const kitsTrusted = kitsMatchWeapons(unit, ctx);
  for (let i = 0; i < models.length; i++) {
    const allowed: string[] = [];
    let kitHasType = false;
    for (const wname of typeWeaponNames) {
      const sFull = r.slugify(wname);
      const sBase = r.slugify(r.baseWeaponName(wname));
      if (!(kits[i].includes(sFull) || kits[i].includes(sBase))) continue;
      kitHasType = true;
      if (modelAllowsWeapon(unit, models[i], wname)) allowed.push(wname);
    }
    if (allowed.length === 0 && (kitHasType || !kitsTrusted)) return false;
    if (allowed.length > 0) anyPick = true;
    picks.push(allowed);
  }
  if (!anyPick) return false;
  let narrowed = false;
  for (let i = 0; i < models.length; i++) {
    if (picks[i].length < getModelWeaponIds(unit, models[i], typeFilter).length) {
      narrowed = true;
      break;
    }
  }
  if (!narrowed) return false;
  for (let i = 0; i < models.length; i++) models[i][loadoutKey] = picks[i];
  return true;
}

/** RulesEngine._datasheet_model_kits: per model, weapon-id slugs; [] = cannot tell. */
export function datasheetModelKits(unit: Dict, ctx: LoadoutContext): string[][] {
  const r = ctx.resolver;
  const meta = metaOf(unit);
  const models = modelsOf(unit);
  const uname = str(get(meta, 'name', ''));
  if (models.length === 0 || uname === '') return [];
  const datasheetSlugs = new Set<string>();
  for (const w of arrOr(get(meta, 'weapons', []))) {
    if (!isDict(w)) continue;
    const n = str(get(w, 'name', ''));
    if (n === '') continue;
    datasheetSlugs.add(r.slugify(n));
    datasheetSlugs.add(r.slugify(r.baseWeaponName(n)));
  }
  const dsKey = r.datasheetKey(unit);
  const mp = dictOr(get(meta, 'model_profiles', {}));
  const positional = positionalRoles(dsKey, models.length, ctx);
  const roleOf: string[] = [];
  const kits: string[][] = [];
  for (let i = 0; i < models.length; i++) {
    const modelType = str(get(models[i], 'model_type', ''));
    const roleNames: string[] = [];
    if (modelType !== '') {
      roleNames.push(modelType);
      if (has(mp, modelType)) {
        const label = str(get(dictOr(mp[modelType]), 'label', ''));
        if (label !== '') roleNames.push(label);
      }
    }
    if (i < positional.length) roleNames.push(str(positional[i]));
    const role = r.matchModelRole(dsKey, roleNames);
    if (role === '') return [];
    const kit = r.getRoleDefaultWeaponSlugs(dsKey, role);
    if (kit.length === 0) return [];
    roleOf.push(role);
    kits.push(kit.slice());
  }

  const optionItemSlugs = new Set<string>();
  for (const opt of r.getWargearOptions(dsKey)) for (const bundle of opt.bundles) for (const b of bundle) optionItemSlugs.add(str(b));
  const wargearCounts = new Map<string, number>();
  for (const entry of arrOr(get(meta, 'wargear', []))) {
    for (const part of str(entry).split(',')) {
      let txt = stripEdges(part);
      if (txt === '') continue;
      let count = -1;
      const space = txt.indexOf(' ');
      if (space > 0) {
        const head = txt.slice(0, space);
        if (head.endsWith('x') && isValidInt(head.slice(0, -1))) {
          count = Number.parseInt(head.slice(0, -1), 10);
          txt = stripEdges(txt.slice(space + 1));
        }
      }
      const paren = txt.indexOf('(');
      if (paren > 0) txt = stripEdges(txt.slice(0, paren));
      const s = r.slugify(txt);
      if (s === '' || !(datasheetSlugs.has(s) || optionItemSlugs.has(s))) continue;
      if (count < 0 || (wargearCounts.get(s) ?? 0) < 0) wargearCounts.set(s, -1);
      else wargearCounts.set(s, (wargearCounts.get(s) ?? 0) + count);
    }
  }

  const options = r.getWargearOptions(dsKey);
  const grantCounts = new Map<string, number>();
  for (const option of options) for (const bundle of option.bundles) for (const s of bundle) grantCounts.set(s, (grantCounts.get(s) ?? 0) + 1);
  const kws = arrOr(get(meta, 'keywords', []));
  const sm11eKits = r.edition >= 11 && kws.some((k) => toUpper(str(k)) === 'ADEPTUS ASTARTES');
  const sm11eSingleRoles: string[] = [];
  if (sm11eKits) {
    const smRoles = r.getModelRoles(dsKey);
    if (smRoles.length > 1) {
      for (const ro of smRoles) if (int(ro.min) === 1 && int(ro.max) === 1) sm11eSingleRoles.push(r.slugify(str(ro.name)));
    }
  }

  const swapped = new Set<number>();
  for (const option of options) {
    const roleFilter = str(option.role);
    const replaces = option.replaces;
    let candidates: number[] = [];
    for (let i = 0; i < models.length; i++) {
      if (replaces.length === 0) {
        if (swapped.has(i)) continue;
      } else {
        let stillHas = true;
        for (const gone of replaces) {
          if (!kits[i].includes(gone)) {
            stillHas = false;
            break;
          }
        }
        if (!stillHas) continue;
      }
      if (roleFilter !== '' && roleOf[i] !== roleFilter) continue;
      candidates.push(i);
    }
    if (candidates.length === 0) continue;
    if (sm11eKits && roleFilter === '') {
      const bulk = candidates.filter((ci) => !sm11eSingleRoles.includes(roleOf[ci]));
      const singles = candidates.filter((ci) => sm11eSingleRoles.includes(roleOf[ci]));
      candidates = bulk.concat(singles);
    }
    for (const bundle of option.bundles) {
      const evidence: string[] = [];
      for (const s of bundle) {
        if (!wargearCounts.has(s)) continue;
        if (kits[candidates[0]].includes(s)) continue;
        if ((grantCounts.get(s) ?? 0) > 1) continue;
        evidence.push(s);
      }
      if (evidence.length === 0) continue;
      let n = -1;
      for (const s of evidence) {
        const c = wargearCounts.get(s)!;
        if (c < 0) return [];
        n = Math.max(n, c);
      }
      if (n <= 0) continue;
      let cap = int(option.max_count);
      const perN = int(option.per_n_models);
      if (perN > 0) cap = Math.floor(models.length / perN);
      if (cap >= 0 && n > cap) return [];
      if (n > candidates.length) return [];
      for (let k = 0; k < n; k++) {
        const idx = candidates[k];
        const kit = kits[idx];
        for (const gone of option.replaces) erase(kit, gone);
        for (const gained of bundle) if (!kit.includes(gained)) kit.push(gained);
        swapped.add(idx);
      }
      candidates = candidates.slice(n);
      if (candidates.length === 0) break;
    }
  }

  if (sm11eKits) {
    for (const [s, want] of wargearCounts) {
      if (want <= 0 || (grantCounts.get(s) ?? 0) <= 1) continue;
      let have = 0;
      for (const kit of kits) if (kit.includes(s)) have++;
      for (const option of options) {
        if (have >= want) break;
        let ambBundle: string[] = [];
        for (const bundle of option.bundles) if (bundle.includes(s)) ambBundle = bundle;
        if (ambBundle.length === 0) continue;
        let cap2 = int(option.max_count);
        const perN2 = int(option.per_n_models);
        if (perN2 > 0) cap2 = Math.floor(models.length / perN2);
        let taken = 0;
        for (let i = 0; i < models.length; i++) {
          if (have >= want || (cap2 >= 0 && taken >= cap2)) break;
          const rf = str(option.role);
          if (rf !== '' && roleOf[i] !== rf) continue;
          if (kits[i].includes(s)) continue;
          let okR = true;
          for (const gone of option.replaces) if (!kits[i].includes(gone)) okR = false;
          if (!okR || (option.replaces.length === 0 && swapped.has(i))) continue;
          const kit2 = kits[i];
          for (const gone of option.replaces) erase(kit2, gone);
          for (const gained of ambBundle) if (!kit2.includes(gained)) kit2.push(gained);
          swapped.add(i);
          have++;
          taken++;
        }
      }
    }
  }

  for (const s of wargearCounts.keys()) {
    if (!kits.some((kit) => kit.includes(s))) return [];
  }
  return kits;
}

/** RulesEngine._positional_roles_fill_from_last */
function positionalRolesFillFromLast(roles: readonly Dict[], modelCount: number): string[] {
  const counts: number[] = [];
  let total = 0;
  for (const ro of roles) {
    counts.push(int(get(ro, 'min', 0)));
    total += int(get(ro, 'min', 0));
  }
  let rest = modelCount - total;
  const last = roles.length - 1;
  if (last < 0 || rest <= 0) return [];
  const maxOf = (ro: Dict): number => int(get(ro, 'max', get(ro, 'min', 0)));
  const lastRoom = maxOf(roles[last]) - counts[last];
  if (rest <= lastRoom) return [];
  for (let k = last; k >= 0; k--) {
    const room = maxOf(roles[k]) - counts[k];
    const add = Math.min(Math.max(room, 0), rest);
    counts[k] += add;
    rest -= add;
    if (rest === 0) break;
  }
  if (rest !== 0) return [];
  const out: string[] = [];
  for (let k = 0; k < roles.length; k++) for (let j = 0; j < counts[k]; j++) out.push(str(get(roles[k], 'name', '')));
  return out;
}

/** RulesEngine._positional_roles: role name per model index when the split is forced, else []. */
export function positionalRoles(unitName: string, modelCount: number, ctx: LoadoutContext): string[] {
  const roles = ctx.resolver.getModelRoles(unitName) as unknown as readonly Dict[];
  if (roles.length === 0 || modelCount <= 0) return [];
  const mnOf = (ro: Dict): number => int(get(ro, 'min', 0));
  const mxOf = (ro: Dict): number => int(get(ro, 'max', mnOf(ro)));
  let openEnded = 0;
  let minTotal = 0;
  for (const ro of roles) {
    minTotal += mnOf(ro);
    if (mxOf(ro) > mnOf(ro)) openEnded++;
  }
  if (openEnded > 1) {
    if (minTotal <= 0 || modelCount % minTotal !== 0) return positionalRolesFillFromLast(roles, modelCount);
    const mult = Math.trunc(modelCount / minTotal);
    const outScaled: string[] = [];
    for (const ro of roles) {
      if (mnOf(ro) * mult > mxOf(ro)) return positionalRolesFillFromLast(roles, modelCount);
      for (let j = 0; j < mnOf(ro) * mult; j++) outScaled.push(str(get(ro, 'name', '')));
    }
    return outScaled.length === modelCount ? outScaled : [];
  }
  let flexible = -1;
  let fixedTotal = 0;
  const counts: number[] = [];
  roles.forEach((ro, i) => {
    counts.push(mnOf(ro));
    if (mxOf(ro) > mnOf(ro)) flexible = i;
    else fixedTotal += mnOf(ro);
  });
  if (flexible < 0) {
    if (fixedTotal !== modelCount) return [];
  } else {
    const remainder = modelCount - fixedTotal;
    const fr = roles[flexible];
    if (remainder < mnOf(fr) || remainder > int(get(fr, 'max', mnOf(fr)))) return [];
    counts[flexible] = remainder;
  }
  const out: string[] = [];
  roles.forEach((ro, i) => {
    for (let j = 0; j < counts[i]; j++) out.push(str(get(ro, 'name', '')));
  });
  return out.length === modelCount ? out : [];
}

/** RulesEngine._loadout_signature */
export function loadoutSignature(loadout: readonly unknown[]): string {
  return godotSort(loadout.map(str), stringLess).join('|');
}

/** RulesEngine.get_special_weapon_model_ids (resolves the unit in place first). */
export function getSpecialWeaponModelIds(unit: Dict, ctx: LoadoutContext): string[] {
  const models = modelsOf(unit);
  if (models.length < 2) return [];
  ensureLoadoutResolved(unit, ctx);
  const sigOf = new Map<string, string>();
  const sigCounts = new Map<string, number>();
  for (const m of models) {
    if (!bool(get(m, 'alive', true))) continue;
    const sig = loadoutSignature(getModelWeaponIds(unit, m, 'Ranged'));
    sigOf.set(str(get(m, 'id', '')), sig);
    sigCounts.set(sig, (sigCounts.get(sig) ?? 0) + 1);
  }
  if (sigCounts.size <= 1) return [];
  let majoritySig = '';
  let majorityN = -1;
  for (const [s, n] of sigCounts) {
    if (n > majorityN) {
      majorityN = n;
      majoritySig = s;
    }
  }
  const out: string[] = [];
  for (const [mid, sig] of sigOf) if (sig !== majoritySig) out.push(mid);
  return out;
}

// Allocation-free reads (perf, not in Godot): for...in with an own-key filter visits exactly
// Object.keys' keys in the same order (nothing writes the dict during the scan), and the frozen
// EMPTY / EMPTY_ARR defaults stand in for per-call `{}` / `[]` literals that are only read.
const EMPTY_DICT: Dict = Object.freeze({}) as Dict;
const EMPTY_LIST: readonly unknown[] = Object.freeze([]);
function hasOwnKeyDict(d: object): boolean {
  for (const k in d) if (Object.prototype.hasOwnProperty.call(d, k)) return true;
  return false;
}

/** RulesEngine.attached_unit_component_ids */
export function attachedUnitComponentIds(unitId: string, board: Dict): string[] {
  // Allocation-free reads (perf, not in Godot): see hasOwnKeyDict / EMPTY_DICT.
  const units = dictOr(get(board, 'units', EMPTY_DICT));
  const out = [unitId];
  const unit = dictOr(get(units, unitId, EMPTY_DICT));
  if (!hasOwnKeyDict(unit)) return out;
  for (const cid of arrOr(get(dictOr(get(unit, 'attachment_data', EMPTY_DICT)), 'attached_characters', EMPTY_LIST))) {
    const c = str(cid);
    if (has(units, c) && c !== unitId && !out.includes(c)) out.push(c);
  }
  for (const otherId in units) {
    if (!Object.prototype.hasOwnProperty.call(units, otherId)) continue;
    if (otherId === unitId || out.includes(otherId)) continue;
    const back = get<unknown>(dictOr(units[otherId]), 'attached_to', null);
    if (back !== null && back !== undefined && str(back) === unitId) out.push(otherId);
  }
  return out;
}

/** RulesEngine.attached_character_ids */
export function attachedCharacterIds(unitId: string, board: Dict): string[] {
  const out = attachedUnitComponentIds(unitId, board);
  erase(out, unitId);
  return out;
}

/**
 * RulesEngine.get_unit_weapons(unit_id, board): model id -> ranged weapon ids
 * (attached characters as "<char_id>:<model_id>", Firing Deck loans as
 * "<hull_model_id>@fd<i>"). Resolves loadouts on the board's units in place.
 * Godot falls back to GameState.state when `board` is empty; here the board is required.
 */
export function getUnitWeapons(unitId: string, board: Dict, ctx: LoadoutContext): { [modelId: string]: string[] } {
  const units = dictOr(get(board, 'units', {}));
  const unit = dictOr(get(units, unitId, {}));
  // Fixed D-UNIT-WEAPONS (02.04: a unit's weapons are its datasheet's): the debug table only for a unit without weapons
  // of its own. GODOT DEFECT D-UNIT-WEAPONS: any unit that happens to have one of its ids (U_GRETCHIN_A) is armed from
  // it, so models 6-10 of a Gretchin mob never shoot.
  if (ctx.legacy && has(ctx.legacy.UNIT_WEAPONS, unitId) && (godotDefectOn(board, 'D-UNIT-WEAPONS') || arrOr(get(metaOf(unit), 'weapons', [])).length === 0)) return ctx.legacy.UNIT_WEAPONS[unitId];
  if (Object.keys(unit).length === 0) return {};
  ensureLoadoutResolved(unit, ctx);
  const models = modelsOf(unit);
  const result: { [id: string]: string[] } = {};
  for (const m of models) {
    const mid = get<unknown>(m, 'id', '');
    if (mid !== '' && bool(get(m, 'alive', true))) result[str(mid)] = getModelWeaponIds(unit, m, 'Ranged');
  }
  const before: Dict[] = [unit];
  for (const charId of attachedCharacterIds(unitId, { units })) {
    const cu = dictOr(get(units, charId, {}));
    if (Object.keys(cu).length === 0) continue;
    ensureLoadoutResolved(cu, ctx);
    for (const cm of modelsOf(cu)) {
      const cmid = get<unknown>(cm, 'id', '');
      if (cmid === '' || !bool(get(cm, 'alive', true))) continue;
      const ids = getModelWeaponIds(cu, cm, 'Ranged');
      // GODOT DEFECT LEADER-WEAPON (copied): a character's weapon of the bodyguard's id is rolled with the bodyguard's
      // profile. Fixed (02.04, 04.01: each model attacks with its own weapon): it goes by an id of its own.
      result[`${charId}:${str(cmid)}`] = godotDefectOn(board, 'LEADER-WEAPON') ? ids : ids.map((id) => ownWeaponId(id, cu, charId, before));
    }
    before.push(cu);
  }
  const loans = get<unknown>(dictOr(get(unit, 'flags', {})), 'firing_deck_weapons', []);
  if (Array.isArray(loans) && loans.length > 0) {
    let hull = '';
    for (const m of models) {
      if (bool(get(m, 'alive', true)) && get(m, 'id', '') !== '') {
        hull = str(get(m, 'id', ''));
        break;
      }
    }
    if (hull !== '') {
      loans.forEach((loan, i) => {
        const base = str(get(dictOr(loan), 'weapon_id', ''));
        if (base === '') return;
        result[`${hull}@fd${i}`] = [base];
      });
    }
  }
  return result;
}
