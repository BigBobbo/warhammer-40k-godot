// SMAbilitiesB.gd list-build half (40k/scripts/codex/space_marines/SMAbilitiesB.gd:69-75,
// 916-952): Lieutenant Storm Shield, Impulsor Shield Dome / Orbital Comms Array.
import { abilityName, foldSm, gdInt, gdStr, get, hasKeyword, isDict } from '../godot.ts';
import type { Obj } from '../godot.ts';
import { wargearCount } from './sm-abilities-a.ts';

/** DATASHEETS (:69). */
export const DATASHEETS: readonly string[] = [
  'intercessor squad', 'incursor squad', 'scout squad', 'bladeguard ancient',
  'captain in gravis armour', 'chaplain', 'heavy intercessor squad', 'terminator squad',
  'lieutenant', 'assault intercessor squad', 'storm speeder thunderstrike', 'chief librarian tigurius',
  'gladiator reaper', 'eliminator squad', 'gladiator valiant', 'hellblaster squad', 'aggressor squad',
  'adrax agatone', 'darnath lysander', 'land raider redeemer', 'sternguard veteran squad', 'librarian',
  'desolation squad', 'tor garadon', 'lieutenant in phobos armour', 'impulsor',
  'ancient in terminator armour', 'astraeus', 'captain in phobos armour',
];

export const KW_AA = 'ADEPTUS ASTARTES';
export const M_LIST = 'sm11e_ab_list';

/** apply_list_build (:916). */
export function applyListBuild(_unitId: string, unit: Obj): void {
  if (Object.keys(unit).length === 0 || !DATASHEETS.includes(foldSm(gdStr(get(get(unit, 'meta', {}), 'name', '')))) || !hasKeyword(unit, KW_AA)) return;
  const meta = get(unit, 'meta', {});
  const names = new Set<string>();
  for (const ab of get(meta, 'abilities', [])) names.add(foldSm(abilityName(ab)));
  const models: unknown[] = get(unit, 'models', []);
  const dname = foldSm(gdStr(get(meta, 'name', '')));
  const setInvuln = (v: number): void => {
    for (const m of models) {
      if (!isDict(m) || Boolean(get(m, M_LIST, false))) continue;
      m[M_LIST] = true;
      const cur = gdInt(get(m, 'invuln', 0));
      if (cur === 0 || cur > v) m.invuln = v;
    }
  };
  if (dname === 'lieutenant' && (names.has('storm shield') || wargearCount(unit, 'Storm Shield') > 0)) setInvuln(4);
  if (dname === 'impulsor') {
    if (names.has('shield dome') || wargearCount(unit, 'Shield Dome') > 0) setInvuln(5);
    if ((names.has('orbital comms array') || wargearCount(unit, 'Orbital Comms Array') > 0) && !names.has('scouts 6')) {
      const abList: unknown[] = get(meta, 'abilities', []);
      abList.push({ name: 'Scouts 6"', type: 'Core', description: 'Orbital Comms Array: this unit has Scouts 6".', sm11e_granted_by: 'Orbital Comms Array' });
      meta.abilities = abList;
    }
  }
}
