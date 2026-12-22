// Per-play-out cost split of the AI scenario on a Combat Calc live table (Node, one thread):
//   node packages/whatif/scripts/profile-ai.ts [--n 20] [--until ROUND] [--source calc-live-orks-vs-custodes]
// Times: structuredClone of the start state, createContext (engine context + installAi),
// the play-out itself; and the structured-clone / postMessage cost of the start state and of a
// shard's results (what a worker pays per load and per shard). Run under --cpu-prof for the
// engine / AI split:
//   node --cpu-prof --cpu-prof-dir=DIR packages/whatif/scripts/profile-ai.ts && node packages/whatif/scripts/cpuprofile-split.ts DIR/<file>.cpuprofile
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { DeploymentZones, TerrainLayouts } from '@w40k/engine/data';
import { createAiGameScenario } from '@w40k/sim/ai-game';
import { runPlayout } from '@w40k/sim';
import { calcTableToState } from '../src/calc-table.ts';
import type { CalcLiveTable } from '../src/calc-table.ts';
import { engineGeneratedDir } from '@w40k/sim/game-node';

const arg = (k: string, d: string): string => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const N = Number(arg('n', '20'));
const SOURCE = arg('source', 'calc-live-orks-vs-custodes');
const UNTIL = arg('until', '');
const gen = engineGeneratedDir();
const j = (f: string): unknown => JSON.parse(readFileSync(`${gen}/${f}`, 'utf8'));
const table = JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(fileURLToPath(new URL(`../test/fixtures/${SOURCE}.json.gz`, import.meta.url)))))) as CalcLiveTable;
const { state: root } = calcTableToState(table, { zones: new DeploymentZones(j('zones-deployment.json') as never), layouts: new TerrainLayouts(j('terrain-layouts.json') as never) });

let t0 = performance.now();
const sc = await createAiGameScenario();
const tScenario = performance.now() - t0;
const rootJson = JSON.stringify(root);

// Wrap createContext to time it.
let ctxMs = 0;
const create = sc.createContext.bind(sc);
sc.createContext = (seeds, state) => { const a = performance.now(); const c = create(seeds, state); ctxMs += performance.now() - a; return c; };

let cloneMs = 0;
for (let i = 0; i < N; i++) { const a = performance.now(); structuredClone(root); cloneMs += performance.now() - a; }

const results = [];
const stops: Record<string, number> = {};
let actions = 0;
t0 = performance.now();
for (let i = 0; i < N; i++) {
  const r = runPlayout(sc, root, null, 1000 + i, i, null, { startPhase: true, ...(UNTIL ? { untilRound: Number(UNTIL) } : {}) });
  results.push(r);
  stops[r.stop + (r.error ? `:${r.error.slice(0, 60)}` : '')] = (stops[r.stop + (r.error ? `:${r.error.slice(0, 60)}` : '')] ?? 0) + 1;
  actions += r.actions ?? 0;
}
const playMs = performance.now() - t0;

// postMessage round trip of the start state (once per run per worker) and of N results (per shard batch);
// the global (web) MessageChannel: the same structured clone a Web Worker's postMessage does.
const ch = new MessageChannel();
const post = (v: unknown): Promise<number> => new Promise((res) => { const a = performance.now(); ch.port2.onmessage = () => res(performance.now() - a); ch.port1.postMessage(v); });
const msgState = await post({ t: 'load', state: root });
const msgResults = await post({ t: 'done', results });
ch.port1.close();
ch.port2.close();

const out = {
  source: SOURCE, n: N, untilRound: UNTIL || null,
  stateBytes: rootJson.length,
  scenarioCreateMs: +tScenario.toFixed(1),
  perPlayoutMs: +(playMs / N).toFixed(1),
  createContextMsPerPlayout: +(ctxMs / N).toFixed(2),
  structuredCloneMsPerPlayout: +(cloneMs / N).toFixed(2),
  postStateMs: +msgState.toFixed(2),
  postResultsMsPerPlayout: +(msgResults / N).toFixed(3),
  actionsPerPlayout: +(actions / N).toFixed(0),
  stops,
};
console.log(JSON.stringify(out, null, 1));
