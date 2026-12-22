// The app's data, loaded once and cached by the service worker: the engine tables
// (ctx.data), the army tables + the 40k/armies lists for new games, the AI data, and the
// bundled latest releases (What's New). Vite turns each URL into a hashed asset.
import { engineDataFromJson, stampTokenLoadouts } from '@w40k/engine/engine-context';
import { aiDataFrom } from '@w40k/ai';
import type { AiData } from '@w40k/ai';
import type { SetupTables } from '@w40k/board/setup';
import releases from 'virtual:w40k-releases';
import type { Release } from '../core/whats-new.ts';

type Dict = { [key: string]: unknown };

const DATA_URLS: { [file: string]: string } = {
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
const ARMY_TABLES_URL = new URL('../../../../packages/engine/src/data/generated/army-40kdc.json', import.meta.url).href;
const AI_DATA_URL = new URL('../../../../packages/ai/src/data/generated/ai-data.json', import.meta.url).href;
const ARMY_URLS = import.meta.glob('../../../../../40k/armies/*.json', { query: '?url', import: 'default', eager: true }) as { [path: string]: string };

export const RELEASES: Release[] = releases as Release[];

export interface Armies {
  name: string;
  url: string;
}

export function armyList(): Armies[] {
  return Object.keys(ARMY_URLS)
    .map((p) => ({ name: p.split('/').pop()!.replace(/\.json$/, ''), url: ARMY_URLS[p] }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function armyText(name: string): Promise<string> {
  const a = armyList().find((x) => x.name === name);
  if (!a) throw new Error(`no army list ${name}`);
  return (await fetch(a.url)).text();
}

let tablesP: Promise<SetupTables> | null = null;
let aiP: Promise<AiData> | null = null;

/** The engine + army tables (once). */
export function loadTables(): Promise<SetupTables> {
  tablesP ??= (async () => {
    const [entries, army] = await Promise.all([
      Promise.all(Object.entries(DATA_URLS).map(async ([f, u]) => [f, await (await fetch(u)).json()] as const)),
      fetch(ARMY_TABLES_URL).then((r) => r.json()),
    ]);
    return { ...engineDataFromJson(Object.fromEntries(entries) as never), armyTables: army } as SetupTables;
  })();
  return tablesP;
}

export function loadAiData(): Promise<AiData> {
  aiP ??= fetch(AI_DATA_URL).then(async (r) => aiDataFrom(await r.json()));
  return aiP;
}

/** The peer-local write both sides make (Godot TokenVisual loadout stamping). */
export function localEffectFor(tables: SetupTables): (s: Dict) => void {
  const loadout = tables.loadout;
  if (loadout === undefined) throw new Error('data: engine tables without the loadout context (generated/loadout-*.json)');
  return (s) => void stampTokenLoadouts(s as never, loadout);
}
