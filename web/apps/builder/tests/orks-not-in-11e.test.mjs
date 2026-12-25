// Razgit's Magik Map is not 11th-edition content (USER DECISION 2026-12-24, via the coordinator: C1 checked
// Wahapedia; it is a 10th-edition Freebooter Krew enhancement). The Army Builder must not offer it for an 11e
// Ork roster, and an existing roster / army file that already has it loads with a clear warning, not a crash
// (builder-core/src/not-in-11e.mjs).
//
// Run: node --test web/apps/builder/tests/orks-not-in-11e.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const S = await import('@w40k/builder-core/store');
const I = await import('@w40k/builder-core/importers');
const { applyOrksCodex, NOT_IN_11E_ENHANCEMENTS } = await import('@w40k/builder-core/data-patches');

const ARMY = fileURLToPath(new URL('../../../../40k/armies/orks.json', import.meta.url));
const fold = (s) => String(s).replace(/[‘’]/g, "'");
const isRazgit = (n) => /razgit'?s magik map/i.test(fold(n));
const WARNING = /"Razgit's Magik Map" is a 10th-edition Freebooter Krew enhancement, not in Codex: Orks \(11th edition\)/;

test('Razgit\'s Magik Map is listed as not 11e content', () => {
  assert.ok(NOT_IN_11E_ENHANCEMENTS.some(e => e.name === "Razgit's Magik Map" && e.faction_id === 'orks'));
});

test('no Ork detachment offers it (the builder\'s enhancement choices, for each 11e detachment)', () => {
  const dets = S.detachmentList('orks');
  assert.ok(dets.length >= 15, 'the 15 codex detachments');
  assert.ok(!dets.some(d => /freebooter/i.test(d.name)), 'no Freebooter Krew detachment');
  for (const d of dets) {
    S.resetRoster();
    S.setFaction('orks');
    S.setDetachment(d.id);
    const names = S.enhancementChoices().map(c => c.name);
    assert.ok(!names.some(isRazgit), `${d.name}: ${names.join(', ')}`);
  }
  assert.ok(!S.dc.RAW_DATA.enhancements.some(e => isRazgit(e.name)), 'no enhancement record in the builder\'s data');
});

test('applyOrksCodex strips a Razgit\'s Magik Map record and its detachment listing', () => {
  const raw = {
    enhancements: [{ id: 'razgits-magik-map-freebooter-krew', name: "Razgit's Magik Map", detachment_id: 'freebooter-krew', cost: 25 }],
    detachments: [{ id: 'freebooter-krew', name: 'Freebooter Krew', faction_id: 'orks', enhancement_ids: ['da-kaptin-freebooter-krew', 'razgits-magik-map-freebooter-krew'] }],
  };
  applyOrksCodex(raw);
  assert.ok(!raw.enhancements.some(e => isRazgit(e.name)));
  assert.deepEqual(raw.detachments.find(d => d.id === 'freebooter-krew').enhancement_ids, ['da-kaptin-freebooter-krew']);
  applyOrksCodex(raw); // idempotent
  assert.equal(raw.enhancements.filter(e => isRazgit(e.name)).length, 0);
});

test('an existing 11e army file with it loads with a clear warning and the unit without it (no crash)', () => {
  const army = JSON.parse(readFileSync(ARMY, 'utf8'));
  assert.equal(army.faction.edition, 11);
  army.units.U_WARBOSS_B.meta.enhancements = ["Razgit's Magik Map"];
  let out;
  assert.doesNotThrow(() => { out = I.importGameObject(army, { name: 'Old Freebooters' }); });
  const { roster, report } = out;
  const w = report.warnings.map(String).filter(x => /Razgit/.test(x));
  assert.equal(w.length, 1, report.warnings.join('\n'));
  assert.match(w[0], /^U_WARBOSS_B: /);
  assert.match(w[0], WARNING);
  assert.match(w[0], /does not offer it/);
  assert.ok(!report.warnings.some(x => /Razgit.*not found in detachment/.test(String(x))), 'not the generic "not found" warning');
  S.loadRoster(roster, { report });
  assert.ok(roster.units.every(u => !isRazgit(u.enhancement?.raw_name ?? '')), 'the unit loads without it');
  const back = S.toGameJson();
  assert.ok(!JSON.stringify(back).match(/Razgit/i), 'and the export does not carry it');
});

test('the "+N pts" / "(Upgrade)" suffixes still name it', async () => {
  const { notIn11eWarning } = await import('@w40k/builder-core/data-patches');
  assert.match(notIn11eWarning('Warboss', "Razgit's Magik Map (+25 pts)"), WARNING);
  assert.match(notIn11eWarning('', 'Razgits Magik Map'), WARNING);
  assert.equal(notIn11eWarning('Warboss', 'Follow Me Ladz'), '');
});
