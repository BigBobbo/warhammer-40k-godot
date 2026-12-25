// Reproduce ONE exit-harness play-out in-process and dump where it stopped:
//   node scripts/exit-repro.ts --root ironhands-vs-wolves --option policy --seed 57 [--policy legal|ai] [--out stuck.json.gz]
// --root and --option are the exit report's root and option ids (roots.ts: policy, opt1, opt2);
// --seed is a seed from the report's "seeds (first 5)" column. Prints the result (stop, error,
// round/phase, actions) and the last few trace entries, and writes the engine state at the stop
// (gzipped JSON) when --out is given: for "stuck" it is the state the rejected action was tried in.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { DeploymentZones, TerrainLayouts } from '@w40k/engine/data';
import { runPlayoutState } from '@w40k/sim';
import type { CalcLiveTable } from '../src/calc-table.ts';
import { EXIT_FIXTURES, exitRoot } from './exit/roots.ts';
import { createScenario } from './exit/scenario.ts';

const arg = (name: string, def?: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
  if (v === undefined) throw new Error(`--${name} is required`);
  return v;
};
const rootId = arg('root');
const optionId = arg('option', 'policy');
const seed = Number(arg('seed'));
const policy = arg('policy', 'legal') as 'legal' | 'ai';
const out = process.argv.includes('--out') ? arg('out') : null;
if (!(EXIT_FIXTURES as readonly string[]).includes(rootId)) throw new Error(`--root must be one of ${EXIT_FIXTURES.join(', ')}`);

const here = fileURLToPath(new URL('.', import.meta.url));
const generated = fileURLToPath(new URL('./generated/', import.meta.resolve('@w40k/engine/data')));
const gen = (f: string) => JSON.parse(readFileSync(join(generated, f), 'utf8'));
const deps = { zones: new DeploymentZones(gen('zones-deployment.json')), layouts: new TerrainLayouts(gen('terrain-layouts.json')) };
const table = JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(join(here, '..', 'test', 'fixtures', `calc-live-${rootId}.json.gz`))))) as CalcLiveTable;

const scenario = await createScenario({ policy });
// The options as the exit harness builds them: on the legal-actions scenario (see exit-harness.ts).
const root = exitRoot(rootId, table, deps, policy === 'legal' ? scenario : await createScenario({ policy: 'legal' }));
const choice = root.options.find((o) => o.id === optionId);
if (choice === undefined) throw new Error(`--option must be one of ${root.options.map((o) => o.id).join(', ')}`);

const { result, state } = runPlayoutState(scenario, root.state, choice, seed, 0, undefined, { startPhase: true, trace: true, maxRejections: 50 /* as exit-harness MAX_REJECTIONS */ });
console.log(JSON.stringify({ root: rootId, option: optionId, seed, policy, stop: result.stop, error: result.error, round: result.round, phase: result.phase, actions: result.actions, rejected: result.rejected }, null, 2));
for (const t of (result.trace ?? []).slice(-8)) console.log(`  R${t.round} P${t.player} phase ${t.phase}: ${JSON.stringify(t.action).slice(0, 200)}`);
if (out !== null) {
  writeFileSync(out, gzipSync(JSON.stringify(state)));
  console.log(`state at the stop -> ${out}`);
}
