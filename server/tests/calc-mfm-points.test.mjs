// The official points (Games Workshop Munitorum Field Manual, calc/mfm-points-data.mjs made by
// scripts/40kdc/gen_calc_mfm_points.mjs) on the calculator's rules data (calc/adapter.mjs applyMfmPoints).
// Run: node --test server/tests/calc-mfm-points.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';

const A = await import(new URL('../public/calc/adapter.mjs', import.meta.url).href);
const { MFM } = await import(new URL('../public/calc/mfm-points-data.mjs', import.meta.url).href);
const S = await import(new URL('../public/js/builder/store.js', import.meta.url).href);
const G = await import(new URL('../../scripts/40kdc/gen_calc_mfm_points.mjs', import.meta.url).href);
const R = S.dc.RAW_DATA;
const unit = (f, name) => R.units.find(u => u.faction_id === f && u.name === name);
const enh = (name) => R.enhancements.find(e => e.detachment_id === 'might-of-the-moritoi' && e.name.startsWith(name));
const price = (u, models, ord = 1) => S.dc.baseUnitPoints(u, models, ord);

test('the MFM data: v1.7 of 9 December 2026, every faction page, applied to the calculator', () => {
  assert.deepEqual([MFM.version, MFM.date], ['v1.7', '2026-12-09']);
  assert.equal(Object.keys(MFM.factions).length, 28);
  const r = A.MFM_RESULT;
  assert.deepEqual([r.version, r.date], ['v1.7', '2026-12-09']);
  assert.ok(r.units > 900 && r.changed > 200 && r.enhancements > 1000 && r.detachments > 300, JSON.stringify({ ...r, list: r.list.length, unmatched: r.unmatched.length, elsewhere: r.elsewhere.length }));
  // every datasheet GW prices is in the rules data (a chapter's or a god's shared datasheets are priced by their own page)
  assert.deepEqual(r.unmatched.filter(x => !x.includes(' / ')), [], 'datasheet names GW prices that the rules data lacks');
});

test('Adeptus Custodes, December changes: Telemon, Galatus, Trajann, Augury Uplink; unchanged Allarus / Prosecutors', () => {
  const tel = unit('adeptus-custodes', 'Telemon Heavy Dreadnought');
  assert.deepEqual([price(tel, 1, 1), price(tel, 1, 2), price(tel, 1, 3)], [290, 290, 320]);
  const gal = unit('adeptus-custodes', 'Contemptor-Galatus Dreadnought');
  assert.deepEqual([price(gal, 1, 1), price(gal, 1, 3)], [230, 260]);
  assert.equal(price(unit('adeptus-custodes', 'Trajann Valoris'), 1), 280);
  const all = unit('adeptus-custodes', 'Allarus Custodians');
  assert.deepEqual([price(all, 2), price(all, 3), price(all, 2, 3)], [180, 270, 210]);
  const pro = unit('adeptus-custodes', 'Prosecutor Squad');
  assert.deepEqual([4, 5, 9, 10].map(n => price(pro, n)), [45, 50, 80, 90]);
  assert.equal(enh('Augury Uplink').cost, 40);
  assert.equal(enh('Memento Moritoi').cost, 30);
  assert.ok(tel.mfm === 'v1.7@2026-12-09' && enh('Augury Uplink').mfm === 'v1.7@2026-12-09');
  // priced wargear: one entry per item at GW's price
  const sc = unit('adeptus-custodes', 'Shield-Captain');
  assert.deepEqual((sc.wargear_points ?? []).filter(w => /praesidium/i.test(w.name)).map(w => w.cost), [35]);
});

const LIST = (t) => readFileSync(new URL(`./fixtures/${t}`, import.meta.url), 'utf8');

test('a list priced before the update is flagged and re-priced; the same list at v1.7 prices checks clean', () => {
  const old = A.importArmy(LIST('custodes-double-telemon-pre-v17.txt'));
  const now = A.listPointsNow(old);
  assert.deepEqual([now.listed, now.now, now.limit, now.over, now.unknown], [2000, 2035, 2000, true, 0]);
  assert.deepEqual(now.changed.map(c => [c.name, c.list, c.now]), [
    ['Trajann Valoris', 265, 280], ['Contemptor-Galatus Dreadnought', 220, 230], ['Contemptor-Galatus Dreadnought', 220, 230],
    ['Telemon Heavy Dreadnought', 310, 320], ['Telemon Heavy Dreadnought', 340, 330]]);
  assert.equal(A.pointsCheck(old).mismatches.length, 5);
  const fixed = A.importArmy(LIST('custodes-double-telemon-v17.txt'));
  const r = A.listPointsNow(fixed);
  assert.deepEqual([r.listed, r.now, r.over, r.changed.length], [2000, 2000, false, 0]);
  assert.deepEqual(A.pointsCheck(fixed).mismatches, []);
});

