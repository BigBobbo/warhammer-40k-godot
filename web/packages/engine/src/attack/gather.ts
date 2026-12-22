// 11e 04.03 "gather identical attacks" (AttackSequence.gd:432-486): weapon
// assignments whose attacks resolve identically are rolled together, which
// changes the order dice are drawn in (port-inventory §6 N7). The identity key
// is a String built with Godot's str(); its exact text is part of the oracle,
// so a Godot float in a profile must arrive as a GodotFloat to print "3.0".

import { str } from '../compat/format.ts';
import { godotSort } from '../compat/sort.ts';
import { get, truthy } from '../effects/variant.ts';
import type { Dict } from '../effects/variant.ts';
import type { WeaponDeps } from '../rules/deps.ts';

/** Targeting/eligibility-only abilities: they do not change how a gathered attack resolves. */
export const NON_RESOLUTION_ABILITIES: readonly string[] = Object.freeze(['pistol', 'assault', 'extra_attacks']);

/** A plain object (a Dictionary); compat's GodotFloat and tagged vectors are class instances, not Dictionaries. */
function isDict(v: unknown): v is Dict {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** AttackSequence.attack_identity_key */
export function attackIdentityKey(weaponProfile: Dict, targetUnitId: string, deps: Pick<WeaponDeps, 'fromWeapon'>): string {
  const skill = get(weaponProfile, 'ws', get(weaponProfile, 'bs', 4));
  const strength = get(weaponProfile, 'strength', 4);
  const ap = get(weaponProfile, 'ap', 0);
  const damageRaw = str(get(weaponProfile, 'damage_raw', str(get(weaponProfile, 'damage', 1))));
  const abilityParts: string[] = [];
  for (const entry of deps.fromWeapon(weaponProfile)) {
    if (!isDict(entry)) continue;
    if (NON_RESOLUTION_ABILITIES.includes(str(get(entry, 'id', '')))) continue;
    const keys = godotSort(Object.keys(entry));
    abilityParts.push(keys.map((k) => `${str(k)}=${str(entry[k])}`).join(','));
  }
  godotSort(abilityParts);
  return `${targetUnitId}|skill=${str(skill)}|s=${str(strength)}|ap=${str(ap)}|d=${damageRaw}|abilities=[${abilityParts.join(';')}]`;
}

/** One gathered batch (Godot key order). */
export interface AttackGroup {
  key: string;
  target_unit_id: string;
  assignment_indices: number[];
  weapon_ids: string[];
}

/**
 * AttackSequence.gather_identical_attacks: group weapon assignments
 * ({weapon_id, target_unit_id, …}) into batches, first-seen order. An
 * unresolvable profile, an overwatch flag or an attacks_override keeps an
 * assignment apart.
 */
export function gatherIdenticalAttacks(assignments: readonly Dict[], board: Dict, deps: Pick<WeaponDeps, 'getWeaponProfile' | 'fromWeapon'>): AttackGroup[] {
  const groups: AttackGroup[] = [];
  const byKey = new Map<string, AttackGroup>();
  for (let i = 0; i < assignments.length; i++) {
    const assignment = assignments[i];
    const weaponId = str(get(assignment, 'weapon_id', ''));
    const targetUnitId = str(get(assignment, 'target_unit_id', ''));
    const profile = deps.getWeaponProfile(weaponId, board);
    let key = Object.keys(profile).length === 0 ? `__unresolved_${i}` : attackIdentityKey(profile, targetUnitId, deps);
    if (truthy(get(assignment, 'overwatch', false))) key += '|overwatch';
    if (Object.hasOwn(assignment, 'attacks_override') && assignment.attacks_override !== null) key += `|override_${i}`;
    let g = byKey.get(key);
    if (g === undefined) {
      g = { key, target_unit_id: targetUnitId, assignment_indices: [], weapon_ids: [] };
      byKey.set(key, g);
      groups.push(g);
    }
    g.assignment_indices.push(i);
    if (!g.weapon_ids.includes(weaponId)) g.weapon_ids.push(weaponId);
  }
  return groups;
}
