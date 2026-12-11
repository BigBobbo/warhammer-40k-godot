// Standing unit notes (public/calc/unitnotes.mjs) and unit badges (adapter.mjs unitBadges), 1.204.0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';

const A = await import(new URL('../public/calc/adapter.mjs', import.meta.url).href);
const U = await import(new URL('../public/calc/unitnotes.mjs', import.meta.url).href);
const { DEFAULT_ATTACKER_LIST } = await import(new URL('../public/calc/default-list.mjs', import.meta.url).href);
const army = A.importArmy(DEFAULT_ATTACKER_LIST);
const byName = (a, n) => a.units.find(u => u.name === n);

test('unitBadges: each Telemon\'s enhancement (name without "(one per army)", with its rules) and the Warlord', () => {
  const t1 = A.unitBadges(byName(army, 'Telemon Heavy Dreadnought (1)')), t2 = A.unitBadges(byName(army, 'Telemon Heavy Dreadnought (2)'));
  assert.deepEqual([t1.enh.map(e => e.name), t2.enh.map(e => e.name)], [['Memento Moritoi'], ['Augury Uplink']]);
  assert.ok(t2.enh[0].text.length > 20, 'the enhancement\'s rules text');
  const tr = A.unitBadges(byName(army, 'Trajann Valoris + Allarus Custodians'));
  assert.deepEqual([tr.warlord, tr.enh], [['Trajann Valoris'], []]);
  assert.deepEqual(A.unitBadges(byName(army, 'Prosecutor Squad (1)')), { enh: [], warlord: [] });
  assert.equal(A.enhancementName('Augury Uplink (one per army)'), 'Augury Uplink');
});

test('unitIdents: datasheets + enhancement; units that read the same numbered in list order', () => {
  const ids = U.unitIdents(army), key = (n) => byName(army, n).key;
  assert.equal(ids.get(key('Telemon Heavy Dreadnought (2)')), 'Telemon Heavy Dreadnought [Augury Uplink]');
  assert.equal(ids.get(key('Trajann Valoris + Allarus Custodians')), 'Trajann Valoris + Allarus Custodians');
  assert.deepEqual(['(1)', '(2)', '(3)'].map(n => ids.get(key(`Prosecutor Squad ${n}`))), ['Prosecutor Squad #1', 'Prosecutor Squad #2', 'Prosecutor Squad #3']);
  assert.equal(new Set(ids.values()).size, army.units.length, 'every unit has its own id');
});

test('a standing note is kept for the list: set, read, the same unit after the list is reordered, cleared', () => {
  const store = {}, k2 = byName(army, 'Telemon Heavy Dreadnought (2)').key;
  assert.equal(U.notesScope(army), 'Adeptus Custodes|A');
  assert.equal(U.setStandingNote(store, army, k2, '  Deep strike T2;   never a screen  '), true);
  assert.equal(U.standingNote(store, army, k2), 'Deep strike T2; never a screen');
  assert.equal(U.setStandingNote(store, army, k2, 'Deep strike T2; never a screen'), false, 'no change');
  assert.equal(U.standingCount(store, army), 1);
  // the Telemons the other way round in the list: the note stays with the Augury Uplink one
  const lines = DEFAULT_ATTACKER_LIST.split('\n');
  const i = lines.findIndex(l => /^Telemon Heavy Dreadnought/.test(l));
  const blk = (s) => { let e = s + 1; while (e < lines.length && lines[e].trim()) e++; return [s, e]; };
  const [s1, e1] = blk(i), j = lines.findIndex((l, n) => n > e1 && /^Telemon Heavy Dreadnought/.test(l)), [s2, e2] = blk(j);
  const swapped = [...lines.slice(0, s1), ...lines.slice(s2, e2), ...lines.slice(e1, s2), ...lines.slice(s1, e1), ...lines.slice(e2)].join('\n');
  const b = A.importArmy(swapped), aug = b.units.find(u => A.unitBadges(u).enh[0]?.name === 'Augury Uplink');
  assert.notEqual(aug.name, 'Telemon Heavy Dreadnought (2)', 'it is the first Telemon now');
  assert.equal(U.standingNote(store, b, aug.key), 'Deep strike T2; never a screen');
  // another list name: not its notes
  assert.equal(U.standingNote(store, { ...army, name: 'B' }, k2), '');
  assert.equal(U.setStandingNote(store, army, k2, ''), true);
  assert.deepEqual(store, {}, 'an empty note is taken off');
  assert.equal(U.notesScope({ ...army, practice: true }), null, 'the practice opponent has none');
});

test('standingFromNote: a plan\'s note (tags, why, next) as one line, added after the 📌 note, not twice', () => {
  const n = { why: 'Out of sight of the Lascannons', next: 'Turn 1: onto the centre', tags: ['obj'] };
  assert.equal(U.standingFromNote(n, ['Objective']), 'Objective: Out of sight of the Lascannons → Turn 1: onto the centre');
  assert.equal(U.standingFromNote({ why: 'Deep strike T2' }), 'Deep strike T2');
  assert.equal(U.standingFromNote({ next: 'Turn 2: deep strike' }), '→ Turn 2: deep strike');
  assert.equal(U.standingFromNote({ tags: ['hide'] }, ['Hide']), 'Hide');
  assert.equal(U.standingFromNote(null), '');
  assert.equal(U.standingFromNote({ why: 'B' }, [], 'A'), 'A · B');
  assert.equal(U.standingFromNote({ why: 'B' }, [], 'A · B'), 'A · B', 'already in it');
  assert.equal(U.standingFromNote({ why: 'x'.repeat(150) }, [], 'y'.repeat(150)).length, U.UNOTE_MAX);
});

test('the Board wires it: kept in its localStorage, shown in the unit panel, the lists and the map; cached offline', () => {
  const bv = readFileSync(new URL('../public/calc/boardview.mjs', import.meta.url), 'utf8');
  assert.match(bv, /uNotes: b\.uNotes \?\? \{\}/);
  assert.match(bv, /data-input="board-unote"/);
  assert.match(bv, /function datasheetHtml\(s1\)/);
  assert.match(bv, /case 'board-unote-keep':/);
  assert.match(bv, /\$\{esc\(u\.name\)\}\$\{badgeLine\(u\)\}/);
  const sw = readFileSync(new URL('../public/calc/sw.js', import.meta.url), 'utf8');
  assert.ok(sw.includes("'./unitnotes.mjs'"));
});
