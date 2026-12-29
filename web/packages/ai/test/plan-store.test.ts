// plans/store.ts: PlanManager.gd's plan files (list_plans, save_plan, rename_plan, delete_plan,
// slugify) over an injected user-plans store, and the plan file text (JSON.stringify(plan, "\t")).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { buildPlan, ownArmy } from '../src/plans/record.ts';
import { SHIPPED_PLANS_DIR, USER_PLANS_DIR } from '../src/plans/match.ts';
import { deletePlan, importPlanText, kvPlanFiles, listPlanEntries, memoryPlanFiles, parsePlanText, planFileText, renamePlan, savePlan, slugify, userPlansOf } from '../src/plans/store.ts';
import { validatePlan } from '../src/plans/validate.ts';
import { loadAiData } from './support/setup-oracle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = { [k: string]: any };

const DATA = loadAiData();
const SHIPPED_DIR = new URL('../../../../40k/data/ai_plans/', import.meta.url);
const SHIPPED_PATH = fileURLToPath(SHIPPED_DIR);
const GOLDEN = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-plan-recorder.json.gz', import.meta.url))).toString()) as Obj;

/** A recorded, valid plan (a post-deployment board, player 1, with the editor's game_config). */
function recordedPlan(name: string): { plan: Obj; army: Obj } {
  const c = GOLDEN.cases.find((x: Obj) => x.save === 'asym_2000_postdeploy' && x.variant === 'config' && x.player === 1) as Obj;
  return { plan: buildPlan(DATA.planEnv, structuredClone(c.input), { ...c.info, name }, c.terrain), army: ownArmy(c.input, 1) };
}

test('a plan made on one of the official boards is valid; an unknown layout still is not', () => {
  const { plan, army } = recordedPlan('Official');
  const errors = (layout: string): string[] => validatePlan(DATA.planEnv, { ...plan, keys: { ...plan.keys, terrain_layout_id: layout } }, army as never, false).errors.filter((e) => /terrain_layout_id/.test(e));
  assert.deepEqual([errors('ec14_disruption_vs_reconnaissance_a'), errors('take_and_hold_mirror_1')], [[], []]);
  assert.equal(errors('ec14_disruption_vs_reconnaissance_d').length, 1);
});

test('slugify = PlanManager.slugify', () => {
  assert.equal(slugify('Orks — Free-Grab Grip!'), 'orks_free_grab_grip');
  assert.equal(slugify('  Hammer & Anvil 2  '), 'hammer_anvil_2');
  assert.equal(slugify('___'), 'plan');
  assert.equal(slugify(''), 'plan');
  assert.equal(slugify('ÄÖÜ abc'), 'abc');
});

