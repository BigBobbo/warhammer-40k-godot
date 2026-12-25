// Diagnostic (Y4): like diag-segment.ts, with ENTRY_AFTER=<draws> for segment entry after Godot's transition (entryFrom "after").
// diff the engine state against Godot's recorded state at that step (initial
// snapshot + every recorded batch up to it) over the state / extended hash
// views. Also prints the engine's RNG counter vs Godot's at the stop.
//   node scripts/diag-segment.ts BUNDLE PHASE [SEGMENT_INDEX]
import { basename } from 'node:path';
import { readReplayFile } from '../src/replay/cli.ts';
import { toReplaySource } from '../src/replay/source.ts';
import { parsePhase, replaySegments, formatSegment } from '../src/replay/segments.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import { stateHashView, extendedStateHashView } from '../src/state/hash.ts';
import { sanitizeForJson } from '../src/state/serializer.ts';
import { canonicalizeNumbers } from '../src/state/canonical.ts';

type O = { [k: string]: any };
const [file, phaseArg, segArg] = process.argv.slice(2);
const source = toReplaySource(readReplayFile(file) as O, basename(file));
const want = segArg === undefined ? -1 : Number(segArg);
const entryOpts = process.env.ENTRY_AFTER ? { entryFrom: 'after' as const, entryDraws: Number(process.env.ENTRY_AFTER) } : {};
let last: { state: O; step: number } | null = null;
const reports = replaySegments(source, parsePhase(phaseArg), {
  ...entryOpts,
  beforeAction: (s) => void applyTokenLoadoutStamping(s),
  atHashPoint: (s, st) => {
    last = { state: cloneValue(s), step: st.step };
  },
});
const norm = (v: unknown): unknown => JSON.parse(JSON.stringify(canonicalizeNumbers(sanitizeForJson(v) as O)));
function diff(a: unknown, b: unknown, path: string, out: string[]): void {
  if (out.length > 40) return;
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a as O), ...Object.keys(b as O)])) diff((a as O)[k], (b as O)[k], path ? `${path}.${k}` : k, out);
    return;
  }
  if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${path}: engine=${JSON.stringify(a)?.slice(0, 160)} godot=${JSON.stringify(b)?.slice(0, 160)}`);
}
// Re-run segment by segment to capture the state at each stop.
for (const r of reports) {
  if (want >= 0 && r.segment !== want) continue;
  console.log(formatSegment(r));
  if (r.stop === null) continue;
  last = null;
  // replay just this segment again, capturing the last hash point state
  const one = replaySegments(source, r.phase, {
    ...entryOpts,
  beforeAction: (s) => void applyTokenLoadoutStamping(s),
    atHashPoint: (s, st) => {
      if (st.step <= (r.stop as O).step) last = { state: cloneValue(s), step: st.step };
    },
  }).find((x) => x.segment === r.segment);
  void one;
  const stepIdx = r.stop.step;
  const godot = cloneValue(source.initialState);
  for (let i = 0; i <= stepIdx; i++) for (const b of source.steps[i].batches ?? []) applyChanges(godot, b.changes);
  if (last === null || (last as O).step !== stepIdx) {
    console.log('  (no engine snapshot at the stop step)', (last as O | null)?.step);
    continue;
  }
  for (const [name, view] of [['state', stateHashView], ['extended', extendedStateHashView]] as const) {
    const out: string[] = [];
    diff(norm(view(sanitizeForJson((last as O).state) as O)), norm(view(sanitizeForJson(godot) as O)), '', out);
    console.log(`  --- ${name}: ${out.length} differences`);
    for (const l of out) console.log('    ' + l);
  }
  console.log('  godot rng counter before/after:', (source.steps[stepIdx] as unknown as { rngCounterBefore?: number }).rngCounterBefore ?? '?', source.steps[stepIdx].rngCounterAfter ?? '?');
}
