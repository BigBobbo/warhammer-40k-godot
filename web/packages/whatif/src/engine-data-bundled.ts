// The engine's generated data for a what-if mounted in an app (calc-embed.ts and its whatif-sim.ts), as JSON
// modules the bundler splits into chunks of their own, loaded on first use.
//
// Why not asset URLs (new URL('…/terrain-layouts.json', import.meta.url))? The app's bundler then emits
// assets/<file>-<hash>.json, and the calc's own 40kdc data ships as assets/{abilities,stratagems,terrain,…}-
// <hash>.json: abilities-tables / stratagems-* / terrain-layouts would read as second copies of those chunks
// (web/tools/check-dist.mjs). As JS chunks they cannot be mistaken for them.
//
// Workers cannot be handed functions, so the scenarios take URLs: `bundled:<file>` names a file here, and
// bundledFetch (a fetch for loadEngineData / createAiGameScenarioBrowser) answers those; other URLs go to fetch.
import { ENGINE_DATA_FILES } from '@w40k/sim/game';

const LOADERS: { readonly [file: string]: () => Promise<{ default: unknown }> } = {
  'leaders-pairings.json': () => import('@w40k/engine/data/generated/leaders-pairings.json'),
  'terrain-layouts.json': () => import('@w40k/engine/data/generated/terrain-layouts.json'),
  'zones-deployment.json': () => import('@w40k/engine/data/generated/zones-deployment.json'),
  'stratagems-faction.json': () => import('@w40k/engine/data/generated/stratagems-faction.json'),
  'stratagems-core.json': () => import('@w40k/engine/data/generated/stratagems-core.json'),
  'abilities-tables.json': () => import('@w40k/engine/data/generated/abilities-tables.json'),
  'missions-cards.json': () => import('@w40k/engine/data/generated/missions-cards.json'),
  'loadout-index.json': () => import('@w40k/engine/data/generated/loadout-index.json'),
  'loadout-legacy-weapons.json': () => import('@w40k/engine/data/generated/loadout-legacy-weapons.json'),
};

/** The URL prefix of the bundled files: loadEngineData('bundled:', bundledFetch) loads them all. */
export const BUNDLED = 'bundled:';

/** Every engine data file has a loader (checked once, so a new ENGINE_DATA_FILES entry fails loudly). */
const missing = ENGINE_DATA_FILES.filter((f) => LOADERS[f] === undefined);
if (missing.length) throw new Error(`engine-data-bundled: no loader for ${missing.join(', ')}`);

type FetchLike = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** fetch, plus `bundled:<file>` for the files above. */
export const bundledFetch: FetchLike = async (url) => {
  if (!url.startsWith(BUNDLED)) return fetch(url);
  const load = LOADERS[url.slice(BUNDLED.length)];
  if (load === undefined) return { ok: false, status: 404, json: async () => null };
  return { ok: true, status: 200, json: async () => (await load()).default };
};

/** One engine data file, parsed. */
export async function bundledJson(file: string): Promise<unknown> {
  const r = await bundledFetch(`${BUNDLED}${file}`);
  if (!r.ok) throw new Error(`engine-data-bundled: ${file} -> ${r.status}`);
  return r.json();
}
