// Links to a datasheet's Wahapedia page (11th edition), so the exact wording of a unit's rules is one tap away
// from the 📜 Rules crib sheet. No dataset needed (the faction id and datasheet name are passed in) — unit-tested in
// tests/calc-wahapedia.test.mjs.
//
// Wahapedia's datasheet URL is  https://wahapedia.ru/wh40k11ed/factions/<faction-slug>/<Unit-Name>
// where the unit part is the datasheet name with every run of non-letters/digits turned into one '-'
// ("Shield-Captain in Allarus Terminator Armour" -> "Shield-Captain-in-Allarus-Terminator-Armour",
// "Prince Yriel (Legendary)" -> "Prince-Yriel-Legendary-"). Accented letters are kept (Ûthar-the-Destined).

import { WAHAPEDIA_SLUGS } from './data/wahapedia-data.mjs';

export const WAHAPEDIA_BASE = 'https://wahapedia.ru/wh40k11ed/factions';

// dataset faction id -> Wahapedia's slug, where they differ. Space Marine chapters (Blood Angels, Dark Angels…)
// live under space-marines on Wahapedia: those are resolved through parent_faction_id.
const FACTION_SLUGS = {
  'adeptus-astartes': 'space-marines',
  'agents-of-the-imperium': 'imperial-agents',
  'tau-empire': 't-au-empire',
  'emperors-children': 'emperor-s-children',
};

export function wahapediaFactionSlug(factionId, parentFactionId = null) {
  const id = parentFactionId === 'adeptus-astartes' ? parentFactionId : factionId;
  return id ? (FACTION_SLUGS[id] ?? id) : null;
}

export function wahapediaUnitSlug(name) {
  return String(name ?? '').trim().replace(/[^\p{L}\p{N}]+/gu, '-');
}

/**
 * The datasheet's Wahapedia link: { url, exact }. exact is false when Wahapedia has no 11e page for it
 * (wahapedia-data.mjs, checked against the site by tools/gen-calc-wahapedia.mjs): the url is then the faction's
 * page. null when the faction or name is unknown.
 */
export function wahapediaLink(name, factionId, parentFactionId = null, slugs = WAHAPEDIA_SLUGS) {
  const f = wahapediaFactionSlug(factionId, parentFactionId), rule = wahapediaUnitSlug(name);
  if (!f || !rule) return null;
  const key = `${f}/${rule}`;
  const u = Object.hasOwn(slugs, key) ? slugs[key] : rule;
  return u ? { url: `${WAHAPEDIA_BASE}/${f}/${encodeURI(u)}`, exact: true } : { url: `${WAHAPEDIA_BASE}/${f}/`, exact: false };
}
