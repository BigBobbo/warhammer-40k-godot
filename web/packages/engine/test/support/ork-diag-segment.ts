// Diagnostic: replay the segments of one phase of a bundle and, at the first
// stop of segment N, diff the engine state against Godot's recorded state over
// stateHashView / extendedStateHashView (as scripts/diag-diverge.ts does for a
// full replay).
//   node scripts/diag-segment.ts BUNDLE PHASE SEGMENT [--assist-entry]
import { basename } from 'node:path';
import { readReplayFile } from '../../src/replay/cli.ts';
import { toReplaySource } from '../../src/replay/source.ts';
import { replaySegments, parsePhase, formatSegment } from '../../src/replay/segments.ts';
import { applyTokenLoadoutStamping } from '../../src/replay/godot-ui-effects.ts';
import { recordedMissions } from './recorded-missions.ts';
import { applyChanges, cloneValue } from '../../src/core/diff.ts';
import { stateHashView, extendedStateHashView } from '../../src/state/hash.ts';
import { sanitizeForJson } from '../../src/state/serializer.ts';
import { canonicalizeNumbers } from '../../src/state/canonical.ts';

type O = { [k: string]: any };
const [file, phaseText, segText] = process.argv.slice(2);
const assistUnportedEntry = process.argv.includes('--assist-entry');
const source = toReplaySource(readReplayFile(file) as O, basename(file));
const want = Number(segText);
const snaps: O[] = [];
const rm = recordedMissions(source);
const base = rm.options({ beforeAction: (s: O) => void applyTokenLoadoutStamping(s) }) as O;
const reps = replaySegments(source, parsePhase(phaseText), {
  ...base,
  atHashPoint: (s: O, st: O, ...rest: unknown[]) => { snaps[st.step] = cloneValue(s); return base.atHashPoint?.(s, st, ...rest); },
  assistUnportedEntry,
});
const r = reps[want];
console.log(formatSegment(r));
if (!r.stop || r.stop.step < 0) process.exit(0);
const stepIdx = r.stop.step;
const godot = cloneValue(source.initialState);
for (let i = 0; i <= stepIdx; i++) for (const b of source.steps[i].batches ?? []) applyChanges(godot, b.changes);
const eng = snaps[stepIdx];
if (!eng) { console.log('no engine snapshot at step', stepIdx); process.exit(0); }
const norm = (v: unknown): unknown => JSON.parse(JSON.stringify(canonicalizeNumbers(sanitizeForJson(v) as O)));
function diff(a: unknown, b: unknown, path: string, out: string[]): void {
  if (out.length > 60) return;
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    const keys = new Set([...Object.keys(a as O), ...Object.keys(b as O)]);
    for (const k of keys) diff((a as O)[k], (b as O)[k], path ? `${path}.${k}` : k, out);
    return;
  }
  if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${path}: engine=${JSON.stringify(a)?.slice(0, 300)} godot=${JSON.stringify(b)?.slice(0, 300)}`);
}
for (const [name, view] of [['state', stateHashView], ['extended', extendedStateHashView]] as const) {
  const out: string[] = [];
  diff(norm(view(sanitizeForJson(eng) as O)), norm(view(sanitizeForJson(godot) as O)), '', out);
  console.log(`--- ${name}: ${out.length} differences`);
  for (const l of out) console.log('  ' + l);
}
console.log("action:", JSON.stringify(source.steps[stepIdx].action ?? null).slice(0, 400));
for (const b of source.steps[stepIdx].batches ?? []) console.log('godot', b.src, JSON.stringify(b.changes).slice(0, 1500));
