// The New Game form's default lists (core/settings.ts): a player who only presses Start gets a legal 2000-point game.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildNewGame, setupOptions } from '@w40k/board/setup';
import { loadArmyListDetailed } from '@w40k/engine/data';
import { DEFAULT_SETTINGS } from '../src/core/settings.ts';
import { dispositionChoice } from '../src/core/dispositions.ts';
import { armyText, setupTables } from './support/tables.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- army JSON

const ng = DEFAULT_SETTINGS.newGame;

test('the default armies are the two 2000-point lists, each with a Warlord and its own Force Disposition', () => {
  const tables = setupTables();
  const opts = setupOptions(tables);
  for (const [p, name, detachments, units] of [
    [1, 'custodes_moritoi', ['Lions of the Emperor', 'Might of the Moritoi', 'Solar Watch'], 10],
    [2, 'multiple_orkasms', ['Bully Boyz', 'Flyboyz', 'Kult of Speed'], 11],
  ] as const) {
    assert.equal(ng.armies[p], name);
    const r = loadArmyListDetailed(armyText(name), p, { tables: tables.armyTables }, name);
    assert.equal(r.error, '');
    const army = r.army as Dict;
    const us = Object.values(army.units) as Dict[];
    assert.deepEqual(army.faction.detachments, detachments);
    assert.equal(us.length, units);
    assert.equal(us.reduce((n, u) => n + u.meta.points, 0), 2000);
    assert.equal(us.filter((u) => u.meta.is_warlord).length, 1);
    const c = dispositionChoice(tables.armyTables, JSON.parse(armyText(name)) as Dict, opts.dispositions, ng.dispositions[p], false);
    assert.equal(c.target, ng.dispositions[p], 'the default disposition is one the detachments give');
    assert.equal(c.declared, ng.dispositions[p], "and the list's own pick");
  }
});

test('the Gunwagons stand on a hull footprint, not the 32 mm fallback (AI2-D1)', () => {
  const units = (JSON.parse(armyText('multiple_orkasms')) as Dict).units as Dict;
  for (const id of ['U_GUNWAGON_A', 'U_GUNWAGON_B']) {
    const m = units[id].models[0];
    assert.deepEqual([m.base_type, m.base_mm, m.base_dimensions], ['rectangular', 180, { length: 100, width: 180 }]);
  }
});

test('Start on the untouched form builds a game', () => {
  const tables = setupTables();
  const terrain = setupOptions(tables).layoutsFor(ng.dispositions[1], ng.dispositions[2])[0].id;
  const { state, problems } = buildNewGame(tables, { armies: { 1: { name: ng.armies[1], text: armyText(ng.armies[1]) }, 2: { name: ng.armies[2], text: armyText(ng.armies[2]) } }, dispositions: ng.dispositions, terrain, deployment: ng.deployment, seed: ng.seed, gameId: 'default-armies', createdAt: 0 });
  assert.deepEqual(problems, []);
  assert.equal(Object.keys((state as Dict).units).length, 21);
});

test('the Rukkatrukk Squigbuggy stands on its 150 x 95 mm oval, not a 150 mm round base', () => {
  for (const list of ['multiple_orkasms', 'ork11e_codex_test']) {
    const units = (JSON.parse(armyText(list)) as Dict).units as Dict;
    const m = units.U_RUKKATRUKK_SQUIGBUGGIES_A.models[0];
    assert.deepEqual([m.base_type, m.base_mm, m.base_dimensions], ['oval', 150, { length: 95, width: 150 }], list);
  }
});
