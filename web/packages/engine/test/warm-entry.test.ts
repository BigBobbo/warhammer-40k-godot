// warmEntryBeforeAction (replay/segments.ts): a recorded game entered warm, mid-phase, before one
// action, with the running phase's members rebuilt the way a segment entry rebuilds them
// (rebuildLeavingPhaseState), so windows Godot already answered are not offered again — what the
// board's live session needs to open g28 at an action (Z2 / R1). From the returned state and
// context the recorded actions continue hash-exact to the end of the phase.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGodotJson } from '../src/state/index.ts';
import { toReplaySource } from '../src/replay/source.ts';
import { warmEntryBeforeAction } from '../src/replay/segments.ts';
import { drive, newReport } from '../src/replay/replayer.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { Phase } from '../src/state/schema.ts';
import { readFileSync as readSource } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { warmEntryBeforeAction as warmEntryBrowser } from '../src/replay/warm-entry.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';

const G28 = toReplaySource(parseGodotJson(gunzipSync(readFileSync(new URL('./fixtures/replay-astartes/g28_wvc_disruption_vs_purge_the_foe_1_4028.json.gz', import.meta.url))).toString('utf8')) as never, 'g28');
const UI = { beforeAction: (s: { [k: string]: unknown }) => void applyTokenLoadoutStamping(s) };

/** Continue from the warm entry to the end of its phase; the replay report. */
function continueToPhaseEnd(k: number): { w: ReturnType<typeof warmEntryBeforeAction>; phase: number; hasFight: boolean; status: string; actions: number; stop: unknown } {
  const w = warmEntryBeforeAction(G28, k, UI);
  const phase = Number(w.state.meta.phase);
  const hasFight = (w.state.phase_state as { fight?: unknown } | undefined)?.fight !== undefined;
  let end = w.step;
  while (end + 1 < G28.steps.length && G28.steps[end + 1].kind !== 'phase') end++;
  const rep = newReport(G28, 'engine');
  drive({ source: G28, ctx: w.ctx, mode: 'engine', playback: null, opts: UI, report: rep, state: w.state, start: w.step, end, entry: 'complete' });
  return { w, phase, hasFight, status: rep.status, actions: rep.actionsReplayed, stop: rep.stop };
}

for (const [k, actions] of [[439, 24], [530, 14]] as const) {
  test(`g28 action ${k} (FIGHT, PILE_IN): warm entry with the FIGHT members rebuilt, then ${actions} recorded actions exact to the phase end`, () => {
    const r = continueToPhaseEnd(k);
    assert.equal(r.w.hashOk, true);
    assert.equal(r.w.stop, null, JSON.stringify(r.w.stop));
    assert.equal(r.w.completionPending, false);
    assert.equal(r.phase, Phase.FIGHT);
    assert.ok(r.hasFight, 'the FIGHT members are rebuilt');
    // A re-opened fight_phase_start window would stop the continuation on a window decision.
    assert.equal(r.status, 'complete', JSON.stringify(r.stop));
    assert.equal(r.actions, actions);
  });
}

test('g28 action 77 (exporter 2.1.0 recorded END_MOVEMENT, after the SHOOTING entry step): entered before that step, in MOVEMENT; the completion and SHOOTING continue exact', () => {
  const r = continueToPhaseEnd(77);
  assert.equal(r.w.completionPending, true);
  assert.equal(G28.steps[r.w.step].kind, 'phase');
  assert.equal(r.phase, Phase.MOVEMENT);
  assert.equal(r.w.hashOk, true);
  assert.equal(r.w.stop, null, JSON.stringify(r.w.stop));
  assert.equal(r.status, 'complete', JSON.stringify(r.stop));
  assert.equal(r.actions, 2);
});

/** Every module the given one imports (static `from '…'` / side-effect imports), transitively. */
function moduleGraph(entry: string): { files: Set<string>; bare: Set<string> } {
  const files = new Set<string>();
  const bare = new Set<string>();
  const todo = [entry];
  while (todo.length > 0) {
    const f = todo.pop()!;
    if (files.has(f)) continue;
    files.add(f);
    const text = readSource(f, 'utf8');
    for (const m of text.matchAll(/(?:^|\n)\s*(?:import|export)\b[^;]*?from\s+'([^']+)'|(?:^|\n)\s*import\s+'([^']+)'/g)) {
      const spec = m[1] ?? m[2];
      if (spec.startsWith('.')) todo.push(resolve(dirname(f), spec));
      else bare.add(spec);
    }
  }
  return { files, bare };
}

test('replay/warm-entry.ts is browser-safe: no node:* import and no node-data.ts anywhere in its module graph', () => {
  const g = moduleGraph(fileURLToPath(new URL('../src/replay/warm-entry.ts', import.meta.url)));
  assert.ok(g.files.size > 50, `${g.files.size} modules`);
  assert.deepEqual([...g.bare].filter((b) => b.startsWith('node:') || ['fs', 'path', 'zlib', 'url', 'os', 'module'].includes(b)), []);
  assert.deepEqual([...g.files].filter((f) => f.endsWith('/node-data.ts') || f.endsWith('/engine-context.ts')), []);
});

test('warm-entry.ts with the data tables passed in (the browser path) enters g28 action 439 like segments.ts', () => {
  const viaData = warmEntryBrowser(G28, 439, { ...UI, data: nodeEngineData() });
  const viaNode = warmEntryBeforeAction(G28, 439, UI);
  assert.equal(viaData.step, viaNode.step);
  assert.equal(viaData.hashOk, true);
  assert.equal(viaData.stop, null);
  assert.deepEqual(viaData.state, viaNode.state);
  assert.throws(() => warmEntryBrowser(G28, 439, UI), /opts\.ctxFor or opts\.data/);
});
