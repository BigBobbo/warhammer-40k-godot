// Combat Calc 1.212.0 — rules on the attacker's own strength: "below starting strength" / "below half-strength",
// for this unit and for "a friendly X unit" (Might of the Moritoi). Run: node --test server/tests/calc-self-strength.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const R = await import(new URL('../public/calc/rules.mjs', import.meta.url).href);

const MORITOI = '• While a friendly Adeptus Custodes Dreadnought unit is at starting strength, that unit has +2 OC.\n• While a friendly ADEPTUS CUSTODES DREADNOUGHT unit is below starting strength, that unit’s attacks can re-roll hit rolls of 1.\n• While a friendly ADEPTUS CUSTODES DREADNOUGHT unit is below half-strength, that unit’s attacks can:\n• Re-roll hit rolls of 1.\n• Re-roll wound rolls of 1.';
const DREAD = ['ADEPTUS CUSTODES', 'IMPERIUM', 'VEHICLE', 'WALKER', 'DREADNOUGHT'];

test('Might of the Moritoi: two rules, on the Dreadnought\'s own strength, nothing left unread', () => {
  const p = R.parseOffensive(MORITOI);
  const rules = [p, ...(p.more ?? [])];
  assert.equal(rules.length, 2);
  const [start, half] = rules;
  assert.deepEqual(start.effects.map(e => e.label), ['Re-roll hit 1s']);
  assert.deepEqual(half.effects.map(e => e.label), ['Re-roll hit 1s', 'Re-roll wound 1s']);
  for (const r of rules) { assert.equal(r.conds.unknown, false); assert.deepEqual(r.conds.selfAny, ['ADEPTUS CUSTODES DREADNOUGHT']); }
  assert.ok(start.conds.selfBelowStart && !start.conds.selfBelowHalf);
  assert.ok(half.conds.selfBelowHalf);
});

test('they switch on with the strength, and only for a Custodes Dreadnought', () => {
  const p = R.parseOffensive(MORITOI), [start, half] = [p, ...p.more];
  const on = (r, ctx, kw = DREAD) => R.conditionsMet(r.conds, { attackerKeywords: kw, ...ctx });
  assert.ok(!on(start, {}) && !on(half, {}), 'full strength: neither');
  assert.ok(on(start, { selfBelowStart: true }) && !on(half, { selfBelowStart: true }), 'below starting strength: hit 1s');
  assert.ok(on(start, { selfBelowHalf: true }) && on(half, { selfBelowHalf: true }), 'below half: both (below half is below starting strength too)');
  assert.ok(!on(half, { selfBelowHalf: true }, ['ADEPTUS CUSTODES', 'INFANTRY']), 'not a Dreadnought: no');
  assert.equal(R.describeConditions(start.conds), 'this unit below starting strength');
});

test('"while this unit is below its Starting Strength" is read too', () => {
  const c = R.parseConditions('While this unit is below its Starting Strength, each time a model in this unit makes an attack, add 1 to the Hit roll.');
  assert.equal(c.unknown, false);
  assert.ok(c.selfBelowStart);
});
