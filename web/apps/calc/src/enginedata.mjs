// The engine's generated tables and the AI data as asset URLs for the calc's what-if and live game (one board, S6):
// Vite hashes and ships them with the calc; the page and the what-if's sim workers fetch them (the same pattern as the
// game app's ui/engine-data.ts). Loaded only by the lazy what-if / live-game chunks, never by the Board itself.
import { engineDataFromJson } from '@w40k/engine/engine-context';

export const ENGINE_DATA_URLS = {
  'leaders-pairings.json': new URL('../../../packages/engine/src/data/generated/leaders-pairings.json', import.meta.url).href,
  'terrain-layouts.json': new URL('../../../packages/engine/src/data/generated/terrain-layouts.json', import.meta.url).href,
  'zones-deployment.json': new URL('../../../packages/engine/src/data/generated/zones-deployment.json', import.meta.url).href,
  'stratagems-faction.json': new URL('../../../packages/engine/src/data/generated/stratagems-faction.json', import.meta.url).href,
  'stratagems-core.json': new URL('../../../packages/engine/src/data/generated/stratagems-core.json', import.meta.url).href,
  'abilities-tables.json': new URL('../../../packages/engine/src/data/generated/abilities-tables.json', import.meta.url).href,
  'missions-cards.json': new URL('../../../packages/engine/src/data/generated/missions-cards.json', import.meta.url).href,
  'loadout-index.json': new URL('../../../packages/engine/src/data/generated/loadout-index.json', import.meta.url).href,
  'loadout-legacy-weapons.json': new URL('../../../packages/engine/src/data/generated/loadout-legacy-weapons.json', import.meta.url).href,
};
export const AI_DATA_URL = new URL('../../../packages/ai/src/data/generated/ai-data.json', import.meta.url).href;

/** What the sim's loaders ask for: an engine data file name (dataUrl '') or 'ai-data' (aiDataUrl), to its asset URL. */
export function dataFetch(url) {
  const href = url === 'ai-data' ? AI_DATA_URL : ENGINE_DATA_URLS[url];
  if (!href) return Promise.resolve({ ok: false, status: 404, json: async () => null });
  return fetch(href);
}

let tables = null;
/** The engine's ctx.data tables (engineDataFromJson), fetched once. */
export function loadEngineTables() {
  tables ??= Promise.all(Object.entries(ENGINE_DATA_URLS).map(async ([f, u]) => {
    const r = await fetch(u);
    if (!r.ok) throw new Error(`engine data ${f}: ${r.status}`);
    return [f, await r.json()];
  })).then((e) => engineDataFromJson(Object.fromEntries(e)));
  return tables;
}
