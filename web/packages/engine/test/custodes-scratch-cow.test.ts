// Scratch (src/codex/custodes/common.ts) is copy-on-write: the source state is
// never written (it is deep-frozen here, so any in-place write would throw) and
// the scratch after a mix of set / add / remove / strict writes, through both
// `apply` and the scratch `tx`, equals a deep copy with the same writes applied.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { applyChanges, applyStrictOps, cloneValue } from '../src/core/diff.ts';
import type { Change, StrictOp } from '../src/core/diff.ts';
import { fromBundle } from '../src/replay/source.ts';
import { withScratch } from '../src/codex/custodes/common.ts';

type Dict = { [k: string]: any };
const deepFreeze = (v: unknown): void => {
  if (v === null || typeof v !== 'object' || Object.isFrozen(v)) return;
  Object.freeze(v);
  for (const k of Object.keys(v as object)) deepFreeze((v as Dict)[k]);
};

const url = new URL('./fixtures/replay-astartes/g28_wvc_disruption_vs_purge_the_foe_1_4028.json.gz', import.meta.url);
const src = fromBundle(JSON.parse(gunzipSync(readFileSync(url)).toString()), 'g28');

test('Scratch is copy-on-write: the frozen source is never written; the result equals a deep copy with the same writes', () => {
  const source = cloneValue(src.initialState) as Dict;
  const ids = Object.keys(source.units);
  const [a, b] = [ids[0], ids[1]];
  deepFreeze(source);
  const own: Change[] = [
    { op: 'set', path: `units.${a}.flags.cus11e_katah_kaptaris`, value: true },
    { op: 'set', path: `units.${a}.models.0.current_wounds`, value: 1 },
    { op: 'set', path: `units.${b}.flags.new_dict.deep`, value: { x: [1, 2] } },
    { op: 'add', path: 'phase_log', value: { type: 'TEST' } },
  ];
  const viaTx: Change[] = [
    { op: 'set', path: `units.${a}.flags.cus11e_readied`, value: false },
    { op: 'remove', path: `units.${b}.models`, index: 0 },
    { op: 'set', path: 'meta.battle_round', value: 3 },
  ];
  const strict: StrictOp[] = [{ op: 'put', segs: ['units', a, 'flags', 'strict_key'], value: 7 }];
  const { result, diffs } = withScratch(source, (s) => {
    s.apply(own);
    s.tx.apply('mid_action', viaTx);
    s.tx.applyStrict('mid_action', strict);
    // later reads see the writes
    assert.equal(s.state.units[a].flags.cus11e_katah_kaptaris, true);
    assert.equal(s.state.meta.battle_round, 3);
    return s.state;
  });
  const expected = cloneValue(source) as Dict;
  applyChanges(expected, own);
  applyChanges(expected, viaTx);
  applyStrictOps(expected, strict);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), JSON.parse(JSON.stringify(expected)));
  assert.deepEqual(Object.keys(result.units[a].flags), Object.keys(expected.units[a].flags), 'key order kept');
  assert.deepEqual(diffs, [...own, ...viaTx], 'collected in order (strict ops carry no changes)');
  // untouched subtrees are shared, touched ones are not
  assert.equal(result.units[ids[2]], source.units[ids[2]]);
  assert.notEqual(result.units[a], source.units[a]);
  assert.equal(result.units[a].meta, source.units[a].meta);
});
