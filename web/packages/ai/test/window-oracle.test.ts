// AI stratagem-window decisions (decide_window_stratagem) against every
// decision recorded in the committed replay bundles (bundle v2
// ai_window_decisions; 1,606 decisions in 18 games). See
// test/support/window-oracle.ts for how the state at each window is rebuilt.
//
// Gate: every recorded decision is reproduced exactly (1,606 / 1,606). A codex
// AI scorer that is not ported throws NotPortedError naming it; none may
// appear in these games (KNOWN_NOT_PORTED is empty).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { REPLAY_DIR, loadAiData } from './support/setup-oracle.ts';
import { runWindowOracle, type WindowCheck } from './support/window-oracle.ts';

const data = loadAiData();
const bundles = readdirSync(REPLAY_DIR).filter((f) => f.endsWith('.json.gz')).sort();

const KNOWN_NOT_PORTED: RegExp[] = [];

const all: WindowCheck[] = [];
for (const file of bundles) {
  test(`window decisions match Godot: ${file}`, () => {
    const r = runWindowOracle(file, data);
    assert.equal(r.stopped, null);
    all.push(...r.checks);
    const mism = r.checks.filter((c) => c.kind === 'mismatch');
    assert.deepEqual(mism.map((c) => `#${c.seq} ${c.windowId} P${c.player}: ${c.detail}`), []);
    const unexpected = r.checks.filter((c) => c.kind === 'error' && !KNOWN_NOT_PORTED.some((re) => re.test(c.detail)));
    assert.deepEqual(unexpected.map((c) => `#${c.seq} ${c.windowId}: ${c.detail}`), []);
    if (file.startsWith('cf_')) assert.ok(r.checks.length > 0 && r.checks.every((c) => c.ok), 'codex-free games: every decision matches');
  });
}

test('coverage: every recorded window decision is reproduced (uses included)', () => {
  const ok = all.filter((c) => c.ok);
  assert.ok(all.length >= 1600, `only ${all.length} decisions`);
  assert.ok(ok.length === all.length, `matched ${ok.length}/${all.length}`);
});

test('negative control: the AI really decides (a CP-starved FIRE OVERWATCH declines)', async () => {
  const { decideFireOverwatchWindow11e } = await import('../src/reactive/window.ts');
  const out = decideFireOverwatchWindow11e({} as never, { name: 'FIRE OVERWATCH', targets: [] }, 1);
  assert.equal(out.use, false);
  assert.match(out.considered[0], /CP 1 < 2/);
});
