// The scenario harness's DatasheetModal bindings (Z4, Custodes run-all sweep: custodes_lions_vs_recon stopped at Godot
// step 31, the FormationsDialog hidden so the datasheet is on top, then T39's "I" press and the modal's text mirrors).
// DatasheetModal.gd: open_for / t39_synthesize_i_press (false for an unknown unit), current_unit_id, stats_text
// (_build_stats_row) and weapons_text (_build_weapons / _weapon_line), read off the engine state as the modal does.
// The exact Godot text is the scenario's own expectation: custodes_lions_vs_recon step 35 equals
// "M 8\"  T 7  Sv 2+  W 5  Ld 5+  OC 3  INV 4+" (run-all plays it whole).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readFixtureInfo, ScenarioRun } from './support/scenarios/harness.ts';
import type { Scenario, ScenarioStep } from './support/scenarios/harness.ts';
import { classifyStep, convertScenario } from './support/scenarios/classify.ts';
import { datasheetStatsText, fmtNum } from './support/scenarios/datasheet.ts';

const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));
const scenario = (id: string): Scenario & { steps: ScenarioStep[] } => JSON.parse(readFileSync(SP + id + '.json', 'utf8'));

test('classify: the Lions scenario\'s FormationsDialog hide and DatasheetModal steps are bindings, not cuts', () => {
  const steps = scenario('custodes_lions_vs_recon').steps;
  const got = steps.slice(31, 37).map((s) => classifyStep(s));
  assert.deepEqual(got.map((c) => c.map ?? c.cls), ['formations_hide', 'datasheet', 'neutral', 'datasheet', 'datasheet', 'datasheet']);
  assert.deepEqual(got[1].args, { op: 'open', unit_id: 'U_CUSTODIAN_GUARD_A' });
  assert.deepEqual(got[3].args, { op: 'visible' });
  assert.deepEqual(got[4].args, { op: 'read', field: 'stats_text' });
  assert.deepEqual(got[5].args, { op: 'read', field: 'weapons_text', contains: 'Guardian Spear' });
  // the modal's layout (size / position / scroll) stays a UI cut
  assert.notEqual(classifyStep({ act: 'execute_script', script: 'var d=tree.root.get_node_or_null("Main/DatasheetModal")\nvar vp=d.get_viewport().get_visible_rect().size\nreturn d.size.y <= vp.y - 40.0', equals: true }).map, 'datasheet');
});

test('DatasheetModal: open_for a unit, its text mirrors; an unknown unit does not open it; closed = not visible', () => {
  const sc = scenario('blade_champion_in_zone_deploy');
  const c = convertScenario(sc, 'blade_champion_in_zone_deploy.json', readFixtureInfo(String(sc.fixture)));
  const run = new ScenarioRun({ id: c.id, ...c.options, steps: [] }, null);
  const ds = (args: { [k: string]: unknown }) => run.step({ act: 'datasheet', ...args } as ScenarioStep);
  assert.equal(ds({ op: 'visible' }).status, 'fail', 'not open before any press');
  assert.equal(ds({ op: 'open', unit_id: 'NOPE_NOT_A_UNIT', equals: false }).status, 'pass', 'open_for an unknown unit is false');
  assert.equal(ds({ op: 'visible' }).status, 'fail');
  assert.equal(ds({ op: 'open', unit_id: 'U_CUSTODIAN_GUARD_B', equals: true }).status, 'pass');
  assert.equal(ds({ op: 'visible' }).status, 'pass');
  assert.equal(ds({ op: 'read', field: 'current_unit_id', equals: 'U_CUSTODIAN_GUARD_B' }).status, 'pass');
  const u = (run.state.units as { [k: string]: { meta: { stats: { [k: string]: unknown } } } }).U_CUSTODIAN_GUARD_B;
  const st = u.meta.stats;
  const stats = `M ${fmtNum(st.move)}"  T ${fmtNum(st.toughness)}  Sv ${fmtNum(st.save)}+  W ${fmtNum(st.wounds)}  Ld ${fmtNum(st.leadership)}+  OC ${fmtNum(st.objective_control)}`;
  assert.equal(ds({ op: 'read', field: 'stats_text', equals: stats }).status, 'pass');
  // a wrong expectation fails (the read is compared, not waved through)
  assert.equal(ds({ op: 'read', field: 'stats_text', equals: stats + '  INV 9+' }).status, 'fail');
  assert.equal(ds({ op: 'read', field: 'weapons_text', contains: 'Guardian spear — Rng 24', equals: true }).status, 'pass');
  assert.equal(ds({ op: 'read', field: 'weapons_text', contains: 'Killkannon', equals: true }).status, 'fail');
});

test('stats_text: Godot\'s format (whole floats as ints, INV / FNP boxes when present, — for a missing stat)', () => {
  const unit = { meta: { stats: { move: 8.0, toughness: 7, save: 2, wounds: 5, leadership: 5, objective_control: 3, invuln: 4 } } };
  assert.equal(datasheetStatsText(unit), 'M 8"  T 7  Sv 2+  W 5  Ld 5+  OC 3  INV 4+');
  assert.equal(datasheetStatsText({ meta: { stats: { move: 5.5, toughness: 4, wounds: 1, leadership: 7, objective_control: 1, feel_no_pain: '5' } } }), 'M 5.5"  T 4  Sv —  W 1  Ld 7+  OC 1  FNP 5+');
});

test('DatasheetModal one-line reads (visible / current_unit_id / open_for / close) and Escape closing it (o1b_codex_kits)', () => {
  const cls = (script: string) => classifyStep({ act: 'execute_script', script, equals: true });
  assert.deepEqual(cls('tree.root.get_node("Main/DatasheetModal").visible').args, { op: 'read', field: 'visible' });
  assert.deepEqual(cls('tree.current_scene.get_node("DatasheetModal").current_unit_id').args, { op: 'read', field: 'current_unit_id' });
  assert.deepEqual(cls('get_node("/root/Main/DatasheetModal").open_for("U_WARBOSS_B")').args, { op: 'open', unit_id: 'U_WARBOSS_B' });
  assert.deepEqual(cls('get_node("/root/Main/DatasheetModal").close()').args, { op: 'close' });
  const sc = scenario('blade_champion_in_zone_deploy');
  const c = convertScenario(sc, 'blade_champion_in_zone_deploy.json', readFixtureInfo(String(sc.fixture)));
  const run = new ScenarioRun({ id: c.id, ...c.options, steps: [] }, null);
  const ds = (args: { [k: string]: unknown }) => run.step({ act: 'datasheet', ...args } as ScenarioStep);
  assert.equal(ds({ op: 'open', unit_id: 'U_BLADE_CHAMPION_A', equals: true }).status, 'pass');
  assert.equal(ds({ op: 'read', field: 'visible', equals: true }).status, 'pass');
  // Main._run_pause_menu_cascade: Escape closes the open datasheet
  assert.equal(run.step({ act: 'key_escape' } as ScenarioStep).status, 'pass');
  assert.equal(ds({ op: 'read', field: 'visible', equals: false }).status, 'pass');
  assert.equal(ds({ op: 'read', field: 'current_unit_id', equals: '' }).status, 'pass');
  assert.equal(ds({ op: 'open', unit_id: 'U_BLADE_CHAMPION_A', equals: true }).status, 'pass');
  assert.equal(ds({ op: 'close' }).status, 'pass');
  assert.equal(ds({ op: 'read', field: 'visible', equals: false }).status, 'pass');
});
