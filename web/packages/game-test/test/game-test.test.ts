// window.__game and the Playwright driver without a browser: the API over the
// engine host on a real fixture, the driver over an in-process page (its
// page.evaluate callbacks read globalThis.__game, as in a browser), every
// ported scenario played through the same runner the e2e uses, and the pure
// step checks against ScenarioRunner.gd's comparison rules.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSave, sanitizeForJson } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { installGameTestApi, readPath } from '../src/api.ts';
import type { Dict, GameHost, GameTestApi } from '../src/api.ts';
import { compareValue, checkCp, offerMatches, same, PORTABLE_ACTS } from '../src/scenario.ts';
import type { Scenario } from '../src/scenario.ts';
import { diffStates, GameDriver } from '../src/playwright.ts';
import { engineData } from './support/node-data.ts';
import { fakeWindow, inProcessGame, inProcessPage } from '../src/inprocess.ts';

const REPO = fileURLToPath(new URL('../../../../', import.meta.url));
const SCENARIOS = fileURLToPath(new URL('../scenarios/', import.meta.url));

function fixture(name: string): Dict {
  for (const d of ['40k/tests/saves', '40k/saves']) {
    try {
      const r = loadSave(readFileSync(join(REPO, d, `${name}.w40ksave`)), { codec: nodeGzipCodec });
      if (r.ok) return r.state as Dict;
    } catch {
      // next directory
    }
  }
  throw new Error(`fixture ${name}`);
}

/** The scenario's game in Node with window.__game on globalThis (what the test host does). */
function game(sc: Scenario): { api: GameTestApi; win: Dict } {
  return inProcessGame(fixture(String(sc.fixture)) as never, sc, engineData());
}

const fakePage = inProcessPage;

const scenarios: Scenario[] = readdirSync(SCENARIOS).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(join(SCENARIOS, f), 'utf8')) as Scenario);

test('the ported scenarios: 5 phases covered, portable steps only, from real Godot scenarios', () => {
  assert.deepEqual(scenarios.map((s) => s.id), ['charge_declare_roll', 'deployment_no_offboard', 'fight_select_fighter', 'movement_lock_mode', 'shooting_with_saves']);
  for (const s of scenarios) {
    assert.match(String(s.ported_from), /^40k\/tests\/scenarios\/sp\/.+\.json$/, s.id);
    const godot = JSON.parse(readFileSync(join(REPO, String(s.ported_from)), 'utf8')) as Scenario;
    assert.deepEqual(s.steps.slice(0, godot.steps.length), godot.steps, `${s.id}: the Godot steps come first, verbatim`);
    for (const k of ['fixture', 'rng_seed', 'transition_to_phase', 'disable_ai']) assert.deepEqual(s[k], godot[k], `${s.id}.${k}`);
    for (const st of s.steps) assert.ok(PORTABLE_ACTS.has(st.act), `${s.id}: ${st.act}`);
  }
});

for (const sc of scenarios) {
  test(`scenario ${sc.id} passes through the driver (in-process page, real engine)`, async () => {
    const { api } = game(sc);
    const page = fakePage();
    const d = new GameDriver(page);
    const rep = await d.runScenario(sc, { shotDir: '/shots', viewport: 'node' });
    const bad = rep.steps.find((s) => s.status !== 'pass');
    assert.equal(rep.status, 'pass', bad ? `step ${bad.index} ${bad.act}: ${bad.detail}` : JSON.stringify(rep.verify));
    assert.equal(rep.verify?.verdict, 'PASS');
    assert.equal(page.shots.length, sc.steps.filter((s) => s.act === 'screenshot').length);
    assert.deepEqual(api.errors(), []);
  });
}

