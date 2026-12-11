// Saved plans library (public/calc/deploylib.mjs): save my side, find units again, turn round, drop later turns.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mirrorPos, captureEntry, entryInfo, matchUnits, entrySteps, entriesFor, putEntry, afterInfo, dropAfter, LIB_MAX, libLayouts, layoutDisps, cleanScore } from '../public/calc/deploylib.mjs';
import { plannedPrimary } from '../public/calc/forecast.mjs';
import { PRACTICE_TEXT, isPracticeText, practiceArmy } from '../public/calc/adapter.mjs';

const units = [{ key: 'u0', name: 'Shield-Captain' }, { key: 'u1', name: 'Custodian Guard (1)' }, { key: 'u2', name: 'Custodian Guard (2)' }, { key: 'u3', name: 'Land Raider' }, { key: 'u4', name: 'Allarus Custodians' }];
const steps = [
  { name: 'Deploy', tokens: { 'A:u0': { x: 10, y: 8, rot: 0 }, 'A:u1': { x: 20, y: 6, rot: 90, scout: { x: 20, y: 12 } }, 'A:u4': { x: 0, y: 0, in: 'A:u3' }, 'A:u3': { x: 30, y: 5, rot: 0, mo: { 0: [1, -2] } }, 'B:u0': { x: 22, y: 50 } } },
  { name: 'Turn 1', tokens: { 'A:u0': { x: 12, y: 18 }, 'A:u1': { x: 20, y: 20 }, 'B:u0': { x: 22, y: 40 } } },
  { name: 'Turn 2', tokens: { 'A:u0': { x: 14, y: 25 }, 'B:u0': { x: 22, y: 35 } } },
];

test('mirrorPos turns a position 180° round the table centre (44 x 60), with its models and Scout move', () => {
  const m = mirrorPos({ x: 10, y: 8, rot: 90, mo: { 0: [1, -2] }, scout: { x: 20, y: 12 }, per: 5 });
  assert.deepEqual(m, { x: 34, y: 52, rot: 270, mo: { 0: [-1, 2] }, scout: { x: 24, y: 48 }, per: 5 });
  assert.deepEqual(mirrorPos(mirrorPos({ x: 3.3, y: 7.7, rot: 0 })), { x: 3.3, y: 7.7, rot: 0 });
});

test('captureEntry keeps my side only, the Deploy step unless with turns, and the unit names', () => {
  const d = captureEntry({ name: 'A – Aggressive', layout: 'L1', faction: 'Adeptus Custodes', zone: 2, me: 'A', units, steps, saved: '2026-12-02' });
  assert.equal(d.steps.length, 1);
  assert.deepEqual(Object.keys(d.steps[0].tokens).sort(), ['u0', 'u1', 'u3', 'u4']);
  assert.equal(d.steps[0].tokens.u4.in, 'u3', 'an embarked unit keeps its transport (without the side)');
  assert.deepEqual(d.units, { u0: 'Shield-Captain', u1: 'Custodian Guard (1)', u3: 'Land Raider', u4: 'Allarus Custodians' });
  assert.deepEqual(entryInfo(d), { units: 4, turns: 0, notes: 0 });
  const g = captureEntry({ name: 'Game', layout: 'L1', me: 'A', units, steps, withTurns: true });
  assert.deepEqual(entryInfo(g), { units: 4, turns: 2, notes: 0 });
  assert.deepEqual(g.steps.map(s => s.name), ['Deploy', 'Turn 1', 'Turn 2']);
  // saved as side B: the same
  const b = captureEntry({ name: 'B', layout: 'L1', me: 'B', units: [{ key: 'u0', name: 'Boyz' }], steps });
  assert.deepEqual(Object.keys(b.steps[0].tokens), ['u0']);
});

test('matchUnits: same key and name; else by name (the list changed); else missing', () => {
  const d = captureEntry({ name: 'x', layout: 'L', me: 'A', units, steps });
  // the list now has a unit more at the front: every key moved one up
  const now = [{ key: 'u0', name: 'Blade Champion' }, ...units.map(u => ({ key: `u${Number(u.key.slice(1)) + 1}`, name: u.name }))].filter(u => u.name !== 'Allarus Custodians');
  const m = matchUnits(d, now);
  assert.deepEqual(m.map, { u0: 'u1', u1: 'u2', u3: 'u4' });
  assert.deepEqual(m.missing, ['Allarus Custodians']);
  assert.deepEqual(matchUnits(d, units).missing, []);
});

