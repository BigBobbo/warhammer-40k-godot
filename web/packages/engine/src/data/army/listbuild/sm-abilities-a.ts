// SMAbilitiesA.gd list-build half (40k/scripts/codex/space_marines/SMAbilitiesA.gd:68-243,
// 1237-1343): transport keywords, single-model default kits, Relic / Storm /
// Combat Shield at army load.
import { stripEdges } from '../../godot-string.ts';
import { WS, abilityName, deepCopy, foldSm, gdInt, gdStr, get, isDict } from '../godot.ts';
import type { Obj } from '../godot.ts';

/** DATASHEETS (:68). */
export const DATASHEETS: readonly string[] = [
  'apothecary biologis', 'land raider', 'land raider crusader', 'bladeguard veteran squad',
  'captain', 'lieutenant with combi weapon', 'librarian in terminator armour',
  'captain with jump pack', 'firestrike servo turrets', 'drop pod', 'ballistus dreadnought',
  'chaplain on bike', 'chaplain with jump pack', 'storm speeder hammerstrike',
  'chaplain in terminator armour', 'terminator assault squad', 'librarian in phobos armour',
  'storm speeder hailstrike', 'inceptor squad', 'infernus squad', 'iron father feirros',
  'infiltrator squad', 'captain in terminator armour', 'brutalis dreadnought',
  'roboute guilliman', 'thunderhawk gunship', 'techmarine',
  'vanguard veteran squad with jump packs', 'invictor tactical warsuit',
];

/** DEFAULT_KIT (:232). */
export const DEFAULT_KIT: { readonly [k: string]: readonly string[] } = {
  'land raider': ['2x Godhammer Lascannon', '1x Twin Heavy Bolter', '1x Armoured Tracks'],
  'land raider crusader': ['2x Hurricane Bolter', '1x Twin Assault Cannon', '1x Armoured Tracks'],
  captain: ['1x Heavy Bolt Pistol', '1x Master-crafted Bolter', '1x Master-crafted Power Weapon'],
  'captain with jump pack': ['1x Heavy Bolt Pistol', '1x Chainsword'],
  'firestrike servo turrets': ['1x Twin Firestrike Las-talon', '1x Hovering Bulk'],
  'captain in terminator armour': ['1x Relic Weapon', '1x Storm Bolter'],
  'brutalis dreadnought': ['1x Bolt Rifles', '1x Brutalis Fists', '1x Twin Heavy Bolter', '1x Twin Icarus Ironhail Heavy Stubber'],
  'thunderhawk gunship': ['1x Armoured Hull', '1x Hellstrike Missile Battery', '2x Lascannon', '1x Thunderhawk Heavy Cannon', '4x Twin Heavy Bolter'],
  'invictor tactical warsuit': ['1x Fragstorm Grenade Launcher', '1x Heavy Bolter', '1x Incendium Cannon', '1x Invictor Fist', '1x Ironhail Heavy Stubbers'],
  'chaplain in terminator armour': ['1x Crozius Arcanum', '1x Storm Bolter'],
};

export const M_SHIELD = 'sw11e_shield';
export const M_RELIC = 'sm11e_relic_shield';
export const M_COMBAT_SHIELD = 'sm11e_combat_shield';

const COUNT_RE = new RegExp(`^(\\d+)${WS}*x${WS}*(.+)$`);

/** datasheet_key (:280). */
export const datasheetKey = (u: Obj): string => foldSm(gdStr(get(get(u, 'meta', {}), 'name', '')));

/** wargear_count (:1237): comma-separated entries, "Nx Item". Also SMAbilitiesB.wargear_count (:263). */
export function wargearCount(unit: Obj, item: string): number {
  let n = 0;
  const want = foldSm(item);
  for (const w of get(get(unit, 'meta', {}), 'wargear', [])) {
    for (const part of gdStr(w).split(',')) {
      let s = stripEdges(part);
      let cnt = 1;
      const m = COUNT_RE.exec(s);
      if (m) {
        cnt = gdInt(m[1]);
        s = m[2];
      }
      if (foldSm(s) === want) n += cnt;
    }
  }
  return n;
}

function hasAbilityName(unit: Obj, folded: string): boolean {
  for (const ab of get(get(unit, 'meta', {}), 'abilities', [])) if (foldSm(abilityName(ab)) === folded) return true;
  return false;
}

/** apply_list_build (:1264); edition 11 assumed (decision: 11e only). */
export function applyListBuild(_unitId: string, unit: Obj): void {
  if (Object.keys(unit).length === 0) return;
  const key = datasheetKey(unit);
  if (!DATASHEETS.includes(key)) return;
  const meta = get(unit, 'meta', {});
  const models: unknown[] = get(unit, 'models', []);
  const td = get(unit, 'transport_data', null);
  if (isDict(td)) {
    const ck: unknown[] = get(td, 'capacity_keywords', []);
    if (ck.includes('SPACE') && ck.includes('MARINES')) {
      const nk: string[] = ['ADEPTUS ASTARTES'];
      for (const k of ck) if (!['SPACE', 'MARINES'].includes(gdStr(k))) nk.push(gdStr(k));
      td.capacity_keywords = nk;
    }
  }
  if (Object.prototype.hasOwnProperty.call(DEFAULT_KIT, key) && models.length === 1 && (get(meta, 'wargear', []) as unknown[]).length === 0) {
    meta.wargear = deepCopy(DEFAULT_KIT[key] as string[]);
    meta.sm11e_default_kit = true;
  }
  if (hasAbilityName(unit, 'relic shield') && wargearCount(unit, 'Relic Shield') > 0) {
    for (const m of models) {
      if (!isDict(m) || Boolean(get(m, M_RELIC, false))) continue;
      m[M_RELIC] = true;
      m.wounds = gdInt(get(m, 'wounds', 1)) + 1;
      m.current_wounds = gdInt(get(m, 'current_wounds', gdInt(get(m, 'wounds', 1)) - 1)) + 1;
    }
  }
  if (key === 'terminator assault squad' && hasAbilityName(unit, 'storm shield')) {
    const count = wargearCount(unit, 'Storm Shield');
    let given = 0;
    for (const m of models) {
      if (given >= count) break;
      if (!isDict(m)) continue;
      given++;
      if (Boolean(get(m, M_SHIELD, false))) continue;
      m[M_SHIELD] = true;
      m.wounds = gdInt(get(m, 'wounds', 1)) + 1;
      m.current_wounds = gdInt(get(m, 'current_wounds', gdInt(get(m, 'wounds', 1)) - 1)) + 1;
    }
  }
  if (hasAbilityName(unit, 'combat shield')) {
    const cs = wargearCount(unit, 'Combat Shield');
    let given = 0;
    for (const m of models) {
      if (given >= cs) break;
      if (!isDict(m)) continue;
      given++;
      if (Boolean(get(m, M_COMBAT_SHIELD, false))) continue;
      m[M_COMBAT_SHIELD] = true;
      const cur = gdInt(get(m, 'invuln', 0));
      if (cur === 0 || cur > 5) m.invuln = 5;
    }
  }
}
