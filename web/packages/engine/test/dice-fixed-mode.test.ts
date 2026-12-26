// GODOT DEFECT D-DICE-1 / D-DICE-2 (wave 13, fixed mode): rollVariableCharacteristic rolls NdK+M and refuses unknown
// notation / fractions instead of String.to_int's digit join ("2D6+2" -> 262). Faithful stays pinned in
// rules-kernels.test.ts ("D-DICE-1 pinned").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rollVariableCharacteristic } from '../src/rules/dice.ts';
import { diceFixes, godotDefectsWithout, FIXED_DEFECT_IDS } from '../src/engine/defects.ts';
import { GodotRng } from '../src/rng/index.ts';

const FIX = { ndm: true, fraction: true };

test('D-DICE-1 fixed: 2D6+2 / 3D6+3 / 2D3 / 2D3+1 / D4 are rolled (N dice, then the bonus)', () => {
  for (const [v, n, lo, hi] of [['2D6+2', 2, 4, 14], ['3D6+3', 3, 6, 21], ['2D3', 2, 2, 6], ['2D3+1', 2, 3, 7], ['D4', 1, 1, 4]] as const) {
    for (let seed = 1n; seed <= 40n; seed++) {
      const draws: number[] = [];
      const rng = new GodotRng(seed);
      const spy = { rollD6: (k: number) => { const r = rng.rollD6(k); draws.push(...r); return r; } };
      const r = rollVariableCharacteristic(v, spy as never, FIX);
      assert.ok(r.rolled && r.value >= lo && r.value <= hi, `${v} seed ${seed}: ${JSON.stringify(r)}`);
      assert.equal(draws.length, n, `${v}: ${n} dice drawn`);
    }
  }
  // faithful: the digit join (the defect, pinned)
  assert.equal(rollVariableCharacteristic('2D6+2', new GodotRng(1n)).value, 262);
  assert.equal(rollVariableCharacteristic('3D6+3', new GodotRng(1n)).value, 363);
});

test('D-DICE-1 fixed: the notations Godot rolls draw exactly as before', () => {
  for (const v of ['D3', 'D6', '2D6', '4D6', 'D6+2', 'D3+1', '3', '']) {
    for (let seed = 1n; seed <= 20n; seed++) {
      assert.deepEqual(rollVariableCharacteristic(v, new GodotRng(seed), FIX), rollVariableCharacteristic(v, new GodotRng(seed)), `${v} seed ${seed}`);
    }
  }
});

test('D-DICE-1 fixed: an unknown dice notation counts 1 (faithful: to_int, "XD6" -> 6)', () => {
  assert.equal(rollVariableCharacteristic('XD6', new GodotRng(1n)).value, 6);
  assert.deepEqual(rollVariableCharacteristic('XD6', new GodotRng(1n), FIX), { value: 1, rolled: false, notation: 'XD6', roll: 0 });
});

test('D-DICE-2 fixed: a fractional characteristic counts 1 (faithful: to_int, "2.5" -> 2)', () => {
  assert.equal(rollVariableCharacteristic('2.5', new GodotRng(1n)).value, 2);
  assert.deepEqual(rollVariableCharacteristic('2.5', new GodotRng(1n), { fraction: true }), { value: 1, rolled: false, notation: '2.5', roll: 0 });
});

test('diceFixes(ctx): each switch on its own; both listed as fixed', () => {
  const ctx = (s: ReadonlySet<never>) => ({ settings: { godotDefects: s } });
  assert.deepEqual(diceFixes({ settings: {} }), { ndm: false, fraction: false }, 'faithful by default');
  assert.deepEqual(diceFixes(ctx(godotDefectsWithout('D-DICE-1') as never)), { ndm: true, fraction: false });
  assert.deepEqual(diceFixes(ctx(godotDefectsWithout('D-DICE-2') as never)), { ndm: false, fraction: true });
  assert.ok(FIXED_DEFECT_IDS.includes('D-DICE-1') && FIXED_DEFECT_IDS.includes('D-DICE-2'));
});
