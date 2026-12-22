// cf_g01 bundle + the engine's generated ctx.data tables, loaded the way the browser demo does (engineDataFromJson).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { engineDataFromJson, ENGINE_DATA_FILES } from '@w40k/engine/engine-context';
import { parseGodotJson } from '@w40k/engine/state';
import type { BundleLike } from '../../src/index.ts';

const ENGINE = new URL('../../../engine/', import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
export const B = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(new URL('test/fixtures/replay-legacy-2.0/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz', ENGINE))))) as BundleLike & { [k: string]: any };

let tables: ReturnType<typeof engineDataFromJson> | undefined;
export function engineTables(): ReturnType<typeof engineDataFromJson> {
  if (tables) return tables;
  const files: { [k: string]: unknown } = {};
  for (const f of ENGINE_DATA_FILES) files[f] = JSON.parse(readFileSync(new URL(`src/data/generated/${f}`, ENGINE), 'utf8'));
  return (tables = engineDataFromJson(files as never));
}
