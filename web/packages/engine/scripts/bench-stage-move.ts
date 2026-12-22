// Bench: MovementPhase validate of every recorded STAGE_MODEL_MOVE of the
// replay corpus, on the engine's own state just before it (captured from the
// MOVEMENT segment replay). Prints the time of the validate calls alone and a
// fingerprint of their results.
//   node scripts/bench-stage-move.ts [--reps 3] [--dump FILE]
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
import type { Action, EngineContext, State } from '../src/core/registry.ts';

const arg = (n: string, d: string): string => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : d; };
const reps = Number(arg('reps', '3'));
const dump = arg('dump', '');
const DIR = fileURLToPath(new URL('../test/fixtures/replay/', import.meta.url));
const cases: Array<{ ctx: EngineContext; state: State; action: Action }> = [];
for (const f of readdirSync(DIR).filter((x) => x.endsWith('.json.gz')).sort()) {
  const src = toReplaySource(readReplayFile(join(DIR, f)) as { [k: string]: unknown }, basename(f));
  if (!src.hasRecordedDiffs) continue;
  let ctx: EngineContext | null = null;
  replaySegments(src, Phase.MOVEMENT, {
    beforeAction: (st) => void applyTokenLoadoutStamping(st),
    ctxFor: (s, e) => (ctx = segmentContext(s, e)),
    atHashPoint: (st, step) => {
      const next = src.steps[step.step + 1];
      if (ctx === null || next?.kind !== 'action' || next.action?.type !== 'STAGE_MODEL_MOVE' || Number(st.meta?.phase) !== Phase.MOVEMENT) return;
      const state = cloneValue(st);
      trackState(state); // as the live pipeline state is
      cases.push({ ctx, state, action: cloneValue(next.action) as Action });
    },
  });
}
let best = Infinity;
let out: string[] = [];
for (let r = 0; r < reps; r++) {
  const res: string[] = [];
  const t0 = performance.now();
  for (const c of cases) {
    const v = c.ctx.registry.get(Phase.MOVEMENT)!.validate(c.ctx, c.state, c.action);
    res.push(JSON.stringify(v));
  }
  best = Math.min(best, performance.now() - t0);
  out = res;
}
const fp = createHash('sha256').update(out.join('\n')).digest('hex').slice(0, 16);
console.log(`${cases.length} STAGE_MODEL_MOVE validations, best of ${reps}: ${best.toFixed(0)} ms, fingerprint ${fp}, ${out.filter((l) => l.includes('"valid":false')).length} invalid`);
if (dump) writeFileSync(dump, out.join('\n') + '\n');