test('entrySteps puts my units back for either side, turned round from the other zone, with or without turns', () => {
  const d = captureEntry({ name: 'x', layout: 'L', me: 'A', units, steps, withTurns: true });
  const a = entrySteps(d, { me: 'A', units });
  assert.equal(a.steps.length, 1, 'the deployment only unless with turns');
  assert.equal(a.placed, 4);
  assert.deepEqual(a.steps[0].tokens['A:u0'], { x: 10, y: 8, rot: 0 });
  assert.equal(a.steps[0].tokens['A:u4'].in, 'A:u3');
  // I am B in this game and in the other zone
  const b = entrySteps(d, { me: 'B', units, mirror: true, withTurns: true });
  assert.equal(b.steps.length, 3);
  assert.deepEqual(b.steps[0].tokens['B:u0'], { x: 34, y: 52, rot: 180 });
  assert.deepEqual(b.steps[0].tokens['B:u1'].scout, { x: 24, y: 48 });
  assert.equal(b.steps[0].tokens['B:u4'].in, 'B:u3');
  assert.deepEqual(b.steps[2].tokens, { 'B:u0': { x: 30, y: 35, rot: 180 } });
  // the transport is not in the list: what was in it is left off
  const noLR = entrySteps(d, { me: 'A', units: units.filter(u => u.key !== 'u3') });
  assert.ok(!('A:u4' in noLR.steps[0].tokens) && noLR.missing.includes('Land Raider'));
});

test('entriesFor / putEntry: by layout and army, newest first, a same name replaced', () => {
  let lib = [];
  lib = putEntry(lib, { id: '1', name: 'A – Aggressive', layout: 'L', faction: 'Custodes', saved: '2026-12-01' });
  lib = putEntry(lib, { id: '2', name: 'A – Defensive', layout: 'L', faction: 'Custodes', saved: '2026-12-02' });
  lib = putEntry(lib, { id: '3', name: 'A – Aggressive', layout: 'M', faction: 'Custodes', saved: '2026-12-02' });
  lib = putEntry(lib, { id: '4', name: 'Orks', layout: 'L', faction: 'Orks', saved: '2026-12-03' });
  assert.deepEqual(entriesFor(lib, 'L', 'Custodes').map(e => e.id), ['2', '1']);
  lib = putEntry(lib, { id: '5', name: 'A – Aggressive', layout: 'L', faction: 'Custodes', saved: '2026-12-04' });
  assert.deepEqual(entriesFor(lib, 'L', 'Custodes').map(e => e.id), ['5', '2']);
  assert.equal(lib.length, 4);
  for (let i = 0; i < LIB_MAX + 5; i++) lib = putEntry(lib, { id: `n${i}`, name: `n${i}`, layout: 'L', faction: 'Custodes' });
  assert.equal(lib.length, LIB_MAX);
});

test('dropAfter: off plan on Turn 2 drops the turns after it, so the next turn starts from now', () => {
  const vs = [{ id: 'r', name: 'Main', parent: null, steps: [{ name: 'Deploy' }, { name: 'Turn 1' }, { name: 'Turn 2' }, { name: 'Turn 3' }, { name: 'Turn 4' }], cur: 2 }];
  assert.deepEqual(afterInfo(vs, 0, 2), { owner: 0, steps: 2, branches: [] });
  const r = dropAfter(vs, 0, 2);
  assert.deepEqual(r.variants[0].steps.map(s => s.name), ['Deploy', 'Turn 1', 'Turn 2']);
  assert.equal(r.steps, 2);
  assert.equal(r.v, 0);
  assert.deepEqual(afterInfo(r.variants, 0, 2), { owner: 0, steps: 0, branches: [] }, 'nothing left to drop');
});

