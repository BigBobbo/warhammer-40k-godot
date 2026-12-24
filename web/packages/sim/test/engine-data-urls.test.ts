// loadEngineData: a URL prefix (+ file name) or one URL per file (an app's bundler-hashed assets).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ENGINE_DATA_FILES, loadEngineData } from '../src/game.ts';

const gen = (f: string): unknown => JSON.parse(readFileSync(fileURLToPath(new URL(`../../engine/src/data/generated/${f}`, import.meta.url)), 'utf8'));
const fakeFetch = (seen: string[]) => async (url: string) => {
  seen.push(url);
  const f = ENGINE_DATA_FILES.find((x) => url.endsWith(x) || url.includes(`/${x.replace('.json', '')}-`));
  return f ? { ok: true, status: 200, json: async () => gen(f) } : { ok: false, status: 404, json: async () => null };
};

test('loadEngineData: a prefix fetches <prefix><file>; a map fetches each file at its own URL; a map missing a file throws', async () => {
  const a: string[] = [];
  const d1 = await loadEngineData('/engine-data/', fakeFetch(a));
  assert.deepEqual(a, ENGINE_DATA_FILES.map((f) => `/engine-data/${f}`));
  const b: string[] = [];
  const map = Object.fromEntries(ENGINE_DATA_FILES.map((f) => [f, `/assets/${f.replace('.json', '')}-HASH.json`]));
  const d2 = await loadEngineData(map, fakeFetch(b));
  assert.deepEqual(b, ENGINE_DATA_FILES.map((f) => map[f]));
  assert.deepEqual(Object.keys(d2).sort(), Object.keys(d1).sort());
  const { [ENGINE_DATA_FILES[0]]: _dropped, ...partial } = map;
  await assert.rejects(loadEngineData(partial, fakeFetch([])), /no URL for leaders-pairings\.json/);
});
