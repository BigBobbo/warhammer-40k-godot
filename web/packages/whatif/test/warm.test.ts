// The controller's pool warm-up (mount: one discarded round-1 baseline play-out per worker when the
// page is idle, so each worker's JIT cost stays outside the measured run) must not change results:
// a play-out depends only on (state, option, seed, policy). Pinned on the real 40k AI game (AI4's
// driver, both seats) from a Combat Calc live table: a warmed worker pool answers exactly what a
// cold in-process run answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { DeploymentZones, TerrainLayouts } from '@w40k/engine/data';
import { branch, inProcessExecutor } from '@w40k/sim';
import type { Choice } from '@w40k/sim';
import { createNodePool } from '@w40k/sim/node';
import { exitRoot } from '../scripts/exit/roots.ts';
import { createScenario } from '../scripts/exit/scenario.ts';
import { BASELINE } from '../src/options.ts';

const gen = (n: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`./generated/${n}`, import.meta.resolve('@w40k/engine/data'))), 'utf8'));
const deps = { zones: new DeploymentZones(gen('zones-deployment.json')), layouts: new TerrainLayouts(gen('terrain-layouts.json')) };
const AI = { module: import.meta.resolve('@w40k/sim/ai-game') };

test('pool warm-up: a warmed worker pool gives the same play-outs per (option, seed) as a cold run (AI game, round 1)', { timeout: 300000 }, async () => {
  const main = await createScenario({ policy: 'legal' });
  const table = JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(fileURLToPath(new URL('./fixtures/calc-live-orks-vs-custodes.json.gz', import.meta.url))))));
  const root = exitRoot('orks-vs-custodes', table, deps, main);
  const run = { scenario: AI, n: 3, seeds: { base: 11 }, untilRound: 1, startPhase: true, hash: true };
  const cold = await branch(root.state, root.options, { ...run, executor: inProcessExecutor() });
  const pool = createNodePool({ size: 2 });
  try {
    // The controller's warm-up: the baseline, one play-out per worker, round 1, its own seeds.
    const t0 = performance.now();
    await branch(root.state, [structuredClone(BASELINE) as Choice], { scenario: AI, n: pool.size, seeds: { base: 0x5eed }, untilRound: 1, startPhase: true, executor: pool });
    console.log(`  warm-up: ${pool.size} workers, ${Math.round(performance.now() - t0)} ms`);
    const warm = await branch(root.state, root.options, { ...run, executor: pool });
    assert.deepEqual(warm, cold, 'warmed pool = cold run, result for result');
    assert.ok(warm.options.every((o) => (o.results ?? []).length === run.n));
  } finally {
    await pool.close();
  }
});
