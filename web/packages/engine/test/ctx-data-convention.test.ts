// ctx.data convention (web/README.md "Static data in the engine"): modules read
// static data only through ctx.data.<table>; the one run-time reader of
// src/data/generated outside src/data is src/replay/node-data.ts, and the
// replay engine context carries every documented table.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const ALLOWED = new Set(['replay/node-data.ts']);
// Known stragglers, each with its owner: move to ctx.data.<table>, then delete the entry.
const KNOWN_STRAGGLERS = new Map([
  ['missions/secondary/cards.ts', 'Y1 (2.10): SECONDARY_CARDS imports generated/missions-cards.json statically; target ctx.data.missionCards'],
]);

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (n.endsWith('.ts')) out.push(p);
  }
  return out;
}

test('no module outside src/data reads src/data/generated, except replay/node-data.ts', () => {
  const offenders: string[] = [];
  for (const f of walk(SRC)) {
    const rel = f.slice(SRC.length).replaceAll('\\', '/');
    if (rel.startsWith('data/') || ALLOWED.has(rel) || KNOWN_STRAGGLERS.has(rel)) continue;
    const code = readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n');
    if (/\bGENERATED_DIR\b/.test(code) || /from\s+'[^']*generated\/[^']*\.json'/.test(code)) offenders.push(rel);
  }
  assert.deepEqual(offenders, []);
  for (const rel of KNOWN_STRAGGLERS.keys()) assert.ok(walk(SRC).some((f) => f.endsWith(rel)), `stale KNOWN_STRAGGLERS entry: ${rel}`);
});

test('nodeEngineData: every EngineDataTables key, built once; engineContextFor passes it as ctx.data', () => {
  const d = nodeEngineData();
  for (const k of ['leaderPairings', 'terrainLayouts', 'deploymentZones', 'stratagems', 'abilityTables', 'missionCards', 'loadout'] as const) assert.ok(d[k] !== undefined && d[k] !== null, k);
  assert.equal(nodeEngineData(), d, 'cached per process');
  const ctx = engineContextFor({ initialState: { meta: {}, players: {}, units: {} } } as never);
  assert.equal(ctx.data.stratagems, d.stratagems);
  assert.equal(ctx.data.loadout, d.loadout);
});