test('mfmTiers: GW price steps -> points tiers; a priced range keeps its range', () => {
  assert.deepEqual(A.mfmTiers([[1, 2, [[1, 290]]], [3, null, [[1, 320]]]]), [
    { models: 1, cost: 290, unit_count_min: 1, unit_count_max: 2 }, { models: 1, cost: 320, unit_count_min: 3, unit_count_max: null }]);
  const was = [{ models: 5, cost: 70 }, { models: 6, models_max: 10, cost: 140 }];
  const now = A.mfmTiers([[1, null, [[5, 75], [10, 150]]]], was);
  assert.deepEqual(now, [{ models: 5, cost: 75, unit_count_min: 1, unit_count_max: null }, { models: 6, models_max: 10, cost: 150, unit_count_min: 1, unit_count_max: null }]);
  assert.equal(S.dc.baseUnitPoints({ points: now }, 7, 1), 150);
  assert.equal(A.mfmPriceChanged(was, now), true);
  assert.equal(A.mfmPriceChanged(now, A.mfmTiers([[1, null, [[5, 75], [10, 150]]]], now)), false);
});

test('names: GW capitals, non-breaking hyphens and "(one per army) (Upgrade)" match the rules data', () => {
  assert.equal(A.mfmKey('CALADIUS ANNIHILATOR GRAV‑TANK'), A.mfmKey('Caladius Annihilator Grav-tank'));
  assert.equal(A.mfmKey('Augury Uplink (one per army) (Upgrade)'), A.mfmKey('Augury Uplink (one per army)'));
  assert.equal(A.mfmKey('EMPEROR’S CHOSEN'), A.mfmKey("Emperor's Chosen"));
});

test('generator: copy ranges and a faction page parse as GW prints them', () => {
  assert.deepEqual(G.copiesOf('YOUR UNIT COSTS'), [1, null]);
  assert.deepEqual(G.copiesOf('YOUR 1ST UNIT COSTS'), [1, 1]);
  assert.deepEqual(G.copiesOf('YOUR 1ST TO 2ND UNITS COST'), [1, 2]);
  assert.deepEqual(G.copiesOf('YOUR 3RD + UNIT COSTS'), [3, null]);
  assert.deepEqual(G.copiesOf('YOUR 4TH + UNIT COSTS'), [4, null]);
  const html = `<h1 class="x">ADEPTUS CUSTODES</h1><h2 class="t">v1.7</h2><h3 class="h">DETACHMENTS</h3>
    <div><span class="text-xl break-all">MIGHT OF THE MORITOI</span><span class="self-end">1DP</span></div>
    <div><span>Augury Uplink (one per army) (Upgrade)</span><span class="text-red-500">▲ (+10) 40 pts</span><span>Memento Moritoi (one per army) (Upgrade)</span><span>30 pts</span></div>
    <h3 class="h">UNITS</h3>
    <div><span class="keep-all text-xl">TELEMON HEAVY DREADNOUGHT</span><span>▲</span></div>
    <div class="bg-slate-200 px-1 font-bold">YOUR 1ST TO 2ND UNITS COST</div><span>1 model</span><span class="text-red-500">▲ (+10) 290 pts</span>
    <div class="bg-slate-200 px-1 font-bold">YOUR 3RD + UNIT COSTS</div><span>1 model</span><span>320 pts</span>
    <div class="bg-slate-500 px-1 text-xl font-bold text-white">SHIELD-CAPTAIN</div>
    <div class="bg-slate-200 font-bold">YOUR UNIT COSTS</div><span>1 model</span><span>180 pts</span>
    <span>LEADER</span><span class="font-bold">CUSTODIAN WARDENS</span><span>WARGEAR OPTIONS</span><span>per Praesidium Shield</span><span>35 pts</span>`;
  const p = G.parsePage(html);
  assert.equal(p.version, 'v1.7');
  assert.deepEqual(p.detachments, [{ name: 'MIGHT OF THE MORITOI', dp: 1, enhancements: [['Augury Uplink (one per army) (Upgrade)', 40], ['Memento Moritoi (one per army) (Upgrade)', 30]] }]);
  assert.deepEqual(p.units, [
    { name: 'TELEMON HEAVY DREADNOUGHT', tiers: [[1, 2, [[1, 290]]], [3, null, [[1, 320]]]], wargear: [] },
    { name: 'SHIELD-CAPTAIN', tiers: [[1, null, [[1, 180]]]], wargear: [['Praesidium Shield', 35]] }]);
});