test('plan file text: Godot JSON.stringify(plan, "\\t"); the shipped plan in recorder form byte for byte, every shipped plan content for content', () => {
  let identical = 0;
  for (const f of readdirSync(SHIPPED_PATH).filter((x) => x.endsWith('.json'))) {
    const text = readFileSync(new URL(f, SHIPPED_DIR), 'utf8');
    const ours = planFileText(JSON.parse(text));
    assert.deepEqual(JSON.parse(ours), JSON.parse(text), `${f}: same content`);
    if (ours === text) identical++;
  }
  // orks_recon_stomps_hammer_anvil.json is the editor's output as written; the other two carry
  // hand-edited integer literals inside models_inches ([11, 7.0]) that no writer reproduces from values.
  assert.ok(identical >= 1, `${identical} shipped plan(s) byte-identical`);
  assert.match(planFileText({ deployment: { placements: [{ models_inches: [[11, 7], [0.5, 3]], anchors: { depth_from_zone_edge_in: 2 } }] }, version: 1 }), /\[\n\t+11\.0,\n\t+7\.0\n/);
});

test('list_plans: user plans first, then the shipped ones, each with its browser row and validator badge', () => {
  const files = memoryPlanFiles();
  const { plan, army } = recordedPlan('My Grip');
  assert.equal(savePlan(DATA, files, plan, army).success, true);
  const entries = listPlanEntries(DATA, files);
  assert.equal(entries[0].source, 'user');
  assert.equal(entries[0].path, `${USER_PLANS_DIR}my_grip.json`);
  assert.equal(entries[0].name, 'My Grip');
  const shipped = entries.filter((e) => e.source === 'shipped');
  assert.deepEqual(shipped.map((e) => e.path), Object.keys(DATA.plans).sort().map((f) => SHIPPED_PLANS_DIR + f));
  const grip = shipped.find((e) => e.path.endsWith('orks_free_grab_grip_hammer_anvil.json'))!;
  assert.equal(grip.metadata.deployment_zone_id, 'hammer_anvil');
  assert.equal(typeof grip.metadata.valid, 'boolean');
  assert.ok(Array.isArray(grip.metadata.warnings));
  // An unreadable user file is skipped, as Godot's listing skips it.
  files.write('broken.json', '{ not json');
  assert.equal(listPlanEntries(DATA, files).filter((e) => e.source === 'user').length, 1);
  assert.deepEqual(Object.keys(userPlansOf(files)), ['my_grip.json']);
});

test('save_plan refuses an invalid plan (nothing written) and writes a valid one as Godot text under its slug', () => {
  const files = memoryPlanFiles();
  const bad = savePlan(DATA, files, { format: 'wh40k_ai_plan', version: 1, name: 'Broken' }, {});
  assert.equal(bad.success, false);
  assert.ok(bad.errors.length > 0);
  assert.deepEqual(files.list(), []);
  const { plan, army } = recordedPlan('Grip Copy 2');
  const ok = savePlan(DATA, files, plan, army);
  assert.deepEqual(ok, { success: true, path: `${USER_PLANS_DIR}grip_copy_2.json`, errors: [], warnings: ok.warnings });
  assert.equal(files.read('grip_copy_2.json'), planFileText(plan));
  assert.deepEqual(parsePlanText(files.read('grip_copy_2.json')), JSON.parse(planFileText(plan)));
});

test('rename_plan moves a user plan to its new slug; refuses shipped plans, empty names and clashes', () => {
  const files = memoryPlanFiles();
  const a = recordedPlan('First');
  const b = recordedPlan('Second');
  savePlan(DATA, files, a.plan, a.army);
  savePlan(DATA, files, b.plan, b.army);
  assert.equal(renamePlan(files, `${SHIPPED_PLANS_DIR}orks_free_grab_grip_hammer_anvil.json`, 'Mine').success, false);
  assert.equal(renamePlan(files, `${USER_PLANS_DIR}first.json`, '   ').error, 'A plan needs a name.');
  assert.equal(renamePlan(files, `${USER_PLANS_DIR}first.json`, 'second').error, "A plan called 'second' already exists.");
  const r = renamePlan(files, `${USER_PLANS_DIR}first.json`, '  Renamed Plan ');
  assert.deepEqual(r, { success: true, path: `${USER_PLANS_DIR}renamed_plan.json`, error: '' });
  assert.equal(files.read('first.json'), null);
  assert.equal(parsePlanText(files.read('renamed_plan.json')).name, 'Renamed Plan');
  // Renaming to the same slug rewrites the name in place.
  assert.equal(renamePlan(files, `${USER_PLANS_DIR}renamed_plan.json`, 'renamed plan').path, `${USER_PLANS_DIR}renamed_plan.json`);
  assert.equal(parsePlanText(files.read('renamed_plan.json')).name, 'renamed plan');
});

test('delete_plan: user plans only', () => {
  const files = memoryPlanFiles();
  const a = recordedPlan('Gone Soon');
  savePlan(DATA, files, a.plan, a.army);
  assert.equal(deletePlan(files, `${SHIPPED_PLANS_DIR}orks_free_grab_grip_hammer_anvil.json`), false);
  assert.equal(deletePlan(files, `${USER_PLANS_DIR}nope.json`), false);
  assert.equal(deletePlan(files, `${USER_PLANS_DIR}gone_soon.json`), true);
  assert.deepEqual(files.list(), []);
});

test('import: a plan file from either app (a shipped Godot file) saves under its own name; junk is refused', () => {
  const files = memoryPlanFiles();
  const text = readFileSync(new URL('orks_recon_stomps_hammer_anvil.json', SHIPPED_DIR), 'utf8');
  const r = importPlanText(DATA, files, text);
  assert.equal(r.success, true, r.errors.join('; '));
  assert.equal(files.read(r.path.slice(USER_PLANS_DIR.length)), text, 'the imported file is stored byte-identical');
  assert.equal(importPlanText(DATA, files, '[1, 2]').success, false);
  assert.equal(importPlanText(DATA, files, 'nope').success, false);
});

test('kvPlanFiles: one key per file under a prefix (localStorage), other keys untouched', () => {
  const m = new Map<string, string>([['other', 'x']]);
  const kv = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
  };
  const files = kvPlanFiles(kv);
  files.write('a.json', '{}');
  assert.deepEqual(files.list(), ['a.json']);
  assert.equal(files.read('a.json'), '{}');
  assert.equal(files.remove('a.json'), true);
  assert.equal(files.remove('a.json'), false);
  assert.equal(m.get('other'), 'x');
});