test('dropAfter with branches: the ones split after the turn go, earlier ones stay; on a shared turn the owner is cut', () => {
  const mk = () => [
    { id: 'r', name: 'Main', parent: null, steps: [{ name: 'Deploy' }, { name: 'Turn 1' }, { name: 'Turn 2' }, { name: 'Turn 3' }], splits: { 0: { label: 'a' }, 2: { label: 'b' } } },
    { id: 'early', name: 'Early', parent: 'r', from: 0, steps: [null, { name: 'Turn 1' }, { name: 'Turn 2' }] },
    { id: 'late', name: 'Late', parent: 'r', from: 2, steps: [null, null, null, { name: 'Turn 3' }] },
    { id: 'late2', name: 'Late 2', parent: 'late', from: 3, steps: [null, null, null, null, { name: 'Turn 4' }] },
  ];
  const vs = mk();
  assert.deepEqual(afterInfo(vs, 0, 1), { owner: 0, steps: 2, branches: [2, 3] });
  const r = dropAfter(vs, 0, 1);
  assert.deepEqual(r.variants.map(v => v.id), ['r', 'early']);
  assert.deepEqual(r.variants[0].steps.map(s => s.name), ['Deploy', 'Turn 1']);
  assert.deepEqual(r.variants[0].splits, { 0: { label: 'a' } });
  // on the branch "Late" looking at Turn 2 (shared with Main): Main is cut there, "Late" and below go
  const vs2 = mk();
  const r2 = dropAfter(vs2, 2, 2);
  assert.deepEqual(r2.variants.map(v => v.id), ['r', 'early']);
  assert.equal(r2.variants[r2.v].id, 'r');
  // on the branch "Early" at its own Turn 1: only its Turn 2 goes
  const vs3 = mk();
  const r3 = dropAfter(vs3, 1, 1);
  assert.deepEqual(r3.variants.map(v => v.id), ['r', 'early', 'late', 'late2']);
  assert.equal(r3.variants[1].steps.length, 2);
  assert.equal(r3.variants[r3.v].id, 'early');
});

test('captureEntry keeps my Force Disposition when it is given (which side of the pairing I was)', () => {
  assert.equal(captureEntry({ name: 'X', layout: 'L1', disp: 'purge-the-foe', me: 'A', units, steps }).disp, 'purge-the-foe');
  assert.equal('disp' in captureEntry({ name: 'X', layout: 'L1', me: 'A', units, steps }), false);
});

test('libLayouts: every layout with entries for this army, newest layout first, each newest first', () => {
  const lib = [
    { id: '1', name: 'Old', layout: 'L1', faction: 'Orks', saved: '2026-01-01' },
    { id: '2', name: 'New', layout: 'L2', faction: 'Orks', saved: '2026-03-01' },
    { id: '3', name: 'Mid', layout: 'L1', faction: 'Orks', saved: '2026-02-01' },
    { id: '4', name: 'Other army', layout: 'L3', faction: 'Adeptus Custodes', saved: '2026-04-01' },
  ];
  const g = libLayouts(lib, 'Orks');
  assert.deepEqual(g.map(x => x.layout), ['L2', 'L1']);
  assert.deepEqual(g[1].entries.map(e => e.name), ['Mid', 'Old']);
  assert.equal(libLayouts(lib).length, 3);
  assert.deepEqual(libLayouts(null), []);
});

test('layoutDisps splits a pairing whose dispositions have hyphens', () => {
  assert.deepEqual(layoutDisps({ matchup: 'take-and-hold-vs-purge-the-foe' }), ['take-and-hold', 'purge-the-foe']);
  assert.deepEqual(layoutDisps({ matchup: 'disruption-vs-disruption' }), ['disruption', 'disruption']);
});

test('practice deployment: the stand-in opponent is an army with no units, read from its own line', () => {
  assert.ok(isPracticeText(PRACTICE_TEXT) && isPracticeText(`  ${PRACTICE_TEXT}\n`) && !isPracticeText('Orks list'));
  const a = practiceArmy();
  assert.equal(a.practice, true);
  assert.deepEqual(a.units, []);
  assert.deepEqual(a.roster.units, []);
});

test('notes: the plan\'s note and each unit\'s note are kept with an entry, and counted', () => {
  const noted = [{ name: 'Deploy', tokens: { 'A:u0': { x: 10, y: 8, note: { why: 'Out of sight', tags: ['hide'] } }, 'A:u1': { x: 20, y: 6 }, 'B:u0': { x: 22, y: 50, note: { why: 'theirs' } } } },
    { name: 'Turn 1', tokens: { 'A:u0': { x: 12, y: 18 }, 'A:u1': { x: 20, y: 20, note: { next: 'charge' } } } }];
  const e = captureEntry({ name: 'N', note: 'Castle left', layout: 'L1', me: 'A', units, steps: noted, withTurns: true });
  assert.equal(e.note, 'Castle left');
  assert.deepEqual(e.steps[0].tokens.u0.note, { why: 'Out of sight', tags: ['hide'] });
  assert.equal(entryInfo(e).notes, 2);
  assert.equal('note' in captureEntry({ name: 'N', layout: 'L1', me: 'A', units, steps: noted }), false);
  const back = entrySteps(e, { me: 'A', units, mirror: true, withTurns: true });
  assert.deepEqual(back.steps[0].tokens['A:u0'].note, { why: 'Out of sight', tags: ['hide'] });   // turned round, the note stays
});

