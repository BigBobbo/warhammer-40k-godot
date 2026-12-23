// The engine's generated tables and the AI data as asset URLs (Vite hashes them). Shared by
// the page (data.ts) and the AI seat's worker (ai-worker.ts), which loads its own copy.
import { engineDataFromJson } from '@w40k/engine/engine-context';
import { aiDataFrom } from '@w40k/ai';
import type { AiData } from '@w40k/ai';

export const DATA_URLS: { [file: string]: string } = {
  'leaders-pairings.json': new URL('../../../../packages/engine/src/data/generated/leaders-pairings.json', import.meta.url).href,
  'terrain-layouts.json': new URL('../../../../packages/engine/src/data/generated/terrain-layouts.json', import.meta.url).href,
  'zones-deployment.json': new URL('../../../../packages/engine/src/data/generated/zones-deployment.json', import.meta.url).href,
  'stratagems-faction.json': new URL('../../../../packages/engine/src/data/generated/stratagems-faction.json', import.meta.url).href,
  'stratagems-core.json': new URL('../../../../packages/engine/src/data/generated/stratagems-core.json', import.meta.url).href,
  'abilities-tables.json': new URL('../../../../packages/engine/src/data/generated/abilities-tables.json', import.meta.url).href,
  'missions-cards.json': new URL('../../../../packages/engine/src/data/generated/missions-cards.json', import.meta.url).href,
  'loadout-index.json': new URL('../../../../packages/engine/src/data/generated/loadout-index.json', import.meta.url).href,
  'loadout-legacy-weapons.json': new URL('../../../../packages/engine/src/data/generated/loadout-legacy-weapons.json', import.meta.url).href,
};
export const ARMY_TABLES_URL = new URL('../../../../packages/engine/src/data/generated/army-40kdc.json', import.meta.url).href;
export const AI_DATA_URL = new URL('../../../../packages/ai/src/data/generated/ai-data.json', import.meta.url).href;

/** The engine + army tables (the page's loadTables, and the AI worker's own copy: the same ctx.data as the room). */
export async function loadEngineTables(): Promise<ReturnType<typeof engineDataFromJson> & { armyTables: unknown }> {
  const [entries, army] = await Promise.all([
    Promise.all(Object.entries(DATA_URLS).map(async ([f, u]) => [f, await (await fetch(u)).json()] as const)),
    fetch(ARMY_TABLES_URL).then((r) => r.json()),
  ]);
  return { ...engineDataFromJson(Object.fromEntries(entries) as never), armyTables: army };
}

export async function fetchAiData(): Promise<AiData> {
  return aiDataFrom(await (await fetch(AI_DATA_URL)).json());
}
