// rules/attached.ts forward-list reverse index (perf, session AI2): on a pipeline-tracked state the
// forward scan of attachedUnitTargetId is answered from an index keyed on core/epoch attachVersion;
// every applier write that can change the unit set / order or an attachment bumps it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyChanges } from '../src/core/diff.ts';
import { attachVersion, trackState } from '../src/core/epoch.ts';
import { attachedUnitTargetId } from '../src/rules/attached.ts';

type Dict = { [k: string]: any };
const unit = (alive = true, chars: string[] | null = null): Dict => ({
  models: [{ alive }], ...(chars === null ? {} : { attachment_data: { attached_characters: chars } }),
});

function board(): Dict {
  return { units: { BG1: unit(true, ['C']), BG2: unit(true, ['C', 'D']), C: unit(), D: unit(), E: unit() } };
}

test('the index answers as the scan on a tracked state and follows attachment writes', () => {
  const s = board();
  trackState(s);
  const plain = board(); // untracked: always the scan
  assert.equal(attachedUnitTargetId('C', s), 'BG1');
  assert.equal(attachedUnitTargetId('C', plain), 'BG1');
  assert.equal(attachedUnitTargetId('D', s), 'BG2');
  assert.equal(attachedUnitTargetId('E', s), 'E');
  // the first bodyguard loses its last model: the alive test stays live (no version bump needed)
  s.units.BG1.models[0].alive = false;
  assert.equal(attachedUnitTargetId('C', s), 'BG2');
  s.units.BG1.models[0].alive = true;
  // attachment writes through the appliers bump the version
  for (const [path, value, c, want] of [
    ['units.BG1.attachment_data', { attached_characters: [] }, 'C', 'BG2'],
    ['units.BG2.attachment_data.attached_characters', ['D'], 'C', 'C'],
    ['units.E.attachment_data', { attached_characters: ['C'] }, 'C', 'E'],
  ] as const) {
    const v = attachVersion(s);
    applyChanges(s, [{ op: 'set', path, value }]);
    assert.ok(attachVersion(s) > v, `${path} bumps the version`);
    assert.equal(attachedUnitTargetId(c, s), want, path);
  }
  // a new unit listing D, then the unit removed
  applyChanges(s, [{ op: 'set', path: 'units.BG0', value: unit(true, ['D']) }]);
  assert.equal(attachedUnitTargetId('D', s), 'BG2', 'insertion order: BG2 comes before BG0');
  applyChanges(s, [{ op: 'remove', path: 'units.BG2' }]);
  assert.equal(attachedUnitTargetId('D', s), 'BG0');
  // writes elsewhere leave the version alone
  const v = attachVersion(s);
  applyChanges(s, [{ op: 'set', path: 'units.C.models.0.alive', value: true }, { op: 'set', path: 'meta.phase', value: 7 }]);
  assert.equal(attachVersion(s), v);
});
