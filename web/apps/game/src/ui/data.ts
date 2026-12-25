// The app's data, loaded once and cached by the service worker: the engine tables
// (ctx.data), the army tables + the 40k/armies lists for new games, the AI data, and the
// bundled latest releases (What's New). Vite turns each URL into a hashed asset.
import { stampTokenLoadouts } from '@w40k/engine/engine-context';
import { AI_DATA_URL, loadEngineTables } from './engine-data.ts';
import { aiDataFrom } from '@w40k/ai';
import type { AiData } from '@w40k/ai';
import type { SetupTables } from '@w40k/board/setup';
import releases from 'virtual:w40k-releases';
import type { Release } from '../core/whats-new.ts';

type Dict = { [key: string]: unknown };

const ARMY_URLS = import.meta.glob('../../../../../40k/armies/*.json', { query: '?url', import: 'default', eager: true }) as { [path: string]: string };

// Each list's `faction` block only (Vite's JSON named import keeps the units out of the bundle): its created_date for
// the new-game form's "Newest First" sort (ArmyListManager.get_army_date).
const ARMY_FACTIONS = import.meta.glob('../../../../../40k/armies/*.json', { import: 'faction', eager: true }) as { [path: string]: { created_date?: string } | undefined };

/** ArmyListManager.get_army_date: the list's faction.created_date ('' when it has none). */
export function armyDate(name: string): string {
  const k = Object.keys(ARMY_FACTIONS).find((p) => p.endsWith(`/${name}.json`));
  return k === undefined ? '' : String(ARMY_FACTIONS[k]?.created_date ?? '');
}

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
  tablesP ??= loadEngineTables().then((t) => t as unknown as SetupTables);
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
