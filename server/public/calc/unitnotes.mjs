// Standing unit notes (1.204.0): a note on a unit that is not tied to one plan, layout or game. A note on a
// unit's position (boardview.mjs notesPanel) belongs to one plan, and a plan belongs to a layout and the two
// lists, so a new opponent starts a blank plan. A standing note ("Deep strike Turn 2, never a screen") is kept
// for the list instead: every plan, layout and game with that list shows it.
//
// Kept by list (faction + the list's name) and by unit: its datasheets and enhancements ("Telemon Heavy
// Dreadnought [Augury Uplink]"), so editing the list or putting the units in another order keeps them. Two units
// that read the same (three Prosecutor Squads) are told apart by their order in the list (#1, #2, #3).
// Pure: tests/calc-unitnotes.test.mjs.
import { enhancementName } from './adapter.mjs';

export const UNOTE_MAX = 200;

/** The list a note belongs to: faction and the list's name ("Adeptus Custodes|A"), or null with no army. */
export function notesScope(army) {
  if (!army || army.practice) return null;
  return `${army.faction ?? ''}|${String(army.name ?? '').trim()}`;
}

/** What a unit is, for its note: its datasheets, each with its enhancement. */
export function unitIdent(cu) {
  return (cu?.members ?? []).map((m) => {
    const e = m.ru?.enhancement, en = e ? enhancementName(e.name ?? e.raw_name ?? e.ref?.raw_name) : '';
    return `${m.dcUnit?.name ?? '?'}${en ? ` [${en}]` : ''}`;
  }).join(' + ') || String(cu?.name ?? '');
}

/** Each unit's key -> its note id (units that read the same are numbered in list order). */
export function unitIdents(army) {
  const all = (army?.units ?? []).map(cu => [cu.key, unitIdent(cu)]);
  const count = new Map(), seen = new Map();
  for (const [, id] of all) count.set(id, (count.get(id) ?? 0) + 1);
  return new Map(all.map(([k, id]) => {
    if (count.get(id) < 2) return [k, id];
    const n = (seen.get(id) ?? 0) + 1;
    seen.set(id, n);
    return [k, `${id} #${n}`];
  }));
}

/** A unit's standing note ('' when it has none). `store` is { scope: { id: text } }. */
export function standingNote(store, army, key) {
  const sc = notesScope(army), id = sc ? unitIdents(army).get(key) : null;
  return (id && store?.[sc]?.[id]) || '';
}

/** Set (or, with an empty text, take off) a unit's standing note. Returns true when it changed. */
export function setStandingNote(store, army, key, text) {
  const sc = notesScope(army), id = sc ? unitIdents(army).get(key) : null;
  if (!id || !store) return false;
  const v = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, UNOTE_MAX);
  if ((store[sc]?.[id] ?? '') === v) return false;
  if (v) (store[sc] ??= {})[id] = v;
  else if (store[sc]) { delete store[sc][id]; if (!Object.keys(store[sc]).length) delete store[sc]; }
  return true;
}

/** How many standing notes a list has. */
export function standingCount(store, army) {
  const sc = notesScope(army);
  return sc ? Object.keys(store?.[sc] ?? {}).length : 0;
}
