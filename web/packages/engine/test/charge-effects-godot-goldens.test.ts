// Ork Charge-phase stratagem EFFECTS (session Z3, R1's never-fired stratagems): the goldens of
// 40k/tools/parity/export_charge_effects_goldens.gd — Y6's live ChargePhase oracle with IMPENDING KRUNCH
// (Blitz Brigade: each enemy unit engaged with the WAGON that ended a charge move makes a battle-shock
// roll at -1) USED and the same charge DECLINED, three seeds. The engine replays every action Godot ran
// and must reproduce every digest exactly (test/support/charge-oracle.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { runCase } from './support/charge-oracle.ts';

type Obj = { [k: string]: any };
const GOLDENS = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-charge-effects-goldens.json.gz', import.meta.url))).toString('utf8')) as Obj;
const CASES = GOLDENS.cases as Obj[];
const byName = (n: string): Obj => CASES.find((c) => c.name === n)!;
const usedKrunch = (c: Obj): boolean => (c.steps as Obj[]).some((s) => s.action.type === 'USE_WINDOW_STRATAGEM' && String(s.action.stratagem_id).includes('impending_krunch') && s.success);
const charged = (c: Obj): boolean => (c.steps as Obj[]).some((s) => s.action.type === 'APPLY_CHARGE_MOVE' && s.success);

test('the Godot charge-effects goldens are present, from a clean tree, and exercise IMPENDING KRUNCH', () => {
  assert.equal(GOLDENS.header?.format, 'w40k-charge-goldens');
  assert.ok(!String(GOLDENS.header?.git_commit ?? '').endsWith('-dirty'), String(GOLDENS.header?.git_commit));
  assert.equal(CASES.length, 6);
  for (const c of CASES) {
    assert.equal(c.phase_done, true, `${c.name}: Godot completed the Charge phase`);
    assert.ok(charged(c), `${c.name}: the Battlewagon's charge move`);
    assert.equal(usedKrunch(c), !String(c.name).endsWith('_declined'), `${c.name}: IMPENDING KRUNCH used iff not the declined twin`);
    if (!String(c.name).endsWith('_declined')) {
      const twin = byName(`${c.name}_declined`);
      const rng = (x: Obj): number => (x.steps as Obj[])[x.steps.length - 1].digest.rng_counter;
      assert.ok(rng(c) > rng(twin), `${c.name}: the battle-shock roll at -1 drew dice the declined twin did not`);
    }
  }
});

for (const c of CASES) test(`engine matches Godot: ${c.name}`, () => runCase(c));