// ---- practice: the game plan's score sheet
test('cleanScore: a box per scoring moment (secondary 0..15, primary -15..15), end of the battle (45), Battle Ready; nothing in it -> null', () => {
  assert.equal(cleanScore(null), null);
  assert.equal(cleanScore({ c: [], e: [], s: [], o: [] }), null);
  const c = cleanScore({ c: [0, 0, 2], e: [0, 3, '4', -2, 99], s: [9, 5], o: [0, 0, 0, 3], endP: 50, endS: 4, ready: true });
  assert.deepEqual(c.c, [0, 0, 2, 0, 0, 0]);
  assert.deepEqual(c.e, [0, 3, 4, -2, 15, 0]);
  assert.deepEqual(c.s, [0, 5, 0, 0, 0, 0]);
  assert.deepEqual(c.o, [0, 0, 0, 3, 0, 0]);
  assert.equal(c.endP, 45);
  assert.equal(c.endS, 4);
  assert.equal(c.ready, true);
  // an older sheet: one primary box a round (p) is read as the end of the turn
  assert.deepEqual(cleanScore({ p: [0, 2] }).e, [0, 2, 0, 0, 0, 0]);
  assert.equal(cleanScore({ ready: false }).ready, false);
  // primary boxes keep what I change the worked-out VP by: they can take some off
  const neg = cleanScore({ c: [0, -3, -20], e: [0, -1], endP: -50, s: [0, -2] });
  assert.deepEqual(neg.c.slice(0, 3), [0, -3, -15]);
  assert.equal(neg.e[1], -1);
  assert.equal(neg.endP, -45);
  assert.equal(neg.s[1], 0);
});

test('captureEntry keeps the score sheet with the planned turns only', () => {
  const sc = { e: [0, 2], s: [0, 0, 5], o: [0, 1], ready: true };
  const withT = captureEntry({ name: 'G', score: sc, layout: 'L', units, steps, withTurns: true, saved: 'x' });
  assert.deepEqual(withT.score.s.slice(0, 3), [0, 0, 5]);
  assert.equal(withT.score.o[1], 1);
  const dep = captureEntry({ name: 'D', score: sc, layout: 'L', units, steps, withTurns: false, saved: 'x' });
  assert.equal(dep.score, undefined);
});

test('plannedPrimary: Battlefield Dominance from the objectives held each round (no opponent)', () => {
  const objs = [{ id: 'hA', cls: 'home', side: 'A' }, { id: 'eA', cls: 'exp', side: 'A' }, { id: 'c', cls: 'central', side: null }, { id: 'eB', cls: 'exp', side: 'B' }, { id: 'hB', cls: 'home', side: 'B' }];
  const hold = { hA: 'A', eA: 'A' };
  const owner = [hold, hold, hold, hold, hold, hold];
  const g = plannedPrimary('Battlefield Dominance', objs, owner, 'A');
  // R1: nothing (2 VP for holding MORE than the opponent: not planned); R2-5: 3 x 2 + 2 x 1 (home held: +2 per non-home) = 8
  assert.deepEqual(g.rounds.map(r => r.vp), [0, 8, 8, 8, 8]);
  assert.equal(g.total, 32);
  assert.equal(g.rounds[0].h.total, 2);
  // the Command-phase part uses what the round before left: taking the centre in R2 pays from R3
  const more = { hA: 'A', eA: 'A', c: 'A' };
  const g2 = plannedPrimary('Battlefield Dominance', objs, [hold, hold, more, more, more, more], 'A');
  assert.deepEqual(g2.rounds.map(r => r.vp), [0, 8, 13, 13, 11]);
  assert.equal(g2.total, 45, 'the primary stops at 45: 8 + 13 + 13 leaves 11 for R5');
  // capped at 15 a battle round: everything held
  const all = { hA: 'A', eA: 'A', c: 'A', eB: 'A', hB: 'A' };
  const g3 = plannedPrimary('Battlefield Dominance', objs, [all, all, all, all, all, all], 'A');
  assert.ok(g3.rounds.every(r => r.vp <= 15));
  assert.ok(g3.total <= 45);
  // kills, actions and "more than the opponent" never happen here: 4 VP a round for a non-home objective
  const g4 = plannedPrimary("Destroyer's Wrath", objs, owner, 'A');
  assert.deepEqual(g4.rounds.map(r => r.vp), [0, 4, 4, 4, 4]);
});

