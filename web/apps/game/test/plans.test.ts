// plans/model.ts: the AI Plans browser (PlanBrowserDialog.gd) and the per-AI-seat picker
// (MainMenu._refresh_plan_dropdowns) over the shipped plans + an in-memory user-plans store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { aiDataFrom } from '@w40k/ai/data';
import { SHIPPED_PLANS_DIR, USER_PLANS_DIR } from '@w40k/ai/plans/match';
import { listPlanEntries, memoryPlanFiles, planFileText } from '@w40k/ai/plans/store';
import { PlanBrowserModel, keepSelection, planOptions } from '../src/plans/model.ts';

const DATA = aiDataFrom(JSON.parse(readFileSync(new URL('../../../packages/ai/src/data/generated/ai-data.json', import.meta.url), 'utf8')));
const GRIP = `${SHIPPED_PLANS_DIR}orks_free_grab_grip_hammer_anvil.json`;
const GRIP_TEXT = readFileSync(new URL('../../../../40k/data/ai_plans/orks_free_grab_grip_hammer_anvil.json', import.meta.url), 'utf8');
const mine = (name: string): string => JSON.stringify({ ...JSON.parse(GRIP_TEXT), name });

test('picker: Auto, None, then the seat army\'s plans; another zone flagged [zone], an invalid one (invalid)', () => {
  const files = memoryPlanFiles({ 'broken.json': JSON.stringify({ ...JSON.parse(GRIP_TEXT), name: 'Broken', version: 99 }) });
  const opts = planOptions(listPlanEntries(DATA, files), 'recon_stomps', 'hammer_anvil');
  assert.deepEqual(opts.map((o) => o.label), [
    'Auto (best match)',
    'None (no plan)',
    'Broken  (invalid)',
    'Orks — Da Free-Grab Grip',
    'Orks — Recon Stomps on Crucible  [crucible_of_battle]',
    'Orks — Recon Stomps on Hammer and Anvil',
  ]);
  assert.deepEqual(opts.slice(0, 2).map((o) => o.value), ['', 'none']);
  assert.equal(opts[3].value, GRIP);
  assert.equal(opts[2].value, `${USER_PLANS_DIR}broken.json`);
  assert.deepEqual(planOptions(listPlanEntries(DATA, files), 'adeptus_custodes', 'hammer_anvil').map((o) => o.value), ['', 'none'], 'no plan for another army');
  assert.equal(keepSelection(opts, GRIP), GRIP);
  assert.equal(keepSelection(planOptions([], 'recon_stomps', 'hammer_anvil'), GRIP), '', 'a selection no longer offered falls back to Auto');
});

test('browser: rows and status line; a shipped plan can be used but not renamed or deleted', () => {
  const m = new PlanBrowserModel(DATA, memoryPlanFiles());
  assert.equal(m.status, '3 plan(s) — 0 of your own.');
  const rows = m.rows();
  assert.deepEqual(rows.map((r) => [r.name, r.army, r.zone, r.layout, r.source]), [
    ['Orks — Da Free-Grab Grip', 'recon_stomps', 'hammer_anvil', 'take_and_hold_mirror_1', 'shipped'],
    ['Orks — Recon Stomps on Crucible', 'recon_stomps', 'crucible_of_battle', 'take_and_hold_mirror_1', 'shipped'],
    ['Orks — Recon Stomps on Hammer and Anvil', 'recon_stomps', 'hammer_anvil', 'any', 'shipped'],
  ]);
  for (const r of rows) assert.match(r.status, /^OK/);
  assert.equal(m.detail(), null);
  m.select(GRIP);
  assert.equal(m.canEdit(), false);
  assert.equal(m.renameText, '');
  assert.equal(m.status, "'Orks — Da Free-Grab Grip' ships with the game — it can be used but not renamed or deleted.");
  assert.match(m.detail()!.byline, /res:\/\/data\/ai_plans\/orks_free_grab_grip_hammer_anvil\.json$/);
  assert.equal(m.rename('X'), false);
  assert.equal(m.status, 'Shipped plans cannot be renamed — save a copy of your own instead.');
  const ex = m.exportSelected()!;
  assert.equal(ex.file, 'orks_free_grab_grip_hammer_anvil.json');
  assert.equal(ex.text, planFileText(JSON.parse(GRIP_TEXT)));
});

test('browser: import -> a plan of your own (listed first); rename; delete behind the confirm; export of the stored bytes', () => {
  const files = memoryPlanFiles();
  const m = new PlanBrowserModel(DATA, files);
  assert.equal(m.importText(mine('My Grip'), 'grip.json'), true);
  assert.equal(m.status, "Imported 'My Grip'.");
  assert.equal(m.selectedPath, `${USER_PLANS_DIR}my_grip.json`);
  assert.equal(m.rows()[0].source, 'yours');
  assert.equal(m.canEdit(), true);
  assert.equal(m.renameText, 'My Grip');
  assert.equal(m.exportSelected()!.text, files.read('my_grip.json'));
  assert.equal(m.rename('  Grip Two '), true);
  assert.equal(m.status, "Renamed to 'Grip Two'.");
  assert.deepEqual(files.list(), ['grip_two.json']);
  assert.equal(m.selected?.name, 'Grip Two');
  assert.equal(m.askDelete(), true);
  assert.equal(m.pendingDelete?.text, "Delete 'Grip Two'? This cannot be undone.");
  m.cancelDelete();
  assert.deepEqual(files.list(), ['grip_two.json'], 'cancel keeps the plan');
  m.askDelete();
  assert.equal(m.confirmDelete(), true);
  assert.equal(m.status, "Deleted 'Grip Two'.");
  assert.deepEqual(files.list(), []);
  assert.equal(m.selected, null);
});

test('browser: an invalid or unreadable file is refused with its problems; nothing selected -> "Pick a plan first."', () => {
  const files = memoryPlanFiles();
  const m = new PlanBrowserModel(DATA, files);
  assert.equal(m.importText('not json', 'x.json'), false);
  assert.match(m.status, /^Could not import 'x\.json': Not a plan file/);
  assert.equal(m.importText(JSON.stringify({ name: 'Empty' }), 'e.json'), false);
  assert.match(m.status, /^Could not import 'e\.json': /);
  assert.deepEqual(files.list(), []);
  assert.equal(m.askDelete(), false);
  assert.equal(m.status, 'Pick a plan first.');
  assert.equal(m.exportSelected(), null);
});
