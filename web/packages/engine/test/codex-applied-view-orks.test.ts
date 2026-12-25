// core/diff.ts appliedView(state, diffs) (C1): the copy-on-write view of the
// state after `diffs`, as the Ork read-after-write sites use it (perf:
// replaces applyChanges(cloneValue(state), diffs) in OrkAbilities11e
// withApplied, OrkEnhancements11e.use, OrkDetachments11e.on_unit_has_shot). Checked on Godot's own board states
// (the passive-ability golden's seven variants) with every diff shape the
// applier takes: set (existing / new / nested-missing keys, array items,
// whole units), remove by key and at an array index, add to an array, a set
// below a scalar (dropped), out-of-range indices (dropped), and chained calls.
// The result reads exactly like the clone-then-apply state, and the live
// state is left untouched.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { appliedView, applyChanges, cloneValue } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { readFixture } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';

const GOLDEN = new URL('./fixtures/godot-ork-passive-goldens.json.gz', import.meta.url);
const golden: Obj | null = existsSync(GOLDEN) ? readFixture(GOLDEN) : null;

function diffsFor(s: Obj, salt: number): Change[] {
  const ids = Object.keys(s.units).sort();
  const pick = (i: number): string => ids[(i * 7 + salt) % ids.length];
  const a = pick(1);
  const b = pick(2);
  const c = pick(3);
  const d = pick(4);
  const aModels = (s.units[a].models as unknown[]).length;
  return [
    { op: 'set', path: `units.${a}.flags.ork11e_test`, value: { player: 1, n: salt } },
    { op: 'set', path: `units.${a}.models.0.current_wounds`, value: 1 },
    { op: 'set', path: `units.${a}.models.${aModels - 1}.position`, value: { x: 100 + salt, y: 200 } },
    { op: 'set', path: `units.${b}.new_branch.deeper.leaf`, value: [1, 2, 3] },
    { op: 'add', path: `units.${b}.meta.keywords`, value: 'TEST KEYWORD' },
    { op: 'remove', path: `units.${c}.flags` },
    { op: 'remove', path: `units.${d}.models`, index: 0 },
    { op: 'set', path: `units.U_NEW_${salt}`, value: { id: `U_NEW_${salt}`, owner: 2, models: [] } },
    { op: 'set', path: `players.1.cp`, value: 3 + salt },
    { op: 'set', path: `units.${a}.owner.below_a_scalar`, value: 1 },
    { op: 'set', path: `units.${a}.models.999.alive`, value: false },
    { op: 'set', path: `units.${a}.flags.ork11e_test.n`, value: -salt },
  ] as Change[];
}

test('appliedView reads like applyChanges(cloneValue(state)) and leaves the state untouched', { skip: golden === null ? 'golden not exported' : false }, () => {
  let checked = 0;
  for (const v of (golden as Obj).variants as Obj[]) {
    for (let salt = 0; salt < 5; salt++) {
      const live: Obj = cloneValue(v.state);
      const liveText = JSON.stringify(live);
      const diffs = diffsFor(live, salt);
      const ref = cloneValue(live);
      applyChanges(ref, diffs);
      const got = appliedView(live, diffs);
      assert.equal(JSON.stringify(got), JSON.stringify(ref), `${v.name} salt ${salt}: reads`);
      assert.equal(JSON.stringify(live), liveText, `${v.name} salt ${salt}: live state untouched`);
      // Chained (the Ork afterUnitShot / Thievin' Scavengers loops): a view of a view.
      const more: Change[] = [{ op: 'set', path: `units.${Object.keys(live.units)[0]}.flags.second`, value: true } as Change, ...diffsFor(live, salt + 11)];
      const ref2 = cloneValue(ref);
      applyChanges(ref2, more);
      const got2 = appliedView(got, more);
      assert.equal(JSON.stringify(got2), JSON.stringify(ref2), `${v.name} salt ${salt}: chained reads`);
      assert.equal(JSON.stringify(got), JSON.stringify(ref), `${v.name} salt ${salt}: the first view untouched by the second`);
      assert.equal(JSON.stringify(live), liveText, `${v.name} salt ${salt}: live state untouched by the chain`);
      checked += 1;
    }
  }
  assert.equal(checked, 35);
  assert.equal(JSON.stringify(appliedView((golden as Obj).variants[0].state, [])), JSON.stringify((golden as Obj).variants[0].state), 'no diffs: reads as the state');
});
