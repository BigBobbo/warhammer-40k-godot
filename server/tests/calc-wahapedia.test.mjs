// Combat Calc 1.221.0 — 📜 Rules: each unit links to its Wahapedia 11e datasheet (public/calc/wahapedia.mjs).
// Run: node --test server/tests/calc-wahapedia.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';

const W = await import(new URL('../public/calc/wahapedia.mjs', import.meta.url).href);
const A = await import(new URL('../public/calc/adapter.mjs', import.meta.url).href);
const C = await import(new URL('../public/calc/cribsheet.mjs', import.meta.url).href);
const list = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const B = 'https://wahapedia.ru/wh40k11ed/factions';

test('unit slug: runs of non-letters/digits become one dash; accents kept', () => {
  assert.equal(W.wahapediaUnitSlug('Shield-Captain in Allarus Terminator Armour'), 'Shield-Captain-in-Allarus-Terminator-Armour');
  assert.equal(W.wahapediaUnitSlug('Prince Yriel (Legendary)'), 'Prince-Yriel-Legendary-');
  assert.equal(W.wahapediaUnitSlug('Lion El’Jonson'), 'Lion-El-Jonson');
  assert.equal(W.wahapediaUnitSlug('Ûthar the Destined'), 'Ûthar-the-Destined');
});

test('faction slug: Wahapedia names; Space Marine chapters under space-marines', () => {
  assert.equal(W.wahapediaFactionSlug('orks'), 'orks');
  assert.equal(W.wahapediaFactionSlug('adeptus-astartes'), 'space-marines');
  assert.equal(W.wahapediaFactionSlug('blood-angels', 'adeptus-astartes'), 'space-marines');
  assert.equal(W.wahapediaFactionSlug('tau-empire'), 't-au-empire');
  assert.equal(W.wahapediaFactionSlug('emperors-children'), 'emperor-s-children');
  assert.equal(W.wahapediaFactionSlug('agents-of-the-imperium'), 'imperial-agents');
});

test('link: the rule, the checked re-cased slug, or the faction page when there is no 11e page', () => {
  const slugs = { 'chaos-space-marines/Abaddon-the-Despoiler': 'Abaddon-The-Despoiler', 'orks/-Ardmob-Boyz': null };
  assert.deepEqual(W.wahapediaLink('Boyz', 'orks', null, slugs), { url: `${B}/orks/Boyz`, exact: true });
  assert.deepEqual(W.wahapediaLink('Abaddon the Despoiler', 'chaos-space-marines', null, slugs), { url: `${B}/chaos-space-marines/Abaddon-The-Despoiler`, exact: true });
  assert.deepEqual(W.wahapediaLink('’Ardmob Boyz', 'orks', null, slugs), { url: `${B}/orks/`, exact: false });
  assert.equal(W.wahapediaLink('', 'orks'), null);
  assert.equal(W.wahapediaLink('Boyz', null), null);
  assert.equal(W.wahapediaLink('Ûthar the Destined', 'leagues-of-votann', null, {}).url, `${B}/leagues-of-votann/%C3%9Bthar-the-Destined`);
});

test('the generated exceptions are well formed', async () => {
  const D = await import(new URL('../public/calc/wahapedia-data.mjs', import.meta.url).href);
  assert.match(D.WAHAPEDIA_CHECKED, /^\d{4}-\d{2}-\d{2}$/);
  for (const [k, v] of Object.entries(D.WAHAPEDIA_SLUGS)) {
    assert.match(k, /^[a-z-]+\/[^/]+$/, k);
    assert.ok(v === null || (typeof v === 'string' && !v.includes('/')), `${k} -> ${v}`);
  }
});

test('Custodes list: every crib-sheet unit links to its datasheet; an attached unit links each datasheet', () => {
  const army = A.importArmy(list('nr-custodes-1995.txt'));
  const units = army.units.map(cu => { const it = A.unitIntel(cu, army); return { name: it.name, models: it.models, stats: it.stats, fnp: it.fnp, abilities: it.abilities, weapons: it.weapons, wahapedia: it.wahapedia }; });
  const c = C.cribSheet({ ...A.armyIntel(army), units });
  assert.ok(c.units.length > 3);
  for (const u of c.units) {
    assert.ok(u.wahapedia.length >= 1, `${u.name} has a link`);
    for (const l of u.wahapedia) assert.ok(l.url.startsWith(`${B}/adeptus-custodes/`), l.url);
  }
  const html = C.cribSheetHtml(c, esc);
  const n = (html.match(/data-wahapedia=/g) ?? []).length;
  assert.equal(n, c.units.reduce((s, u) => s + u.wahapedia.length, 0));
  assert.match(html, /target="_blank" rel="noopener noreferrer" data-wahapedia="[^"]+" data-exact="1"/);
  const multi = c.units.find(u => u.wahapedia.length > 1);
  if (multi) assert.ok(multi.wahapedia.every(l => html.includes(`>${esc(l.name)} ↗</a>`)), 'an attached unit names each datasheet');
});

test('only wahapedia.ru links are rendered', () => {
  const c = C.cribSheet({ faction: 'X', units: [{ name: 'U', models: 1, abilities: [], wahapedia: [{ name: 'U', url: 'javascript:alert(1)' }, { name: 'U', url: `${B}/orks/Boyz` }] }] });
  assert.deepEqual(c.units[0].wahapedia.map(l => l.url), [`${B}/orks/Boyz`]);
});
