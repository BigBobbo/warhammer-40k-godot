// Setup-phase AI parity against recorded Godot AI-vs-AI games: every
// deployment / reserves / first-turn roll-off action Godot's AI took in the 18
// committed replay bundles (4 codex-free, 14 Orks / Custodes) is reproduced by
// decide() + the driver's failed-deployment chain, positions bit-exact as
// float32 (test/support/setup-oracle.ts). g09 exercises an auto-matched shipped
// plan (Orks — Recon Stomps on Hammer and Anvil): plan reserves, plan
// placements and the formula fallback for unplanned units.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { REPLAY_DIR, loadAiData, runSetupOracle } from './support/setup-oracle.ts';

const data = loadAiData();
const bundles = readdirSync(REPLAY_DIR).filter((f) => f.endsWith('.json.gz')).sort();

test('the replay fixtures are all here (4 codex-free + 14 codex games)', () => {
  assert.equal(bundles.length, 18);
  assert.equal(bundles.filter((f) => f.startsWith('cf_')).length, 4);
});

for (const file of bundles) {
  test(`setup-phase AI decisions match Godot: ${file}`, () => {
    const r = runSetupOracle(file, data);
    assert.equal(r.stopped, null, r.stopped ?? '');
    const bad = r.checks.filter((c) => !c.ok);
    assert.deepEqual(bad.map((c) => `#${c.index} ${c.type} P${c.player}: ${c.detail}`), []);
    // Every setup action of the game was an AI decision: deployment through CONFIRM_FIRST_TURN.
    assert.ok(r.checks.length >= 24, `only ${r.checks.length} setup actions checked`);
    assert.equal(r.checks.at(-1)!.type, 'CONFIRM_FIRST_TURN');
  });
}

test('the oracle exercises the driver retry / reserves chain and the plan path', () => {
  const g01 = runSetupOracle('cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz', data);
  assert.ok(g01.checks.some((c) => c.rejected > 0), 'no rejected first decision: the retry chain was not exercised');
  assert.ok(g01.checks.some((c) => c.type === 'PLACE_IN_RESERVES'));
  const g09 = runSetupOracle('g09_ovc_purge_the_foe_vs_reconnaissance_1_4009.json.gz', data);
  assert.equal(g09.firstFailure, -1);
});

test('negative control: a different AI seed diverges', () => {
  const r = runSetupOracle('cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz', data, { seedDelta: 1 });
  assert.notEqual(r.firstFailure, -1);
});
