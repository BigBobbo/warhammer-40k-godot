// Event packs in the List library (public/calc/packview.mjs) and the pack file the app ships.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'fs';

const P = await import(new URL('../public/calc/packview.mjs', import.meta.url).href);

test('every pack the app lists has its file, with readable lists', () => {
  for (const k of P.PACKS) {
    const f = new URL(`../public/calc/${k.url}`, import.meta.url);
    assert.ok(existsSync(f), `${k.url} missing`);
    const d = JSON.parse(readFileSync(f, 'utf8'));
    assert.equal(d.id, k.id);
    assert.ok(d.lists.length > 0);
    for (const l of d.lists) {
      assert.ok(l.player && l.text, `a list without player or text in ${k.id}`);
      assert.ok(Array.isArray(l.detachments));
    }
  }
});

test('search: every word must match the player, faction, detachments or disposition (accents and apostrophes ignored)', () => {
  const lists = [
    { player: 'Zoë Smith', faction: 'Iron Hands', detachments: ["Medusa's Wrath", 'Phobos Shadow Force'], disposition: 'Purge the Foe' },
    { player: 'Bob Jones', faction: 'Orks', detachments: ['War Horde'], disposition: 'Take and Hold' },
  ];
  assert.equal(P.packMatches(lists, '').length, 2);
  assert.deepEqual(P.packMatches(lists, 'zoe').map(l => l.player), ['Zoë Smith']);
  assert.deepEqual(P.packMatches(lists, 'medusa’s wrath').map(l => l.player), ['Zoë Smith']);
  assert.deepEqual(P.packMatches(lists, 'orks hold').map(l => l.player), ['Bob Jones']);
  assert.deepEqual(P.packMatches(lists, 'orks purge'), []);
});
