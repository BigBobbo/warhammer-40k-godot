// Full play-out timing + determinism check (for engine / AI optimisation work).
//
// Plays N full games, single-threaded and in-process, from a calc live-table
// root (test/fixtures/calc-live-<root>.json.gz), one per seed. For each game it
// prints the stop, the round, the number of actions, the wall time and the
// final state hash. An optimisation must not change any hash: save a baseline
// with --save and compare later runs with --check (exit 1 on any difference).
//
//   node scripts/bench-game.ts [--root ironhands-vs-wolves] [--seeds 11,12,13] [--policy ai|legal]
//                              [--warmup 1] [--save FILE] [--check FILE]
// Defaults: ironhands-vs-wolves (R2 P2 COMMAND root; with all battle phases and the AI4 driver
// merged, the games run to R5 game end, ~650-720 actions), seeds 11,12,13, policy ai.
// Profile one run with: node --cpu-prof --cpu-prof-dir=DIR scripts/bench-game.ts --seeds 11

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { performance } from 'node:perf_hooks';
import { DeploymentZones, TerrainLayouts } from '@w40k/engine/data';
import { phaseName } from '@w40k/engine/state';
import { runPlayout } from '@w40k/sim';
import { engineGeneratedDir } from '@w40k/sim/game-node';
import { calcTableToState } from '../src/calc-table.ts';
import { stampProfile } from './exit/roots.ts';
import { createScenario } from './exit/scenario.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const root = arg('root', 'ironhands-vs-wolves');
const seeds = arg('seeds', '11,12,13').split(',').map(Number);
const policy = arg('policy', 'ai') as 'ai' | 'legal';
const warmup = Number(arg('warmup', '1'));
const save = arg('save', '');
const check = arg('check', '');

const gen = (f: string) => JSON.parse(readFileSync(engineGeneratedDir() + f, 'utf8'));
const deps = { zones: new DeploymentZones(gen('zones-deployment.json')), layouts: new TerrainLayouts(gen('terrain-layouts.json')) };
const table = JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(join(here, '..', 'test', 'fixtures', `calc-live-${root}.json.gz`)))));
const { state } = calcTableToState(table, deps);
// --profile fixed: the root plays the fixes a new game plays (meta.rules_profile, engine/defects.ts); default faithful
// (no profile), as every earlier baseline. A baseline is only comparable with a run of the same profile.
const profile = arg('profile', 'faithful');
if (profile !== 'faithful' && profile !== 'fixed') throw new Error('--profile must be faithful or fixed');
stampProfile(state, profile);
const scenario = await createScenario({ policy });

for (let i = 0; i < warmup; i++) runPlayout(scenario, state, null, 1, 0, undefined, { startPhase: true, maxActions: 100 });

interface Row { seed: number; stop: string; at: string; actions: number; seconds: number; hash: number; error?: string }
const rows: Row[] = [];
for (const seed of seeds) {
  const t0 = performance.now();
  const r = runPlayout(scenario, state, null, seed, 0, undefined, { startPhase: true, hash: true });
  const row: Row = { seed, stop: r.stop, at: `R${r.round} ${phaseName(r.phase) ?? r.phase}`, actions: r.actions, seconds: (performance.now() - t0) / 1000, hash: r.hash ?? 0 };
  if (r.error) row.error = r.error.split('\n')[0].slice(0, 160);
  rows.push(row);
  process.stdout.write(`seed ${seed}: ${row.stop} at ${row.at}, ${row.actions} actions, ${row.seconds.toFixed(2)} s, hash ${row.hash}${row.error ? ` — ${row.error}` : ''}\n`);
}
const full = rows.filter((r) => r.stop === 'game_end');
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
process.stdout.write(`${root}, policy ${policy}: ${rows.length} games, ${full.length} to game end; ${(sum(rows.map((r) => r.seconds)) / rows.length).toFixed(2)} s/game, ${((1000 * sum(rows.map((r) => r.seconds))) / Math.max(1, sum(rows.map((r) => r.actions)))).toFixed(2)} ms/action\n`);

const fingerprint = rows.map(({ seed, stop, at, actions, hash }) => ({ seed, stop, at, actions, hash }));
if (save) {
  writeFileSync(save, JSON.stringify({ root, policy, games: fingerprint }, null, 2));
  process.stdout.write(`baseline saved: ${save}\n`);
}
if (check) {
  const base = JSON.parse(readFileSync(check, 'utf8')) as { games: typeof fingerprint };
  const diffs = fingerprint.filter((g) => {
    const b = base.games.find((x) => x.seed === g.seed);
    return !b || JSON.stringify(b) !== JSON.stringify(g);
  });
  if (diffs.length) {
    process.stdout.write(`DETERMINISM CHECK FAILED vs ${check}: seeds ${diffs.map((d) => d.seed).join(', ')} differ\n`);
    process.exitCode = 1;
  } else process.stdout.write(`determinism check OK vs ${check}: every game identical (stop, point, actions, final hash)\n`);
}
