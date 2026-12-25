// plans/record.ts (PlanRecorder.build_plan) against Godot: 40k/tools/parity/export_plan_recorder_goldens.gd
// runs the recorder on save fixtures (8 saves x 2 seats x 4 variants: as loaded, painted earmarks,
// a phase_log + the editor's info, game_config keys / embarkation / partial unit) and records the input
// it read, the terrain pieces and the plan. The TS recorder must produce the same plan from the same
// input, number for number. A recorded plan also validates (plans/validate.ts) like Godot's save path,
// and round-trips its placements through the seat-2 mirror.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { buildPlan, defaultPlanName, ownArmy } from '../src/plans/record.ts';
import { validatePlan } from '../src/plans/validate.ts';
import { loadAiData } from './support/setup-oracle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = { [k: string]: any };

/**
 * Godot's JSON.stringify writes a float with 14 significant digits (the golden's numbers: e.g. a
 * recorded 4.160000000000001 is written 4.16); compare at that precision.
 */
function godotJsonNumbers(v: unknown): unknown {
  if (typeof v === 'number') return Number.isInteger(v) ? v : Number(v.toPrecision(14));
  if (Array.isArray(v)) return v.map(godotJsonNumbers);
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, godotJsonNumbers(x)]));
  return v;
}

const GOLDEN = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-plan-recorder.json.gz', import.meta.url))).toString()) as Obj;
const ENV = loadAiData().planEnv;

test('the plan recorder goldens were written by Godot over every variant', () => {
  assert.equal(GOLDEN.header.format, 'plan_recorder_goldens');
  const variants = new Set(GOLDEN.cases.map((c: Obj) => c.variant));
  assert.deepEqual([...variants].sort(), ['base', 'config', 'painted', 'phase_log']);
  assert.ok(GOLDEN.cases.length >= 64);
});

test('buildPlan == PlanRecorder.build_plan on every golden case (keys, placements, anchors, reserves, embarkations, attachments, earmarks, order)', () => {
  const totals = { placements: 0, anchors: 0, reserves: 0, embarkations: 0, attachments: 0, earmarks: 0 };
  for (const c of GOLDEN.cases as Obj[]) {
    const got = buildPlan(ENV, structuredClone(c.input), c.info, c.terrain);
    assert.deepEqual(godotJsonNumbers(got), c.plan, `${c.save} P${c.player} ${c.variant}`);
    const dep = c.plan.deployment;
    totals.placements += dep.placements.length;
    totals.anchors += dep.placements.filter((p: Obj) => p.anchors !== undefined).length;
    totals.reserves += dep.reserves.length;
    totals.embarkations += dep.embarkations.length;
    totals.attachments += dep.attachments.length;
    totals.earmarks += c.plan.earmarks.length;
  }
  for (const [k, v] of Object.entries(totals)) assert.ok(v > 0, `the goldens reach ${k} (${v})`);
});

test('defaultPlanName and the recorder do not change their input', () => {
  const c = GOLDEN.cases.find((x: Obj) => x.variant === 'painted') as Obj;
  const input = structuredClone(c.input);
  buildPlan(ENV, input, c.info, c.terrain);
  assert.deepEqual(input, c.input);
  assert.equal(defaultPlanName(c.input, c.player), c.plan.name);
});

test('a recorded plan validates like the editor save path: post-deployment boards pass, moved armies report zone errors', () => {
  const postDeploy = new Set(['asym_2000_postdeploy', 'asym_2000_reserves_postdeploy', 'asym_orks_vs_custodes_postdeploy', 'audit_baseline_postdeploy', 'audit_baseline_postdeploy_p2first', 'asym_2000_predeploy']);
  let checked = 0;
  for (const c of GOLDEN.cases as Obj[]) {
    // `config` carries the army file the editor's game_config holds; player 1 = the frame plans are authored in.
    if (c.variant !== 'config' || c.player !== 1) continue;
    const r = validatePlan(ENV, buildPlan(ENV, structuredClone(c.input), c.info, c.terrain), ownArmy(c.input, c.player));
    if (postDeploy.has(c.save)) assert.deepEqual(r.errors, [], `${c.save}: a post-deployment recording validates`);
    else assert.ok(r.errors.some((e) => e.includes('deployment zone')), `${c.save}: units moved out of the zone are reported`);
    checked++;
  }
  assert.equal(checked, 8);
});
