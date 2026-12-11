// Combat Calc 1.202.0 — 📜 Rules: an army's rules on one crib sheet (public/calc/cribsheet.mjs), on the real lists.
// Run: node --test server/tests/calc-cribsheet.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';

const A = await import(new URL('../public/calc/adapter.mjs', import.meta.url).href);
const C = await import(new URL('../public/calc/cribsheet.mjs', import.meta.url).href);
const list = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
const sheet = (f) => {
  const army = A.importArmy(list(f));
  const units = army.units.map(cu => { const it = A.unitIntel(cu, army); return { name: it.name, models: it.models, stats: it.stats, fnp: it.fnp, abilities: it.abilities }; });
  return C.cribSheet({ ...A.armyIntel(army), units });
};
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

test('Adeptus Custodes: the six ka’tah as cards, each with when / target / effect; Dacatarai starred with Dread Host’s extra effect', () => {
  const c = sheet('nr-custodes-1995.txt');
  const mk = c.army.find(r => /Ka.tah/.test(r.name));
  assert.deepEqual(mk.blocks.map(b => b.name), ['CONSERVAI', 'CALISTUS', 'SALVUS', 'DACATARAI', 'KAPTARIS', 'RENDAX']);
  assert.ok(mk.blocks.every(b => b.when && b.target && b.effect), 'every card has WHEN, TARGET and EFFECT');
  assert.match(mk.blocks.find(b => b.name === 'RENDAX').effect, /Lethal Hits/);
  const fav = mk.blocks.filter(b => b.favoured);
  assert.deepEqual(fav.map(b => b.name), ['DACATARAI']);
  assert.match(fav[0].extra, /pile-in\/consolidation move, -2"/);
  // the lead-in is the readied rule only (not the example, the token tip or the favoured explanation)
  assert.match(mk.intro.join(' '), /readied/);
  assert.doesNotMatch(mk.intro.join(' '), /Example:|We recommend|Favoured/);
});

test('Custodes: detachment rules, army-wide abilities, enhancements with their bearer, stratagems by phase, core apart', () => {
  const c = sheet('nr-custodes-1995.txt');
  assert.equal(c.detachment.length, 3);
  assert.ok(c.armyWide.some(w => /Aegis of the Emperor/.test(w.name) && w.units.length >= 5));
  assert.deepEqual(c.enhancements.map(e => [e.name, e.bearer]).sort(), [['Augury Uplink (one per army)', 'Telemon Heavy Dreadnought'], ['Flawless Bladework', 'Shield-Captain']]);
  const at = (n) => c.strats.find(p => p.list.some(s => s.name === n))?.phase;
  assert.equal(at('GOLDEN LIGHT OF THE MOIRAIDES'), 'movement');
  assert.equal(at('LIGHTNING WRATH'), 'fight');
  assert.equal(at('UNLEASH THE LIONS'), 'command');
  assert.equal(at('FURY OF THE EMPEROR'), 'charge');
  assert.equal(c.strats.flatMap(p => p.list).length, 9);
  assert.ok(c.core.some(s => s.name === 'COMMAND RE-ROLL' && s.phase === 'always'));
  assert.ok(c.core.some(s => s.name === 'FIRE OVERWATCH' && s.phase === 'movement' && s.who === 'opp'));
  assert.equal(c.strats.flatMap(p => p.list).find(s => s.name === 'LIGHTNING WRATH').who, 'both');
});

test('units: core abilities as tags, their own rules in full; the same datasheet twice with the same rules is one line, x2', () => {
  const c = sheet('nr-custodes-1995.txt');
  const sc = c.units.find(u => /^Shield-Captain/.test(u.name));
  assert.equal(sc.count, 2);
  assert.equal(sc.name, 'Shield-Captain');
  assert.ok(sc.core.includes('Deep Strike'));
  assert.ok(sc.abilities.some(a => a.name === 'Master of Ka\'tahs' || /Master of Ka.tahs/.test(a.name)));
  assert.ok(!sc.abilities.some(a => /Aegis/.test(a.name)), 'army-wide abilities are not repeated per unit');
  const tel = c.units.find(u => /Telemon/.test(u.name));
  assert.ok(tel.core.some(t => /Damaged 5/.test(t)) && tel.abilities.some(a => /Guardian Eternal/.test(a.name)));
});

test('HTML: the jump row, the starred card, a CP badge and whose turn on each stratagem, the core stratagems folded', () => {
  const c = sheet('nr-custodes-1995.txt');
  const h = C.cribSheetHtml(c, esc);
  assert.match(h, /id="crib-jump"/);
  assert.match(h, /data-to="crib-ph-movement"/);
  assert.match(h, /class="crib-card fav" data-crib-block="DACATARAI"/);
  assert.match(h, /<span class="crib-cp">2CP<\/span> <b>GOLDEN LIGHT OF THE MOIRAIDES<\/b> <span class="crib-who you">Your turn<\/span>/);
  assert.match(h, /<details class="crib-sec more" data-crib="core" id="crib-core">/);
  assert.match(h, /Shield-Captain ×2/);
});

test('other armies: an army rule with no choices is one card; Space Wolves and Orks build without error', () => {
  for (const f of ['gw-space-wolves-2000.txt', 'gw-orks-1000.txt', 'gw-custodes-nbhyphen.txt']) {
    const c = sheet(f);
    assert.ok(c.army.length >= 1, f);
    assert.ok(c.units.length >= 3, f);
    assert.ok(c.strats.length + c.core.length > 5, f);
    assert.ok(C.cribSheetHtml(c, esc).length > 1000, f);
  }
});

test('splitBlocks / favouredOf on plain text', () => {
  const s = C.splitBlocks('Lead line.\nALPHA\nKA\'TAH ABILITY\nWHEN: Your Command phase.\nTARGET: One unit.\nEFFECT: Line one.\n• Line two.\nBETA\nWHEN: Fight phase.\nEFFECT: Hits.');
  assert.deepEqual(s.intro, ['Lead line.']);
  assert.deepEqual(s.blocks.map(b => [b.name, b.when, b.effect]), [['ALPHA', 'Your Command phase.', 'Line one.\n• Line two.'], ['BETA', 'Fight phase.', 'Hits.']]);
  assert.deepEqual(C.favouredOf('Re-roll charges.\nFavoured ka’tah: Calistus\nAdditional Effect: +2" M.'), { name: 'Calistus', extra: '+2" M.' });
  assert.equal(C.favouredOf('No favourite here.'), null);
});
