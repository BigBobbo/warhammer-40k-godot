// Micro-benchmark: engagement-range checks (the AI hot spot, .llm/ai-speed-baseline.md:
// ~3.85M model-pair ER checks per game). Replays a committed bundle (diff-only)
// and, at every 10th action, runs checkUnitsInEngagementRange over every pair of
// opposing units: the shipped predicate (pair pre-filter), Godot's statement order
// (reference: no pre-filter, barricade scan per pair) and a per-state cache.
//   node scripts/bench-engagement.ts [bundle.json.gz]
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGodotJson } from '../src/state/index.ts';
import { applyStateChanges } from '../src/core/index.ts';
import { checkUnitsInEngagementRange, checkUnitsInEngagementRangeReference, createEngagementCache } from '../src/rules/engagement.ts';

type Obj = { [k: string]: any };
const file = process.argv[2] ?? new URL('../test/fixtures/replay-extra/g02_ovo_disruption_vs_priority_assets_3_4002.json.gz', import.meta.url).pathname;
const B = parseGodotJson(gunzipSync(readFileSync(file)).toString('utf8')) as Obj;

const states: Obj[] = [];
const s = structuredClone(B.initial_snapshot) as Obj;
const after = new Map<number, Obj[]>();
for (const ev of B.phase_events as Obj[]) after.set(ev.after_action_index, [...(after.get(ev.after_action_index) ?? []), ev]);
for (const ev of after.get(-1) ?? []) applyStateChanges(s, ev.state_diffs ?? []);
(B.actions as Obj[]).forEach((a, i) => {
  if (i % 10 === 0) states.push(structuredClone(s));
  applyStateChanges(s, a.action._replay_diffs ?? []);
  applyStateChanges(s, a.unrecorded_diffs ?? []);
  for (const ev of after.get(i) ?? []) applyStateChanges(s, ev.state_diffs ?? []);
});

function pairs(st: Obj): Array<[Obj, Obj]> {
  const us = Object.values(st.units as Obj) as Obj[];
  const out: Array<[Obj, Obj]> = [];
  for (const a of us) for (const b of us) if (a !== b && a.owner !== b.owner) out.push([a, b]);
  return out;
}

let unitPairs = 0;
let modelPairs = 0;
for (const st of states) for (const [a, b] of pairs(st)) {
  unitPairs++;
  modelPairs += (a.models?.length ?? 0) * (b.models?.length ?? 0);
}

function run(label: string, f: (a: Obj, b: Obj, board: Obj) => boolean, reps = 3): void {
  let best = Infinity;
  let hits = 0;
  for (let r = 0; r < reps; r++) {
    hits = 0;
    const t0 = process.hrtime.bigint();
    for (const st of states) for (const [a, b] of pairs(st)) if (f(a, b, st)) hits++;
    best = Math.min(best, Number(process.hrtime.bigint() - t0) / 1e6);
  }
  console.log(`${label.padEnd(26)} ${best.toFixed(1).padStart(8)} ms  ${((best * 1000) / unitPairs).toFixed(2).padStart(7)} us/unit-pair  ${((best * 1e6) / modelPairs).toFixed(1).padStart(6)} ns/model-pair  (${hits} engaged)`);
}

console.log(`${states.length} states, ${unitPairs} opposing unit pairs, ${modelPairs} model pairs (upper bound)`);
run('reference (Godot order)', checkUnitsInEngagementRangeReference);
run('checkUnitsInEngagementRange', (a, b, board) => checkUnitsInEngagementRange(a, b, board));
run('per-state cache (cold)', (() => {
  let cache = createEngagementCache();
  let last: Obj | null = null;
  return (a: Obj, b: Obj, board: Obj) => {
    if (board !== last) {
      cache = createEngagementCache();
      last = board;
    }
    return cache(a, b, board);
  };
})(), 1);
