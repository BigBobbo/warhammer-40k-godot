// Enhancements that are not 11th-edition content.
//
// USER DECISION (2026-12-24, via the coordinator): Razgit's Magik Map is a
// 10th-edition Freebooter Krew enhancement (C1 checked Wahapedia's 11e rules);
// the Army Builder must not offer it for an 11e Ork roster. The 11e dataset
// (40kdc) has no Freebooter Krew detachment, so no detachment lists it today:
// applyOrksCodex (data-patches.mjs) still strips any record of it, so a future
// data import cannot bring it back. An existing roster or army file that
// already has it loads with the warning below (and the unit without it), not a
// crash.
import { looseName } from './dckit.mjs';

export const NOT_IN_11E_ENHANCEMENTS = [
  { name: "Razgit's Magik Map", faction_id: 'orks', why: "a 10th-edition Freebooter Krew enhancement, not in Codex: Orks (11th edition)" },
];

/** The NOT_IN_11E_ENHANCEMENTS record for an enhancement name ("X (+25 pts)" / "X (Upgrade)" suffixes ignored), or null. */
export function notIn11eEnhancement(name) {
  const n = looseName(String(name ?? '').replace(/\s*\([^)]*\)\s*$/, ''));
  if (!n) return null;
  return NOT_IN_11E_ENHANCEMENTS.find(e => looseName(e.name) === n) ?? null;
}

/** The import / export warning for an enhancement that is not 11e content ('' for any other name). */
export function notIn11eWarning(who, name) {
  const e = notIn11eEnhancement(name);
  if (!e) return '';
  return `${who ? `${who}: ` : ''}"${e.name}" is ${e.why}: the builder does not offer it and the unit loads without it (it is dropped on export)`;
}