test('the driver fails a scenario on a wrong expectation and on an engine error line (not a silent pass)', async () => {
  const sc = scenarios.find((s) => s.id === 'movement_lock_mode')!;
  game(sc);
  const d = new GameDriver(fakePage());
  const wrong: Scenario = { ...sc, steps: [{ act: 'expect_state', path: 'meta.phase', equals: 8 }] };
  const r1 = await d.runScenario(wrong, { shotDir: '/x' });
  assert.equal(r1.status, 'fail');
  assert.match(r1.steps[0].detail, /meta\.phase: 7 == 8/);
  const { api } = game(sc);
  api.log('error', 'boom', 'engine');
  const v = await d.verify({ expectedPhase: 7 });
  assert.equal(v.verdict, 'FAIL');
  assert.ok(v.checks.some((c) => c.name === 'log.no_errors' && !c.ok && /boom/.test(c.detail)));
  const unsupported = await d.runScenario({ ...sc, steps: [{ act: 'click_node', node: '/root/Main/Button' }] }, { shotDir: '/x' });
  assert.equal(unsupported.status, 'unsupported');
});

test('window.__game over the engine host: state copies, phase, offers, dispatch summaries, selection, logs and markers', async () => {
  const sc: Scenario = { id: 't', fixture: 'audit_383_battleshock_shoot', rng_seed: 42, transition_to_phase: 8, steps: [] };
  const { api, win } = game(sc);
  assert.equal(api.version, 1);
  assert.deepEqual(api.phase(), { phase: 8, name: 'SHOOTING', activePlayer: 1, battleRound: 1, turnNumber: 1 });
  const s = api.getState();
  s.meta.phase = 99;
  assert.equal(api.phase().phase, 8, 'getState is a copy');
  assert.equal(api.getPath('units.U_CONTEMPTOR-ACHILLUS_DREADNOUGHT_H.flags.battle_shocked'), true);
  assert.equal(api.getPath('units.NOPE.flags'), undefined);
  const offers = api.availableActions();
  assert.ok(offers.some((o) => o.type === 'END_SHOOTING'));
  const bad = api.dispatch({ type: 'SELECT_SHOOTER', actor_unit_id: 'NOPE' });
  assert.equal(bad.success, false);
  assert.ok(bad.error && bad.error.length > 0);
  assert.deepEqual(api.lastResult(), bad);
  const ok = api.dispatch({ type: 'SELECT_SHOOTER', actor_unit_id: 'U_CONTEMPTOR-ACHILLUS_DREADNOUGHT_H' });
  assert.equal(ok.success, true);
  assert.equal(ok.phaseBefore, 8);
  assert.equal(ok.phaseAfter, 8);
  assert.equal(api.selectUnit('U_KOMMANDOS_H'), true);
  assert.equal(api.selectedUnit(), 'U_KOMMANDOS_H');
  assert.equal(api.selectUnit('NOPE'), false);
  const m = api.mark('here');
  (win.console as Dict).error('late failure');
  win.fire('error', { error: new TypeError('x is undefined') });
  win.fire('unhandledrejection', { reason: new Error('lost promise') });
  assert.deepEqual(api.errors(m).map((e) => `${e.source}:${e.text}`), ['console:late failure', 'pageerror:TypeError: x is undefined', 'unhandledrejection:Error: lost promise']);
  assert.deepEqual(api.errors(api.mark('after')), []);
  assert.deepEqual(await api.waitForIdle(1000).then((r) => r.idle), true);
  api.transitionToPhase(9);
  assert.equal(api.phase().name, 'CHARGE');
});

test('a host that throws inside dispatch: a failed summary and an error line', () => {
  const host: GameHost = { id: 'boom', getState: () => ({ meta: { phase: 7 } }), dispatch: () => { throw new Error('UnportedRuleError: x'); } };
  const api = installGameTestApi(host, fakeWindow() as never);
  const r = api.dispatch({ type: 'X' });
  assert.equal(r.success, false);
  assert.equal(r.failure, 'threw');
  assert.equal(api.errors().length, 1);
});

