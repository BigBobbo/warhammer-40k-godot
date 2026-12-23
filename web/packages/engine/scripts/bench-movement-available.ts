// Bench: MovementPhase.get_available_actions (movementAvailableActions) at every
// MOVEMENT hash point of the replay corpus, on the engine's own state there
// (tracked, as the pipeline's). Prints the time of the calls alone and a
// fingerprint of every offer list.
//   node scripts/bench-movement-available.ts [--reps 3] [--dump FILE]
import { readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { readReplayFile } from '../src/replay/cli.ts';
import { toReplaySource } from '../src/replay/source.ts';
import { replaySegments, segmentContext } from '../src/replay/segments.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { cloneValue } from '../src/core/diff.ts';
import { trackState } from '../src/core/epoch.ts';
import { Phase } from '../src/state/schema.ts';
import { movementAvailableActions } from '../src/phases/movement/index.ts';
import type { EngineContext, State } from '../src/core/registry.ts';

const arg = (n: string, d: string): string => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : d; };
const reps = Number(arg('reps', '3'));
const dump = arg('dump', '');
const DIR = fileURLToPath(new URL('../test/fixtures/replay/', import.meta.url));
const cases: Array<{ ctx: EngineContext; state: State }> = [];
for (const f of readdirSync(DIR).filter((x) => x.endsWith('.json.gz')).sort()) {
  const src = toReplaySource(readReplayFile(join(DIR, f)) as { [k: string]: unknown }, basename(f));
  if (!src.hasRecordedDiffs) continue;
  let ctx: EngineContext | null = null;
  replaySegments(src, Phase.MOVEMENT, {
    beforeAction: (st) => void applyTokenLoadoutStamping(st),
    ctxFor: (s, e) => (ctx = segmentContext(s, e)),
    atHashPoint: (st) => {
      if (ctx === null || Number(st.meta?.phase) !== Phase.MOVEMENT) return;
      const state = cloneValue(st);
      trackState(state);
      cases.push({ ctx, state });
    },
  });
}
let best = Infinity;
let out: string[] = [];
for (let r = 0; r < reps; r++) {
  const res: string[] = [];
  const t0 = performance.now();
  for (const c of cases) res.push(JSON.stringify(movementAvailableActions(c.ctx, c.state)));
  best = Math.min(best, performance.now() - t0);
  out = res;
}
const fp = createHash('sha256').update(out.join('\n')).digest('hex').slice(0, 16);
console.log(`${cases.length} movement availableActions calls, best of ${reps}: ${best.toFixed(0)} ms (${(best / cases.length).toFixed(3)} ms/call), fingerprint ${fp}`);
if (dump) writeFileSync(dump, out.join('\n') + '\n');
