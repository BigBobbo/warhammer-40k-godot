// The Board's stratagem hint: which stratagem (or which one on each unit) is worth suggesting.
// Run: node --test server/tests/calc-stratpick.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const P = await import(new URL('../public/calc/stratpick.mjs', import.meta.url).href);

test('worth a mention: 5 points more likely destroyed, or a wound and 15% more damage', () => {
  assert.equal(P.worthIt({ pWipe: 0.10, meanWounds: 4 }, { pWipe: 0.15, meanWounds: 4 }).ok, true);
  assert.equal(P.worthIt({ pWipe: 0.10, meanWounds: 4 }, { pWipe: 0.12, meanWounds: 4.5 }).ok, false);
  assert.equal(P.worthIt({ pWipe: 0, meanWounds: 1 }, { pWipe: 0, meanWounds: 4 }).ok, true);
  // 1 wound more on 10 is under 15%: not worth it
  assert.equal(P.worthIt({ pWipe: 0, meanWounds: 10 }, { pWipe: 0, meanWounds: 11 }).ok, false);
  assert.ok(P.worthIt({ pWipe: 0.1, meanWounds: 2 }, { pWipe: 0.3, meanWounds: 5 }).score > P.worthIt({ pWipe: 0.1, meanWounds: 2 }, { pWipe: 0.2, meanWounds: 5 }).score);
});

test('one stratagem per unit, each once (15.01): a unit whose best is taken takes its next best', () => {
  const gh = [{ unit: 'GH', skey: 'EXPLOSIVES', score: 3 }, { unit: 'GH', skey: 'REROLL', score: 1 }];
  const tm = [{ unit: 'TM', skey: 'EXPLOSIVES', score: 2.5 }, { unit: 'TM', skey: 'FIRE', score: 2 }];
  const pick = P.pickCombo([gh, tm]);
  assert.deepEqual(pick.map(x => `${x.unit}:${x.skey}`), ['GH:EXPLOSIVES', 'TM:FIRE']);
  // the unit with the bigger best picks first, whatever the order given
  assert.deepEqual(P.pickCombo([tm, gh]).map(x => `${x.unit}:${x.skey}`), ['GH:EXPLOSIVES', 'TM:FIRE']);
  // nothing left for the second unit: no combination
  assert.equal(P.pickCombo([gh, [{ unit: 'TM', skey: 'EXPLOSIVES', score: 2 }]]).length, 1);
  assert.equal(P.pickCombo([gh, []]).length, 1);
});

test('the combination is shown only when it beats the best single stratagem', () => {
  const base = { pWipe: 0.1, meanWounds: 3 };
  assert.ok(P.comboBeats(base, { pWipe: 0.4, meanWounds: 6 }, 10));
  assert.equal(P.comboBeats(base, { pWipe: 0.2, meanWounds: 4 }, 12), null);
  assert.equal(P.comboBeats(base, { pWipe: 0.11, meanWounds: 3.2 }, null), null);
});
