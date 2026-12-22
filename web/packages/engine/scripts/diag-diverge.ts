// Diagnostic: replay a bundle in engine mode and, at the first stop, diff the
// engine state against Godot's recorded state (initial snapshot + every v2
// batch up to that step) over stateHashView / extendedStateHashView.
//   node scripts/diag-diverge.ts BUNDLE [--step=N]
import { basename } from 'node:path';
import { readReplayFile } from '../src/replay/cli.ts';
import { toReplaySource } from '../src/replay/source.ts';
import { replay } from '../src/replay/replayer.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import { stateHashView, extendedStateHashView } from '../src/state/hash.ts';
import { sanitizeForJson } from '../src/state/serializer.ts';
import { canonicalizeNumbers } from '../src/state/canonical.ts';

type O = { [k: string]: any };
const file = process.argv[2];
const source = toReplaySource(readReplayFile(file) as O, basename(file));
const ctx = engineContextFor(source);
let snaps: O[] = [];
const r = replay(source, {
  mode: 'engine', ctx,
  beforeAction: (s) => void applyTokenLoadoutStamping(s),
  atHashPoint: (s, st) => { snaps[st.step] = cloneValue(s); },
});
console.log(JSON.stringify(r.stop));
if (!r.stop) process.exit(0);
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
    if (!Array.isArray(a)) {
      const ka = Object.keys(a as O).join(','), kb = Object.keys(b as O).join(',');
      if (ka !== kb && new Set(Object.keys(a as O)).size === new Set(Object.keys(b as O)).size && [...keys].every((k) => k in (a as O) && k in (b as O))) out.push(`${path}: key ORDER engine=[${ka}] godot=[${kb}]`);
    }
    return;
  }
  if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${path}: engine=${JSON.stringify(a)?.slice(0, 200)} godot=${JSON.stringify(b)?.slice(0, 200)}`);
}
for (const [name, view] of [['state', stateHashView], ['extended', extendedStateHashView]] as const) {
  const out: string[] = [];
  diff(norm(view(sanitizeForJson(eng) as O)), norm(view(sanitizeForJson(godot) as O)), '', out);
  console.log(`--- ${name}: ${out.length} differences`);
  for (const l of out) console.log('  ' + l);
}
