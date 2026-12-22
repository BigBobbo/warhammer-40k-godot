// AI stratagem-window decisions (decide_window_stratagem) against every
// decision recorded in the committed replay bundles (bundle v2
// ai_window_decisions; 1,606 decisions in 18 games). See
// test/support/window-oracle.ts for how the state at each window is rebuilt.
//
// Gate: no decision may differ from Godot's. Decisions that need a codex AI
// scorer not ported yet must stop with NotPortedError naming it — only the
// three listed below are allowed (any new one is a regression).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { REPLAY_DIR, loadAiData } from './support/setup-oracle.ts';
import { runWindowOracle, type WindowCheck } from './support/window-oracle.ts';

const data = loadAiData();
const bundles = readdirSync(REPLAY_DIR).filter((f) => f.endsWith('.json.gz')).sort();

const KNOWN_NOT_PORTED = [
  /OrkCodex11e\.ai_kind \/ ai_score \(faction_ork_kult_of_speed_dakkastorm\)/,
  /CustodesCodex11e\.ai_kind \/ ai_score \(faction_ac_lions_of_the_emperor_/,
  /datasheet ability ai_score \(cus11e_ab_purity_of_execution /,
];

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

test('coverage: most recorded window decisions are reproduced (uses included)', () => {
  const ok = all.filter((c) => c.ok);
  assert.ok(all.length >= 1600, `only ${all.length} decisions`);
  assert.ok(ok.length >= 1540, `matched ${ok.length}/${all.length}`);
});

test('negative control: the AI really decides (a CP-starved FIRE OVERWATCH declines)', async () => {
  const { decideFireOverwatchWindow11e } = await import('../src/reactive/window.ts');
  const out = decideFireOverwatchWindow11e({} as never, { name: 'FIRE OVERWATCH', targets: [] }, 1);
  assert.equal(out.use, false);
  assert.match(out.considered[0], /CP 1 < 2/);
});
