// Community models: Tabletop Simulator Workshop items made by players, offered per army in 🧩 Models
// (mymodels.mjs). The app keeps only each item's Workshop id and title: when a player looks one up, its save and
// models download from Steam straight to that browser and are kept there (My models). Nothing of them is stored in
// this repository or served by the app. Chosen with a survey of the Workshop (most of the army's datasheets matched
// by whole models; files on Steam's own servers, which browsers may download; 10th/11th edition items first).
//
// An entry: { id, title, fix?: { "<model name in the save>": "<datasheet>" } } (fix: names the matcher misses, such
// as an old unit name). Armies that use another's datasheets (the Space Marine chapters) also get its items.

export const COMMUNITY = {
  'adeptus-custodes': [
    { id: '3320481953', title: 'The Adeptus Custodes 10e ALL MODELS AND DATASHEETS POST CODEX', fix: { 'Null Maiden Rhino': 'Anathema Psykana Rhino' } },
  ],
};

// the Space Marine chapters use the Space Marines' datasheets
const CHAPTERS = ['black-templars', 'blood-angels', 'crimson-fists', 'dark-angels', 'deathwatch', 'imperial-fists', 'iron-hands', 'raven-guard', 'salamanders', 'space-wolves', 'ultramarines', 'white-scars'];
export const ALSO = Object.fromEntries(CHAPTERS.map(c => [c, 'adeptus-astartes']));

export const workshopLink = (id) => `https://steamcommunity.com/sharedfiles/filedetails/?id=${id}`;

/** The community items for an army (its faction id): its own first, then those of the army whose datasheets it uses. */
export function communityFor(factionId) {
  const own = COMMUNITY[factionId] ?? [], also = ALSO[factionId] ? COMMUNITY[ALSO[factionId]] ?? [] : [];
  return [...own, ...also.filter(x => !own.some(o => o.id === x.id))];
}

/**
 * The community items for the armies on a board: [{ side, army (its name), item }], one row per item, an item both
 * armies have (a mirror match) once.
 */
export function communityRows(armies) {
  const out = [];
  for (const a of armies ?? []) {
    if (!a?.id) continue;
    for (const item of communityFor(a.id)) if (!out.some(r => r.item.id === item.id)) out.push({ side: a.side, army: a.name || a.id, item });
  }
  return out;
}
