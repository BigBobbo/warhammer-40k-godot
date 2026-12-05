// Community models (public/calc/community.mjs): the Tabletop Simulator Workshop items offered per army in 🧩 Models.
// The app keeps only their ids and titles (the models download from Steam to the player's browser), each army's
// items are its own datasheets' (the fixes name real datasheets), the Space Marine chapters get the Space Marines'.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import * as DC from '../public/js/vendor/40kdc-data.mjs';
import { applyDataPatches } from '../public/js/lib/data-patches.mjs';
import { COMMUNITY, ALSO, communityFor, communityRows, workshopLink } from '../public/calc/community.mjs';
import { matchSheet } from '../public/calc/tts.mjs';

applyDataPatches(DC.RAW_DATA);
const FACTIONS = new Set(DC.RAW_DATA.factions.map(f => f.id));
const sheetsOf = (f) => [...new Set(DC.RAW_DATA.units.filter(u => u.faction_id === (ALSO[f] ?? f)).map(u => u.name))];

test('every entry is an army of the app, with Workshop ids and titles only (no file links: nothing of the models is kept here)', () => {
  assert.ok(Object.keys(COMMUNITY).length >= 1);
  for (const [army, items] of Object.entries(COMMUNITY)) {
    assert.ok(FACTIONS.has(army), `${army} is a faction id of the app`);
    assert.ok(Array.isArray(items) && items.length, `${army}: at least one item`);
    assert.equal(new Set(items.map(i => i.id)).size, items.length, `${army}: no item twice`);
    for (const it of items) {
      assert.match(it.id, /^\d{5,20}$/, `${army}: ${it.id} is a Workshop id`);
      assert.ok(typeof it.title === 'string' && it.title.length > 3, `${army} ${it.id}: a title`);
      assert.deepEqual(Object.keys(it).filter(k => !['id', 'title', 'fix'].includes(k)), [], `${army} ${it.id}: only id, title and fix`);
    }
  }
  const src = readFileSync(new URL('../public/calc/community.mjs', import.meta.url), 'utf8');
  assert.deepEqual([...src.matchAll(/https?:\/\/[^\s'"`)]+/g)].map(m => m[0]).filter(u => !/^https:\/\/steamcommunity\.com\/sharedfiles\/filedetails\/\?id=\$?/.test(u)), [], 'no link but to a Workshop page');
});

test('the fixes give a model name the matcher misses (or gets wrong) to a datasheet of that army, or to none', () => {
  for (const [army, items] of Object.entries(COMMUNITY)) {
    const sheets = sheetsOf(army);
    for (const it of items) {
      for (const [model, sheet] of Object.entries(it.fix ?? {})) {
        // "" takes away a false match of the matcher
        assert.ok(sheet === '' || sheets.includes(sheet), `${army} ${it.id}: "${sheet}" is one of its datasheets`);
        assert.notEqual(matchSheet(model, sheets)?.sheet ?? '', sheet, `${army} ${it.id}: "${model}" needs its fix (the matcher alone does not give "${sheet}")`);
      }
    }
  }
  // the Custodes' item: the Null Maidens are the Anathema Psykana now
  assert.equal(COMMUNITY['adeptus-custodes'][0].fix['Null Maiden Rhino'], 'Anathema Psykana Rhino');
});

test('communityFor: an army\'s own items, then (a Space Marine chapter) the Space Marines\'; none for an army without', () => {
  assert.equal(communityFor('adeptus-custodes')[0].id, '3320481953');
  for (const c of ['space-wolves', 'blood-angels', 'dark-angels', 'ultramarines', 'black-templars']) {
    assert.equal(ALSO[c], 'adeptus-astartes');
    const got = communityFor(c).map(i => i.id), own = (COMMUNITY[c] ?? []).map(i => i.id), sm = (COMMUNITY['adeptus-astartes'] ?? []).map(i => i.id);
    assert.deepEqual(got, [...own, ...sm.filter(id => !own.includes(id))], `${c}: own first, then the Space Marines'`);
  }
  assert.deepEqual(communityFor('no-such-army'), []);
  assert.deepEqual(communityFor(undefined), []);
});

test('communityRows: one row per item for the armies on the board, an item both armies have once, armies without an id skipped', () => {
  const custodes = { side: 'A', id: 'adeptus-custodes', name: 'Adeptus Custodes' };
  const rows = communityRows([custodes, { side: 'B', id: 'adeptus-custodes', name: 'Adeptus Custodes' }, { side: 'B', id: null, name: 'Unknown faction' }]);
  assert.deepEqual(rows.map(r => [r.side, r.army, r.item.id]), COMMUNITY['adeptus-custodes'].map(i => ['A', 'Adeptus Custodes', i.id]));
  assert.deepEqual(communityRows([]), []);
  assert.deepEqual(communityRows(undefined), []);
  assert.equal(workshopLink('3320481953'), 'https://steamcommunity.com/sharedfiles/filedetails/?id=3320481953');
});
