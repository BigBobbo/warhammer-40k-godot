// Single-core timing of the what-if mid-game play-outs (the e2e-midgame.ts start), for owner A/Bs
// and CPU profiles: N play-outs of one option, in process, with the session's own seeds.
//
//   node [--cpu-prof --cpu-prof-dir=DIR] scripts/midgame-prof.ts [--session web/test-results/whatif/whatif-midgame-session-r2.json] [--n 12] [--option 0]
//
// The session file comes from `node scripts/e2e-midgame.ts --n 200 --horizon 2` (it holds the bundle, the
// start point, the options, the seeds and the horizon). Prints ms per play-out and a short outcome
// fingerprint (VP, actions per play-out): equal fingerprints before / after a change = same games
// (the full check is scripts/midgame-node.ts: 600/600 play-outs against the browser run).
// Shares by lever: TOP=20 node web/packages/sim/perf/tools/levers.mjs DIR

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { performance } from 'node:perf_hooks';
import { runPlayoutState } from '@w40k/sim';
import type { BranchReport, Choice } from '@w40k/sim';
import { bundleStateAt, bundleTimeline } from '../src/bundle.ts';
import { effectiveHorizon } from '../src/render.ts';
import { createScenario } from './exit/scenario.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const S = JSON.parse(readFileSync(resolve(arg('session', join(web, 'test-results', 'whatif', 'whatif-midgame-session-r2.json'))), 'utf8')) as {
  bundle: string; point: string; options: Choice[]; run: { untilRound: number | null }; report: BranchReport;
};
const n = Number(arg('n', '12'));
const option = S.options[Number(arg('option', '0'))];
const b = JSON.parse(gunzipSync(readFileSync(resolve(web, '..', S.bundle)) /* absolute, or relative to the repo root */).toString());
const pt = bundleTimeline(b).find((p) => p.label.startsWith(S.point));
if (!pt) throw new Error(`no timeline point "${S.point}"`);
const root = bundleStateAt(b, pt.index);
// As the UI: a horizon before the start's round means the start's round (the default horizon is 1).
const untilRound = effectiveHorizon(S.run.untilRound, Number(root.meta.battle_round)) ?? undefined;
const scenario = await createScenario({ policy: 'ai' });
const t0 = performance.now();
const fp: Array<[number, number, number]> = [];
for (let k = 0; k < n; k++) {
  const { result } = runPlayoutState(scenario, root, option, S.report.meta.seeds[k], k, undefined, { untilRound });
  fp.push([result.vp[0], result.vp[1], result.actions]);
}
console.log(`${option.label ?? option.id} @ ${pt.label}: ${n} play-outs, ${((performance.now() - t0) / n).toFixed(0)} ms per play-out; fingerprint ${JSON.stringify(fp)}`);
