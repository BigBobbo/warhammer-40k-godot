// UnitLoadoutResolver name normalisation (_slug, _base_name, _strip_unit_suffix)
// and constants (40k/scripts/UnitLoadoutResolver.gd).
import { toLower } from '../godot-string.ts';

export const LEGACY_NAME_SUFFIX = ' [1.0.19]';
export const LEGACY_SLUG_SUFFIX = '-1-0-19';
export const PROFILE_SEPARATORS: readonly string[] = [' – ', ' — ', ' - '];

/** WP-M4b: Codex: Space Marines (11e) 40kdc weapon ids whose slug is not the weapon's name. */
export const SM11E_WEAPON_ID_NAME_SLUGS: { readonly [id: string]: string } = Object.freeze({
  'bolt-pistol-company-heroes': 'master-crafted-bolt-pistol',
  'close-combat-weapon-desolation-squad': 'ceramite-fists',
  'close-combat-weapon-heavy-intercessor-squad': 'ceramite-fists',
  'close-combat-weapon-hellblaster-squad': 'ceramite-fists',
  'close-combat-weapon-infernus-squad': 'ceramite-fists',
  'close-combat-weapon-intercessor-squad': 'knives-and-fists',
  'astartes-grenade-launcher-intercessor-squad': 'grenade-launcher',
  'fragstorm-grenade-launcher-impulsor': 'fragstorm-grenade-launchers',
  'storm-bolter-impulsor': 'storm-bolters',
  'combat-knife-reiver-squad': 'monomolecular-combat-knife',
  'fragstorm-grenade-launcher-storm-speeder-hailstrike': 'fragstorm-grenade-launchers',
  'krakstorm-grenade-launcher': 'krakstorm-grenade-launchers',
});

/**
 * _slug: "Grabbin' klaw" -> "grabbin-klaw". Lower-cases, keeps a-z/0-9, drops
 * ' and ’, turns any other run into one '-', trims trailing '-'.
 */
export function slug(s: string): string {
  let out = '';
  let prevDash = true;
  for (const ch of toLower(s)) {
    const cp = ch.codePointAt(0)!;
    if ((cp >= 97 && cp <= 122) || (cp >= 48 && cp <= 57)) {
      out += ch;
      prevDash = false;
    } else if (cp === 39 || cp === 0x2019) {
      continue;
    } else if (!prevDash) {
      out += '-';
      prevDash = true;
    }
  }
  let end = out.length;
  while (end > 0 && out[end - 1] === '-') end--;
  return out.slice(0, end);
}

/** _base_name: "Kannon – Frag" -> "Kannon" (first separator, in PROFILE_SEPARATORS order, found at index > 0). */
export function baseName(n: string): string {
  for (const sep of PROFILE_SEPARATORS) {
    const idx = n.indexOf(sep);
    if (idx > 0) return n.slice(0, idx);
  }
  return n;
}

/** _strip_unit_suffix: "choppa-tankbustas" -> "choppa" for unit slug "tankbustas" (or "tankbustas-1-0-19"). */
export function stripUnitSuffix(id: string, unitSlug: string): string {
  if (!unitSlug.endsWith(LEGACY_SLUG_SUFFIX) && Object.prototype.hasOwnProperty.call(SM11E_WEAPON_ID_NAME_SLUGS, id)) {
    return SM11E_WEAPON_ID_NAME_SLUGS[id];
  }
  const baseSlug = unitSlug.endsWith(LEGACY_SLUG_SUFFIX) ? unitSlug.slice(0, -LEGACY_SLUG_SUFFIX.length) : unitSlug;
  if (baseSlug !== '' && id.endsWith('-' + baseSlug)) return id.slice(0, id.length - baseSlug.length - 1);
  if (baseSlug !== '' && id.endsWith('-' + baseSlug + '-unit')) return id.slice(0, id.length - baseSlug.length - 6);
  return id;
}