// ---- plan sets (1.207.0)
import { DEFAULT_SET, setOf, setsFor, newSet, renameSet, copySet, deleteSet, exportSet, importSet, uniqueSetName, SET_FORMAT } from '../public/calc/deploylib.mjs';

test('plan sets: plans before sets are in "My plans"; a new set is per army; filters by set on every layout', () => {
  const old = putEntry([], captureEntry({ name: 'Old', layout: 'L1', faction: 'Custodes', units, steps }));
  assert.equal(setOf(old[0]), DEFAULT_SET);
  let { sets, set } = newSet([], { name: 'Spears GT', faction: 'Custodes' });
  let lib = old;
  for (const lay of ['L1', 'L2', 'L3']) lib = putEntry(lib, { ...captureEntry({ name: 'Aggressive', layout: lay, faction: 'Custodes', units, steps }), set: set.id });
  // the same name on the same layout in another set does not replace it
  assert.equal(lib.length, 4);
  assert.deepEqual(entriesFor(lib, 'L1', 'Custodes', set.id).map(e => e.name), ['Aggressive']);
  assert.deepEqual(entriesFor(lib, 'L1', 'Custodes', DEFAULT_SET).map(e => e.name), ['Old']);
  assert.equal(entriesFor(lib, 'L1', 'Custodes').length, 2, 'no set given: every set (as before)');
  assert.deepEqual(libLayouts(lib, 'Custodes', set.id).map(g => g.layout).sort(), ['L1', 'L2', 'L3']);
  const list = setsFor(sets, lib, 'Custodes');
  assert.deepEqual(list.map(x => [x.name, x.n, x.layouts]), [['My plans', 1, 1], ['Spears GT', 3, 3]]);
  assert.deepEqual(setsFor(sets, lib, 'Orks').map(x => x.name), ['My plans'], 'another army does not see the set');
  assert.equal(uniqueSetName(sets, 'spears gt', 'Custodes'), 'spears gt (2)');
  sets = renameSet(sets, set.id, 'Spears – UKTC', 'Custodes');
  assert.equal(setsFor(sets, lib, 'Custodes')[1].name, 'Spears – UKTC');
  assert.equal(renameSet(sets, DEFAULT_SET, 'x'), sets, '"My plans" keeps its name');
});

test('plan sets: copy (new ids, same plans), delete (its plans go, the others stay), export -> import round trip', () => {
  let { sets, set } = newSet([], { name: 'Spears', faction: 'Custodes' });
  let lib = [];
  for (const lay of ['L1', 'L2']) lib = putEntry(lib, { ...captureEntry({ name: 'Castle', note: 'hold home', layout: lay, faction: 'Custodes', units, steps, withTurns: true }), set: set.id });
  lib = putEntry(lib, captureEntry({ name: 'Other', layout: 'L1', faction: 'Custodes', units, steps }));
  const cp = copySet(lib, sets, set.id, { name: 'Spears v2', faction: 'Custodes' });
  assert.equal(cp.n, 2);
  assert.equal(cp.lib.length, 5);
  const copies = cp.lib.filter(e => e.set === cp.set.id);
  assert.ok(copies.every(e => !lib.some(o => o.id === e.id)), 'copies get their own ids');
  assert.deepEqual(copies.map(e => e.steps.length), [3, 3], 'turns are copied too');
  // export: name, army and plans, no device ids
  const file = JSON.parse(JSON.stringify(exportSet(cp.lib, cp.sets, set.id, 'Custodes')));
  assert.equal(file.format, SET_FORMAT);
  assert.equal(file.name, 'Spears');
  assert.equal(file.entries.length, 2);
  assert.ok(file.entries.every(e => !('id' in e) && !('set' in e) && e.note === 'hold home'));
  // delete the original: its plans go, the copy and My plans stay
  const del = deleteSet(cp.lib, cp.sets, set.id, 'Custodes');
  assert.equal(del.removed, 2);
  assert.equal(del.lib.length, 3);
  assert.ok(!del.sets.some(x => x.id === set.id));
  // import it back (on "another device"): a new set of that name with both layouts
  const im = importSet(del.lib, del.sets, file);
  assert.equal(im.set.name, 'Spears');
  assert.equal(im.n, 2);
  assert.deepEqual(libLayouts(im.lib, 'Custodes', im.set.id).map(g => g.layout).sort(), ['L1', 'L2']);
  // importing it again: "(2)", nothing replaced
  const im2 = importSet(im.lib, im.sets, file);
  assert.equal(im2.set.name, 'Spears (2)');
  assert.equal(im2.lib.length, im.lib.length + 2);
  // "My plans" cannot be deleted, only emptied
  const emp = deleteSet(im2.lib, im2.sets, DEFAULT_SET, 'Custodes');
  assert.equal(emp.removed, 1);
  assert.equal(emp.sets, im2.sets);
});

