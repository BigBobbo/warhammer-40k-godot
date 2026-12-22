// Ports of the asserts of 40k/tests/test_iss041_allocation_groups.gd and
// test_iss046_mortal_wounds_11e.gd (checklist 2.4, src/damage/allocation.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyDevastatingWounds11e, applyMortalWounds11e, applySaveRolls, buildGroups, defaultOrder, validateOrder } from '../src/damage/allocation.ts';

type O = { [k: string]: any };

function celestineUnit(): O {
  const models: O[] = [];
  for (let i = 0; i < 4; i++) models.push({ id: `ser${i}`, alive: true, wounds: 1, current_wounds: 1, save: 3, invuln: 0 });
  for (let i = 0; i < 2; i++) models.push({ id: `gem${i}`, alive: true, wounds: 1, current_wounds: 1, save: 3, invuln: 4 });
  models.push({ id: 'celestine', alive: true, wounds: 6, current_wounds: 6, save: 2, invuln: 4, is_character: true });
  return { meta: { keywords: ['INFANTRY', 'CHARACTER'], stats: {} }, models };
}

test('iss041: 05.03 groups, order constraints, 05.04 worked example', () => {
  const unit = celestineUnit();
  const groups = buildGroups(unit);
  assert.equal(groups.length, 3, 'three groups: Seraphim, Geminae, Celestine');
  const charGroups = groups.filter((g) => g.character);
  const ncGroups = groups.filter((g) => !g.character);
  assert.ok(charGroups.length === 1 && JSON.stringify(charGroups[0].model_indices) === '[6]', 'one CHARACTER group');
  assert.ok(ncGroups.length === 2 && ncGroups[0].model_indices.length + ncGroups[1].model_indices.length === 6, 'non-CHARACTER grouped by W/Sv/InSv');
  let gemId = '';
  let serId = '';
  for (const g of ncGroups) if (g.insv === 4) gemId = g.id; else serId = g.id;
  const charId = charGroups[0].id;
  assert.ok(validateOrder(groups, [gemId, serId, charId]).valid, 'chosen order legal');
  assert.ok(!validateOrder(groups, [gemId, charId, serId]).valid, 'CHARACTER before non-CHARACTER illegal');
  assert.ok(validateOrder(groups, defaultOrder(groups)).valid, 'default_order legal');

  const unit3 = celestineUnit();
  for (const m of unit3.models) if (String(m.id).startsWith('ser')) { m.wounds = 2; m.current_wounds = 2; }
  unit3.models[0].current_wounds = 1;
  const groups3 = buildGroups(unit3);
  let ser3 = '';
  let gem3 = '';
  let char3 = '';
  for (const g of groups3) if (g.character) char3 = g.id; else if (g.insv === 4) gem3 = g.id; else ser3 = g.id;
  assert.ok(!validateOrder(groups3, [gem3, ser3, char3]).valid && validateOrder(groups3, [ser3, gem3, char3]).valid, 'wounded non-CHARACTER group first');

  const res = applySaveRolls(unit, groups, [gemId, serId, charId], [6, 1, 3, 1, 5], -1, 2);
  assert.ok(res.models_destroyed.includes(4) && res.models_destroyed.includes(5), 'two 1s destroy both Geminae');
  assert.equal(res.casualties, 3, 'the 3 destroys one Seraphim');
  assert.equal(res.events.filter((e) => e.result === 'saved').length, 2, 'the 5 and 6 save');
  assert.equal(res.remaining.get(6), 6, 'Celestine untouched');

  const gemUnit = { meta: { keywords: [], stats: {} }, models: [
    { id: 'g0', alive: true, wounds: 2, current_wounds: 1, save: 3, invuln: 4 },
    { id: 'g1', alive: true, wounds: 2, current_wounds: 2, save: 3, invuln: 4 },
  ] };
  const gg = buildGroups(gemUnit);
  const r2 = applySaveRolls(gemUnit, gg, defaultOrder(gg), [4, 2], -4, 1);
  assert.equal(r2.events.filter((e) => e.result === 'saved').length, 1, 'invuln 4+ ignores AP-4');
  assert.equal(r2.events.filter((e) => e.result === 'damage')[0].model_index, 0, 'wounded model first');
  const r3 = applySaveRolls(gemUnit, gg, defaultOrder(gg), [1, 1, 1, 1, 1, 1, 1, 1], 0, 2);
  assert.ok(r3.casualties === 2 && r3.events.filter((e) => e.result === 'lost').length === 6, 'excess attacks lost');
});

test('iss046: 06.02 mortal wound priority, spill, 24.10 devastating cap', () => {
  const unit = { meta: { keywords: ['INFANTRY'], stats: {} }, models: [
    { id: 'char', alive: true, wounds: 4, current_wounds: 4, is_character: true },
    { id: 'grunt_full', alive: true, wounds: 2, current_wounds: 2 },
    { id: 'grunt_hurt', alive: true, wounds: 2, current_wounds: 1 },
  ] };
  let r = applyMortalWounds11e(unit, 1);
  assert.equal(r.events[0].model_index, 2, 'first MW to the wounded non-CHARACTER');
  r = applyMortalWounds11e(unit, 2);
  assert.equal(r.events[1].model_index, 1, 'then the unwounded non-CHARACTER');
  r = applyMortalWounds11e(unit, 5);
  assert.ok(r.events[3].model_index === 0 && r.events[4].model_index === 0, 'CHARACTER last');

  const pair = { meta: { keywords: [], stats: {} }, models: [
    { id: 'a', alive: true, wounds: 2, current_wounds: 2 },
    { id: 'b', alive: true, wounds: 2, current_wounds: 2 },
  ] };
  r = applyMortalWounds11e(pair, 5);
  assert.ok(r.applied === 4 && r.lost === 1 && r.models_destroyed.length === 2, 'spill, 1 lost');

  const intercessors = { meta: { keywords: ['INFANTRY'], stats: {} }, models: [0, 1, 2].map((i) => ({ id: `i${i}`, alive: true, wounds: 2, current_wounds: 2 })) };
  r = applyDevastatingWounds11e(intercessors, 1, 3);
  assert.equal(r.models_destroyed.length, 1);
  assert.ok(r.applied === 2 && r.lost === 1);
  r = applyDevastatingWounds11e(intercessors, 2, 3);
  assert.ok(r.models_destroyed.length === 2 && r.applied === 4 && r.lost === 2);
  r = applyDevastatingWounds11e(intercessors, 5, 3);
  assert.ok(r.models_destroyed.length === 3 && r.applied === 6 && r.lost === 9);
});

test('preferred targets: within the group / class only, never past a wounded model', () => {
  const u = { meta: { keywords: [], stats: { wounds: 1, save: 4 } }, models: [0, 1, 2, 3].map((i) => ({ id: `m${i}`, alive: true })) };
  const g = buildGroups(u);
  assert.equal(g.length, 1);
  assert.deepEqual(g[0], { id: 'grp_1_4_0', character: false, model_indices: [0, 1, 2, 3], w: 1, sv: 4, insv: 0, has_wounded: false });
  const r = applySaveRolls(u, g, defaultOrder(g), [1, 1], 0, 1, { preferred_targets: [3, 1] });
  assert.deepEqual(r.models_destroyed, [3, 1]);
  const mw = applyMortalWounds11e(u, 2, [2]);
  assert.deepEqual(mw.models_destroyed, [2, 0]);
});
