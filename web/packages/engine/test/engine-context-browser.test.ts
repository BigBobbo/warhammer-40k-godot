// createEngineContext (@w40k/engine/engine-context, src/replay/context.ts) is the
// browser-safe engine-mode context builder: nothing it imports reaches a Node
// built-in, and over engineDataFromJson tables it replays a recorded game
// exactly like the Node wrapper engineContextFor. The real-browser run is
// scripts/browser-context-check.ts (npm run test:browser -w @w40k/engine).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { GENERATED_DIR } from '../src/data/build.ts';
import { ENGINE_DATA_FILES, createEngineContext, engineDataFromJson, fromBundle, replay, stampTokenLoadouts } from '../src/replay/context.ts';
import type { EngineDataFile } from '../src/replay/context.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { formatReport } from '../src/replay/replayer.ts';

/** Every module reachable from `entry` through value imports, and the node: built-ins any of them imports. */
function nodeImports(entry: string): { files: number; hits: string[] } {
  const seen = new Set<string>();
  const hits: string[] = [];
  const walk = (f: string): void => {
    if (seen.has(f)) return;
    seen.add(f);
    for (const m of readFileSync(f, 'utf8').matchAll(/^\s*(import|export)\s+(type\s+)?[^'";]*?from\s+'([^']+)'|^\s*import\s+'([^']+)'/gm)) {
      if (m[2] !== undefined) continue; // type-only: erased
      const spec = m[3] ?? m[4];
      if (spec.startsWith('node:')) hits.push(`${f.slice(f.indexOf('/src/') + 1)} -> ${spec}`);
      else if (spec.startsWith('.')) walk(resolve(dirname(f), spec));
    }
  };
  walk(fileURLToPath(new URL(entry, import.meta.url)));
  return { files: seen.size, hits };
}

test('browser-safe: nothing reachable from src/replay/context.ts imports a Node built-in', () => {
  const r = nodeImports('../src/replay/context.ts');
  assert.ok(r.files > 100, `walked ${r.files} modules`);
  assert.deepEqual(r.hits, []);
  // The walker does see Node imports where they are (sanity).
  assert.ok(nodeImports('../src/replay/engine-context.ts').hits.some((h) => h.endsWith('node:fs')));
});

test('createEngineContext over engineDataFromJson replays like engineContextFor (cf_g01, engine mode, token stamping)', () => {
  const files = {} as { [F in EngineDataFile]: unknown };
  for (const f of ENGINE_DATA_FILES) files[f] = JSON.parse(readFileSync(GENERATED_DIR + f, 'utf8'));
  const data = engineDataFromJson(files);
  const raw = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/replay/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz', import.meta.url))).toString('utf8'));
  const a = fromBundle(raw, 'cf_g01');
  const b = fromBundle(raw, 'cf_g01');
  const ra = replay(a, { mode: 'engine', ctx: createEngineContext(data, a), beforeAction: (s) => void stampTokenLoadouts(s, data.loadout) });
  const rb = replay(b, { mode: 'engine', ctx: engineContextFor(b), beforeAction: (s) => void applyTokenLoadoutStamping(s) });
  assert.equal(formatReport(ra), formatReport(rb));
  assert.deepEqual(ra, rb);
  assert.ok(ra.actionsReplayed >= 29, formatReport(ra)); // every setup action, hash-exact
});
