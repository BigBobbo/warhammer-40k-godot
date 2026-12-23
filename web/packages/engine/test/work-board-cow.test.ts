// Copy-on-write scratch boards (perf, not in Godot) must never write the live state:
// - data/loadout/view.ts stampSafeView: loadout stamps land on stamp-absorbing copies;
// - phases/shooting/phase.ts unitsWorkBoard: stamps + applySetDiffsToBoard's model-field sets land
//   on copies; detachWorkBoard freezes the board before the live state changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cloneValue, applyChanges } from '../src/core/index.ts';
import { fromBundle, engineContextFor } from '../src/replay/index.ts';
import { readReplayFile } from '../src/replay/cli.ts';
import { stampSafeView, unitNeedsLoadoutStamp } from '../src/data/loadout/view.ts';
import { ensureLoadoutResolved } from '../src/data/loadout/stamping.ts';
import { loadoutOf } from '../src/stratagems/live-rules.ts';
import { applySetDiffsToBoard, detachWorkBoard, unitsWorkBoard } from '../src/phases/shooting/phase.ts';
import { Phase } from '../src/state/schema.ts';
import { boardSource } from '../src/core/board-share.ts';

type Obj = { [key: string]: any };
const DIR = new URL('./fixtures/replay/', import.meta.url);
const CF = readdirSync(fileURLToPath(DIR)).filter((f) => /^cf_.*\.json\.gz$/.test(f)).sort();

test('stampSafeView / unitsWorkBoard: stamping every unit and writing every model field leaves the live state untouched (cf games, every SHOOTING step)', () => {
  let states = 0;
  let stampedViews = 0;
  for (const f of CF) {
    const src = fromBundle(readReplayFile(fileURLToPath(new URL(f, DIR))) as Obj, f);
    const ctx = engineContextFor(src);
    const lc = loadoutOf(ctx);
    const s = cloneValue(src.initialState) as Obj;
    for (const st of src.steps) {
      for (const b of st.batches ?? []) applyChanges(s, b.changes);
      if (Number(s.meta?.phase) !== Phase.SHOOTING) continue;
      const before = JSON.stringify(s);
      const view = stampSafeView(s);
      if (Object.keys(s.units).some((id) => unitNeedsLoadoutStamp(s.units[id]))) stampedViews++;
      for (const id of Object.keys(view.units)) ensureLoadoutResolved(view.units[id], lc);
      for (const id of Object.keys(view.units)) assert.equal(unitNeedsLoadoutStamp(view.units[id]), false, `${f}: ${id} stamped in the view`);
      const work = unitsWorkBoard(s);
      for (const id of Object.keys(work.units)) ensureLoadoutResolved(work.units[id], lc);
      const diffs = Object.keys(work.units).flatMap((id) => (work.units[id].models as Obj[]).map((_m, i) => ({ op: 'set', path: `units.${id}.models.${i}.current_wounds`, value: -7 })));
      applySetDiffsToBoard(work, diffs as never);
      for (const id of Object.keys(work.units)) for (const m of work.units[id].models as Obj[]) assert.equal(m.current_wounds, -7);
      detachWorkBoard(work);
      assert.equal(JSON.stringify(s), before, `${f} step ${st.step}: the live state is untouched`);
      states++;
    }
  }
  assert.ok(states > 100, `${states} SHOOTING states`);
  assert.ok(stampedViews > 0, 'some state had units left to stamp');
});

test('detachWorkBoard: after it, live changes do not reach the work board', () => {
  const live: Obj = { units: { A: { _loadout_version: 99, models: [{ alive: true, current_wounds: 2 }], attachment_data: { attached_characters: ['C'] } } } };
  const work = unitsWorkBoard(live);
  assert.equal(boardSource(work.units.A), live.units.A, 'a stamped unit is shared until written');
  detachWorkBoard(work);
  live.units.A.attachment_data.attached_characters.push('D');
  live.units.A.models[0].alive = false;
  assert.deepEqual(work.units.A.attachment_data.attached_characters, ['C']);
  assert.equal(work.units.A.models[0].alive, true);
});

test('unitsWorkBoard: the PRIME TARGET single re-roll spent in place on a board unit stays off the live unit (g54 SHOOTING#2)', () => {
  // CustodesCodex11e.auto_single_reroll_damage -> take_single_reroll writes the attacker's
  // flags.cus11e_prime_target in place (GODOT DEFECT Z4-1); in Godot the attacker is a board copy.
  const grant = { hit: true, wound: true, damage: true, sm11e_aquilon: true };
  const live: Obj = { units: { L: { _loadout_version: 99, models: [{ alive: true }], flags: { has_shot: false, cus11e_prime_target: grant } }, X: { _loadout_version: 99, models: [{ alive: true }], flags: {} } } };
  const work = unitsWorkBoard(live);
  assert.notEqual(work.units.L.flags, live.units.L.flags, 'a unit carrying the grant gets its own flags dict');
  assert.equal(boardSource(work.units.X), live.units.X, 'other stamped units stay shared until written');
  work.units.L.flags.cus11e_prime_target = { ...grant, damage: false };
  assert.equal(live.units.L.flags.cus11e_prime_target.damage, true);
  assert.equal(work.units.L.flags.has_shot, false, 'the rest of the flags read as before');
});
