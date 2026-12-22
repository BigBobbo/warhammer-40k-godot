// The attacker's default list (public/calc/default-list.mjs) imports cleanly and app.js loads it into an empty slot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';

const A = await import(new URL('../src/adapter.mjs', import.meta.url).href);
const { importArmy } = A;
const { DEFAULT_ATTACKER_LIST } = await import(new URL('../src/default-list.mjs', import.meta.url).href);

test('default attacker list imports: list "A", Custodes, 2000 pts at today\'s points, 11 units, Trajann leads Allarus', () => {
  const a = importArmy(DEFAULT_ATTACKER_LIST);
  assert.equal(a.faction, 'Adeptus Custodes');
  assert.equal(a.name, 'A');
  assert.equal(a.roster.points.total_computed, 2000);
  assert.equal(a.units.length, 11);
  assert.deepEqual(a.roster.detachments.map(d => d.ref.id), ['lions-of-the-emperor', 'might-of-the-moritoi', 'solar-watch']);
  assert.ok(a.units.some(u => /Trajann Valoris \+ Allarus Custodians/.test(u.name)), 'Trajann attached to the Allarus');
  // priced at the Munitorum Field Manual v1.7 points: nothing to flag, exactly at the limit
  const { pointsCheck, listPointsNow } = A;
  assert.deepEqual(pointsCheck(a).mismatches, []);
  assert.deepEqual([listPointsNow(a).now, listPointsNow(a).over], [2000, false]);
  // unit limits (core rules 25.03, Strike Force: 3 per datasheet): 3 Prosecutor Squads, 2 Witchseeker Squads
  const count = (n) => a.roster.units.filter(u => u.ref?.raw_name === n).length;
  assert.deepEqual([count('Prosecutor Squad'), count('Witchseeker Squad'), count('Telemon Heavy Dreadnought')], [3, 2, 2]);
});

test('app.js fills the attacker on a fresh device only (not while viewing a share link) and the bundle carries the module (offline: check-dist)', () => {
  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.match(app, /freshDevice = localStorage\.getItem\(LS_KEY\) == null;/);
  assert.match(app, /if \(!shareCode && freshDevice && !state\.texts\.A\.trim\(\)\) \{\s*state\.texts\.A = DEFAULT_ATTACKER_LIST;/);
  assert.match(app, /data-action="load-default" data-side="A"/, 'the "↺ Default list" button on army A');
  assert.match(app, /case 'load-default': \{[\s\S]{0,400}state\.texts\[side\] = DEFAULT_ATTACKER_LIST;/);
  // (offline: the module is in the bundle; web/tools/check-dist.mjs checks that every built file is in the service
  // worker's SHELL and that the crawl from index.html reaches only files of it)
});
