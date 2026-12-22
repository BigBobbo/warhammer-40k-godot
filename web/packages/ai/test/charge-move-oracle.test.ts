// Charge-move placement parity (AIDecisionMaker._compute_charge_move and the
// _cm_* helpers, :19860-20385): every APPLY_CHARGE_MOVE Godot's AI took in the
// 18 committed replay bundles is reproduced bit-exact (per-model paths as
// float32, description) on Godot's own state (test/support/charge-move-oracle.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { REPLAY_DIR, loadAiData } from './support/setup-oracle.ts';
import { runChargeMoveOracle } from './support/charge-move-oracle.ts';

const data = loadAiData();
const bundles = readdirSync(REPLAY_DIR).filter((f) => f.endsWith('.json.gz')).sort();
let total = 0;

for (const file of bundles) {
  test(`charge moves match Godot: ${file}`, () => {
    const r = runChargeMoveOracle(file, data);
    total += r.length;
    assert.ok(r.length > 0, 'no APPLY_CHARGE_MOVE in the game');
    assert.deepEqual(r.filter((x) => !x.ok).map((x) => `#${x.index} ${x.unit}: ${x.detail}`), []);
  });
}

test('the oracle covered every recorded charge move (209 in 18 games)', () => {
  assert.equal(total, 209);
});