test('plan sets: a file that is not a plan set, or has no usable plans, is refused; the library limit holds', () => {
  assert.match(importSet([], [], { format: 'combat-calc-gamelog-file' }).error, /not a plan set/);
  assert.match(importSet([], [], null).error, /not a plan set/);
  assert.match(importSet([], [], { format: SET_FORMAT, name: 'x', entries: [{ layout: 'L1', steps: [{ tokens: {} }] }] }).error, /no plans/);
  const ok = importSet([], [], { format: SET_FORMAT, name: 'x', faction: 'Orks', entries: [{ name: 'A', layout: 'L1', steps: [{ name: 'Deploy', tokens: { u0: { x: 1, y: 2 } } }] }, { junk: 1 }] });
  assert.equal(ok.n, 1);
  assert.equal(ok.skipped, 1);
  assert.equal(ok.lib[0].faction, 'Orks');
  const full = Array.from({ length: LIB_MAX - 1 }, (_, i) => ({ id: `f${i}`, name: `f${i}`, layout: 'L', faction: 'Custodes', steps: [] }));
  const big = { format: SET_FORMAT, name: 'big', entries: [1, 2].map(i => ({ name: `b${i}`, layout: 'L1', steps: [{ tokens: { u0: { x: 1, y: 1 } } }] })) };
  assert.match(importSet(full, [], big).error, /the most is/);
});

// ---- coverage (1.211.0)
import { setCoverage } from '../public/calc/deploylib.mjs';
import { LAYOUTS, DISPOSITIONS } from '../public/calc/terrain-11e.mjs';

test('coverage: every layout of my disposition, by opponent, the set\'s plans on each; other dispositions apart', () => {
  const opps = DISPOSITIONS.map(d => d.id);
  const mine = 'take-and-hold';
  const pair = (opp, v) => LAYOUTS.find(l => { const [a, b] = layoutDisps(l); return ((a === mine && b === opp) || (a === opp && b === mine)) && Number(l.variant) === v; });
  const L1 = pair('take-and-hold', 1), L2 = pair('disruption', 3), Lx = LAYOUTS.find(l => !layoutDisps(l).includes(mine));
  const { sets, set } = newSet([], { name: 'GT', faction: 'Custodes' });
  let lib = [];
  for (const [l, n] of [[L1, 'Castle'], [L1, 'Rush'], [L2, 'Spread'], [Lx, 'Elsewhere']]) lib = putEntry(lib, { ...captureEntry({ name: n, layout: l.id, faction: 'Custodes', units, steps }), set: set.id });
  lib = putEntry(lib, captureEntry({ name: 'Not in set', layout: pair('reconnaissance', 2).id, faction: 'Custodes', units, steps }));
  const cov = setCoverage(lib, LAYOUTS, { faction: 'Custodes', set: set.id, disp: mine, opps });
  assert.equal(cov.groups.length, 5, 'one group per opponent disposition');
  assert.equal(cov.total, 15, '5 pairings x layouts A, B, C');
  assert.equal(cov.planned, 2);
  assert.ok(cov.groups.every(g => g.layouts.map(x => x.variant).join() === '1,2,3'), 'layouts A, B, C in order');
  assert.deepEqual(cov.groups.find(g => g.opp === 'take-and-hold').layouts.find(x => x.id === L1.id).plans.sort(), ['Castle', 'Rush']);
  assert.deepEqual(cov.groups.find(g => g.opp === 'disruption').layouts.find(x => x.id === L2.id).plans, ['Spread']);
  assert.ok(cov.groups.find(g => g.opp === 'reconnaissance').layouts.every(x => !x.plans.length), 'a plan in another set does not count');
  assert.deepEqual(cov.other.map(o => [o.layout, o.plans]), [[Lx.id, ['Elsewhere']]]);
  assert.equal(setsFor(sets, lib, 'Custodes')[1].n, 4);
});