test("step comparisons follow ScenarioRunner._compare / _values_equal", () => {
  assert.ok(same(3, 3.0));
  assert.ok(same('true', true) && same(false, 'false'));
  assert.ok(same({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 }), 'dicts compare deep, key order free');
  assert.ok(!same(1, '1'));
  assert.ok(compareValue(undefined, { exists: false }).ok);
  assert.ok(compareValue(null, { exists: false }).ok);
  assert.ok(compareValue(0, { exists: true }).ok);
  assert.ok(compareValue('x', { not_equals: 'y' }).ok);
  assert.ok(compareValue([1, 2], { contains: 2 }).ok && !compareValue([1, 2], { contains: 3 }).ok);
  assert.ok(compareValue([1, 2], { length: 2 }).ok);
  assert.ok(compareValue(5, { gte: 5 }).ok && !compareValue(5, { gt: 5 }).ok);
  assert.ok(checkCp({ players: { '1': { cp: 5 } } }, { '1': 3 }, { player: 1, delta_from_start: 2 }).ok);
  assert.ok(checkCp({ players: { '1': { cp: 5 } } }, {}, { player: 1.0, equals: 5 }).ok);
  assert.ok(offerMatches({ type: 'A', unit_id: 'u', description: 'd' }, { type: 'A', unit_id: 'u' }));
  assert.equal(readPath({ a: [{ b: 1 }] }, 'a.0.b'), 1);
  assert.equal(readPath({ a: [1, 2] }, 'a.-1'), 2);
});

test('diffStates: added / removed / changed leaf paths (diff_snapshot)', () => {
  const d = diffStates({ a: { x: 1, y: [1] }, h: { k: 1 } }, { a: { x: 2, z: true, y: [1, 2] } }, /^h\./);
  assert.deepEqual(d.added.sort(), ['a.y.1', 'a.z']);
  assert.deepEqual(d.removed, []);
  assert.deepEqual(d.changed, [{ path: 'a.x', before: 1, after: 2 }]);
});

test("set-up reloads a save's terrain from board.terrain_layout (GameState.load_from_snapshot), mirrored into board.terrain", () => {
  const sc: Scenario = { id: 't', fixture: 'audit_383_battleshock_shoot', rng_seed: 42, transition_to_phase: 8, steps: [] };
  const saved = fixture('audit_383_battleshock_shoot');
  assert.equal(saved.board.terrain_layout, 'layout_1');
  const { api } = game(sc);
  const board = api.getPath('board') as Dict;
  const want = JSON.parse(JSON.stringify(sanitizeForJson(engineData().terrainLayouts!.load('layout_1').terrain_features)));
  assert.ok(want.length > 0);
  assert.deepEqual(board.terrain_features, want, 'the layout file, not the saved features');
  assert.deepEqual(board.terrain, want, 'TerrainManager mirrors it into board.terrain');
});

test('mapped Godot-node steps: expect_phase_property reads the phase node member; click_if_visible only for the 3 mapped dialogs; null for a missing path', async () => {
  const sc = scenarios.find((s) => s.id === 'movement_lock_mode')!;
  game(sc);
  const d = new GameDriver(fakePage());
  const r = await d.runScenario({ ...sc, steps: [
    ...sc.steps.slice(0, 7),
    { act: 'expect_phase_property', property: 'active_moves', exists: true },
    { act: 'expect_phase_property', property: 'no_such_member_xyz', equals: 1 },
  ] }, { shotDir: '/x' });
  assert.equal(r.steps[7].status, 'pass', r.steps[7].detail);
  assert.equal(r.steps[8].status, 'unsupported', 'a member with no engine equivalent is unsupported, never a pass');
  game(sc);
  const c = await d.runScenario({ ...sc, steps: [
    { act: 'click_if_visible', node: '/root/StratagemDialog/Content/DeclineButton' },
    { act: 'click_if_visible', node: '/root/SecondaryMissionReviewDialog/OuterScroll/MainContainer/ButtonRow/DoneButton' },
    { act: 'expect_state', path: 'units.U_BLADE_CHAMPION_A.flags.no_such_flag', equals: null },
    { act: 'click_if_visible', node: '/root/Main/SomeOtherDialog/OkButton' },
  ] }, { shotDir: '/x' });
  assert.deepEqual(c.steps.map((s) => s.status), ['pass', 'pass', 'pass', 'unsupported']);
  assert.match(c.steps[0].detail, /no window waiting/);
});
