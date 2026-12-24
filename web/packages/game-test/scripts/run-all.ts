// Every Godot scenario (40k/tests/scenarios/**/*.json, goldens excluded)
// through window.__game and GameDriver.runScenario, in-process, on the engine
// scenario harness (Y3b, @w40k/engine/testing/scenarios), reused, not copied:
//   - convertScenario classifies each Godot step (engine / neutral / UI read /
//     mapped click / cut) and keeps the steps up to the first state-changing UI step;
//   - a ScenarioRun owns the game (ScenarioRunner set-up, end-of-frame work, Main's
//     Skip-Overwatch policy) and plays every engine-level step, its GDScript
//     interpreter included, through __game.scenarioStep (src/harness-host.ts);
//   - AIPlayer seats (needs_ai) are played by AI4's driver (scripts/ai-seats.ts);
//   - the driver adds the browser-level gate: verify_delivery (no engine error
//     line, no page error) after the steps.
// Two levels per scenario: the converted steps' outcome (the harness's
// semantics: the Y3/Y6 engine-side pins must agree) and the whole scenario's
// coverage (steps after a UI cut, UI reads dropped). Writes
// .llm/scenario-runner-report.md (+ a JSON in web/test-results/game-test/).
//
//   node scripts/run-all.ts [--only <substring>] [--md PATH] [--json PATH]

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { compare, convertScenario, hasExpectation, Interpreter, parseScript, readFixtureInfo, ScenarioRun, SCENARIO_FIXTURES_DIR, ScriptRuntimeError, UI_EMULATION_ACTS, UnsupportedScript } from '@w40k/engine/testing/scenarios';
import type { ConvertedScenario, FixtureInfo, Scenario as HarnessScenario } from '@w40k/engine/testing/scenarios';
import { UnportedRuleError } from '@w40k/engine/phases/setup';
import { installGameTestApi } from '../src/api.ts';
import type { GameTestApi } from '../src/api.ts';
import { harnessHost } from '../src/harness-host.ts';
import { AttackAssignmentModel } from '@w40k/board/attack-dialog';
import { groupDragPreview, movePreview } from '@w40k/board/move-preview';
import { autoShootPlan, snapToContact } from '@w40k/board/flows';
import { availableActionsFor } from '@w40k/board/actions';
import { stratagemPanelNext, stratagemPanelRoute } from '@w40k/ui-kit';
import { boardView } from '@w40k/board/view';
import type { ScenarioUiHooks } from '@w40k/engine/testing/scenarios';

/** The UI models the engine harness cannot import: Y4's AttackAssignmentDialog model (board src/attack-dialog.ts). */
const UI_HOOKS: ScenarioUiHooks = {
  // Main's TokenLayer as the board draws it (Z2): one token per live model on the board, with its ka'tah readied badge
  boardTokens: (state) => boardView(state as never).units.flatMap((u) => u.models.filter((m) => m.alive).map((m) => ({ unitId: u.id, modelId: m.modelId, katahReadied: u.katahReadied }))),
  attackDialog: (ctx, state, fighterId, targets) => new AttackAssignmentModel(ctx, state as never, fighterId, targets),
  // Main._on_stratagem_panel_use_requested: the S panel's prompt chain (Y5's ui-kit port).
  stratagemPanel: { route: (ctx, state, player, sid) => stratagemPanelRoute(ctx, state, player, sid) as never, next: (a) => stratagemPanelNext(a as never) as never },
  // ShootingController._build_auto_shoot_plan (Y4's board port, Z5): Shoot All Remaining's plan over the offered SELECT_SHOOTERs
  autoShootPlan: (ctx, state) => autoShootPlan(ctx, state as never, availableActionsFor(ctx, state as never).actions as never),
  // MovementController._clamp_group_drag_vector (the board's port, Z2): drag_board's group drag
  groupDragClamp: (state, unitId, members, dx, dy) => {
    const p = groupDragPreview(state as never, unitId, members, dx, dy, true);
    return { dx: p.dx, dy: p.dy };
  },
  // MovementController._commit_model_drag_at's clamp + rejection for a single model (the board's movePreview).
  modelDragDrop: (ctx, state, unitId, sourceUnitId, modelId, from, cursor) => {
    const p = movePreview({ ctx, state: state as never, unitId, sourceUnitId, modelId, from, cursor, clamp: true });
    return { dest: p.dest, rejection: p.rejection };
  },
  // ChargeController._on_auto_path_charge (the board's port, Z2): SnapToContactButton
  snapToContact: (ctx, state, unitId) => {
    const r = snapToContact(ctx, state as never, unitId);
    return (r.actions?.[0]?.payload as { per_model_paths?: Record<string, unknown> } | undefined)?.per_model_paths ?? null;
  },
};
import { fakeWindow, inProcessPage } from '../src/inprocess.ts';
import { GameDriver } from '../src/playwright.ts';
import type { ScenarioReport } from '../src/playwright.ts';
import { aiAutoConsolidate, aiAutoPileIn, aiChargeMove, aiSeats, aiSuggest } from './ai-seats.ts';
import { fixtureFile, REPO } from './host-server.ts';
import { textLogger } from '@w40k/engine/engine';
import { loadSave, serializeGameState } from '@w40k/engine/state';
import { armyListManagerHost, isStartClick, MainMenuModel, menuGameStateHost, UnsupportedMenuScript } from '../src/menu-start.ts';
import { nodeGzipCodec } from '@w40k/engine/state/node';

const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const only = arg('only', '');
const ROOT = resolve(REPO, '40k/tests/scenarios');
const mdPath = resolve(arg('md', join(REPO, '.llm', 'scenario-runner-report.md')));
const jsonPath = resolve(arg('json', join(REPO, 'web', 'test-results', 'game-test', 'scenario-runner-report.json')));

type Outcome = 'pass' | 'fail' | 'blocked' | 'unsupported' | 'decision_cut';
interface Row {
  file: string;
  id: string;
  /** convertScenario's status (converted / prefix / needs_ai / ui_only / out_of_scope), or why it was not converted. */
  conversion: string;
  phase: number | null;
  /** The converted steps' outcome (decision_cut: out of the port by the user's decision; `engineOutcome` keeps what the played steps did). */
  outcome: Outcome;
  engineOutcome?: Outcome;
  /** The browser-level gate after the steps. */
  verify: 'PASS' | 'FAIL' | '-';
  reason: string;
  owner: string;
  detail: string;
  /** Godot steps / steps played; the first state-changing UI step (cut); UI reads dropped. */
  steps: number;
  played: number;
  cut: string;
  dropped: number;
  /** The fixture's two armies ("Orks vs Adeptus Custodes"), '' without a fixture. */
  armies: string;
  /** The codex the scenario is about, from its id (Orks / Custodes / Space Marines / Space Wolves / core). */
  focus: string;
}

const PHASE_OWNER: { [p: number]: string } = {
  0: 'setup (Y2)', 1: 'setup (Y2)', 2: 'setup (Y2)', 3: 'setup (Y2)', 4: 'setup (Y2)', 13: 'setup (Y2)',
  6: 'command (Y2)', 7: 'movement (Y3)', 8: 'shooting (Y4)', 9: 'charge (Y5)', 10: 'fight (Y6)', 11: 'scoring (Y1)',
};

function files(dir: string, rel = ''): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(dir, rel)).sort()) {
    const p = rel === '' ? e : `${rel}/${e}`;
    if (e.endsWith('.json')) out.push(p);
    else if (!e.includes('.')) {
      try {
        out.push(...files(dir, p));
      } catch {
        // not a directory
      }
    }
  }
  return out;
}

const knownFailures = new Set(readFileSync(join(ROOT, '_known_failures.txt'), 'utf8').split('\n').map((l) => l.split('#')[0].trim()).filter((l) => l !== ''));
const fixtureInfo = new Map<string, FixtureInfo | null>();
const info = (name: string): FixtureInfo | null => {
  if (!fixtureInfo.has(name)) fixtureInfo.set(name, readFixtureInfo(name));
  return fixtureInfo.get(name) ?? null;
};

const fixtureArmies = new Map<string, string>();
const armiesOf = (name: string): string => {
  if (!fixtureArmies.has(name)) {
    const p = fixtureFile(name);
    const r = p === null ? null : loadSave(readFileSync(p), { codec: nodeGzipCodec });
    const fa = r && r.ok ? (((r.state as Record<string, unknown>).factions ?? {}) as Record<string, { name?: string }>) : {};
    fixtureArmies.set(name, r && r.ok ? [1, 2].map((pl) => String(fa[String(pl)]?.name ?? '?')).join(' vs ') : '');
  }
  return fixtureArmies.get(name) ?? '';
};
/** The codex a scenario is about, from its id (the scenario files are named after the codex work package). */
function focusOf(id: string): string {
  const s = id.toLowerCase();
  if (/(^|_)(ork11e|orks?|waaagh|gretchin|boyz|mek|warboss|ghazghkull|kommando|lootas|battlewagon|krump|da_)(_|$)|^ork/.test(s)) return 'Orks';
  if (/^cus|custodes|katah|allarus|trajann|blade_champion|shield_captain|caladius|witchseeker/.test(s)) return 'Custodes';
  if (/^sm11e|space_marine/.test(s)) return 'Space Marines';
  if (/^sw11e|space_wol/.test(s)) return 'Space Wolves';
  return 'core rules';
}

const unportedItem = (t: string): string | null => (/unported rule \(([^)]+)\)/.exec(t) ?? /NOT-PORTED \(([^)]+)\)/.exec(t))?.[1] ?? null;

async function runOne(f: string): Promise<Row> {
  const base: Row = { file: f, id: f, conversion: '', phase: null, outcome: 'unsupported', verify: '-', reason: '', owner: '', detail: '', steps: 0, played: 0, cut: '', dropped: 0, armies: '', focus: focusOf(f.split('/').pop()!.replace(/\.json$/, '')) };
  let sc: HarnessScenario;
  try {
    sc = JSON.parse(readFileSync(join(ROOT, f), 'utf8')) as HarnessScenario;
  } catch (e) {
    return { ...base, conversion: 'not a scenario', reason: 'not a scenario (JSON)', owner: '-', detail: (e as Error).message };
  }
  if (sc === null || typeof sc !== 'object' || Array.isArray(sc) || (!Array.isArray(sc.steps) && !sc.multiplayer)) return { ...base, conversion: 'not a scenario', reason: 'not a scenario (no steps)', owner: '-' };
  base.id = String(sc.id ?? f);
  base.steps = Array.isArray(sc.steps) ? sc.steps.length : 0;
  if (sc.multiplayer) return { ...base, conversion: 'multiplayer', reason: 'multiplayer peers (host + client)', owner: 'net (Y1)' };
  base.armies = sc.fixture ? armiesOf(String(sc.fixture)) : '';
  if (!sc.fixture) return runFromMenu(base, sc);
  return runWithFixture(base, sc, f);
}

const MENU_SAVES = mkdtempSync(join(tmpdir(), 'run-all-menu-'));
/**
 * Menu scenarios Godot fails at the same step with the same value (R1 ran them on Godot 4.4.1 at 0d5f65bfd:
 * run_scenarios.sh, exit 1): stale expectations, not the model's (the menu's default dispositions now come from
 * the armies: recon_stomps -> reconnaissance, custodes_lions -> disruption).
 */
const GODOT_FAILS_TOO: { [id: string]: string } = {
  main_menu_defaults: 'R1 Godot run: step 2 expected take_and_hold_mirror_1, got disruption_vs_reconnaissance_1',
  terrain_11e_menu_matchup: 'R1 Godot run: step 3 expected take_and_hold_mirror_1, got disruption_vs_reconnaissance_1',
};
const NEUTRAL_ACTS = new Set(['wait_seconds', 'wait_frames', 'wait_for_tweens', 'screenshot']);

/**
 * A scenario without a fixture starts on Godot's MainMenu scene (ScenarioRunner: no save loaded, no scene change).
 * Its steps up to Start run against the MainMenu model (src/menu-start.ts) through the harness's GDScript interpreter
 * (`main` / tree.current_scene = the menu, ArmyListManager); Start (click_node .../StartButton) builds the game
 * MainMenu._initialize_game_with_config builds (buildNewGame from the menu's config), which is written as a
 * temporary save and played from there like a fixture (the steps after Start). disable_ai is not applied: in Godot it
 * acts before the menu, and Start's game_config re-seats the menu's AI players (AIPlayer reconfigures from it).
 * A step the model does not keep ends the run like a UI cut.
 */
/** Who owns a menu scenario's remaining (UI) part: its web counterpart, by subject. */
function menuOwner(r: Row): string {
  const id = r.id;
  if (/^tut_/.test(id)) return 'tutorial (AI2: the web tutorial and its e2e)';
  if (/^pm(\d|_)/.test(id)) return 'Plan Editor / PlanManager (AI1: the plan-tools port)';
  if (/builder/.test(id)) return 'Army Builder (Z1: builder e2e)';
  if (r.file.startsWith('visual/')) return 'visual / menu layout (Y1 / Z5 twins)';
  return 'menu UI (Y1 / Z5 twins); MainMenu model (R1)';
}

async function runFromMenu(base: Row, sc: HarnessScenario): Promise<Row> {
  const steps = (sc.steps ?? []) as Array<Record<string, unknown>>;
  const start = steps.findIndex((s) => isStartClick(s));
  const notStarted = { ...base, conversion: 'menu', owner: menuOwner(base) };
  let menu: MainMenuModel;
  try {
    menu = new MainMenuModel(REPO);
  } catch (e) {
    return { ...notStarted, outcome: 'fail', reason: 'MainMenu model set-up error', detail: (e as Error).message };
  }
  const tree = { __host: 'SceneTree', getMember: (n: string) => (n === 'current_scene' ? menu : (() => { throw new UnsupportedMenuScript(`tree.${n}`); })()), callMethod: (n: string) => { throw new UnsupportedMenuScript(`tree.${n}()`); } };
  const interp = new Interpreter({ main: menu, tree, ArmyListManager: armyListManagerHost(menu), GameState: menuGameStateHost(menu) });
  let played = 0;
  let asserts = 0;
  const upto = start >= 0 ? start : steps.length;
  for (let i = 0; i < upto; i++) {
    const st = steps[i];
    if (NEUTRAL_ACTS.has(String(st.act))) { played++; continue; }
    if (st.act !== 'execute_script' && st.act !== 'wait_for_script') {
      return { ...notStarted, outcome: asserts > 0 ? 'pass' : 'unsupported', played, cut: `${i} ${String(st.act)}`, reason: asserts > 0 ? '' : `menu step ${String(st.act)} before Start (no MainMenu equivalent)` };
    }
    let v: unknown;
    try {
      v = interp.run(parseScript(String(st.script ?? ''), st.act === 'wait_for_script' ? true : !!st.multiline));
    } catch (e) {
      if (e instanceof UnsupportedMenuScript || e instanceof UnsupportedScript) {
        return { ...notStarted, outcome: asserts > 0 ? 'pass' : 'unsupported', played, cut: `${i} execute_script (menu: ${(e as Error).message.slice(0, 100)})`, reason: asserts > 0 ? '' : `MainMenu script outside the model before any assert (${(e as Error).message.slice(0, 120)})` };
      }
      const msg = e instanceof ScriptRuntimeError ? e.message : String(e);
      return { ...notStarted, outcome: 'fail', played, reason: 'MainMenu script error', detail: `step ${i}: ${msg}` };
    }
    if (hasExpectation(st)) {
      const r = compare(st, v, `step ${i}`);
      if (r.status !== 'pass') {
        const g = GODOT_FAILS_TOO[String(base.id)];
        return { ...notStarted, outcome: 'fail', played, reason: g ? `fails in Godot too (${g})` : 'MainMenu expectation differs', owner: g ? 'Godot (parity)' : notStarted.owner, detail: r.error ?? '' };
      }
      // A game assert reads the armies, the game state or the menu's choices (the config Start builds the game from);
      // which scene is up (get_script().resource_path, current_scene.name) or a control's look is a UI read.
      if (/ArmyListManager|GameState|_options\b|_dropdown\b|available_armies_ids|get_item_text/.test(String(st.script ?? ''))) asserts++;
    } else if (st.act === 'wait_for_script' && !v) return { ...notStarted, outcome: 'fail', played, reason: 'MainMenu wait_for_script never true', detail: `step ${i}` };
    played++;
  }
  if (start < 0) return { ...notStarted, outcome: asserts > 0 ? 'pass' : 'unsupported', played, reason: asserts > 0 ? '' : 'MainMenu only (no Start, no assert)' };
  // Start: the game MainMenu builds, saved and played from there.
  const seed = typeof sc.rng_seed === 'number' && sc.rng_seed >= 0 ? sc.rng_seed : 0;
  const g = menu.startState(seed);
  const save = join(MENU_SAVES, `${String(sc.id ?? 'menu').replace(/[^\w-]/g, '_')}.w40ksave`);
  writeFileSync(save, serializeGameState(g.state as never, { codec: nodeGzipCodec }));
  const rest: HarnessScenario = { ...sc, fixture: save, steps: steps.slice(start + 1) } as HarnessScenario;
  delete (rest as Record<string, unknown>).disable_ai;
  const r = await runWithFixture({ ...base, armies: `${String(g.state.factions?.['1']?.name ?? '?')} vs ${String(g.state.factions?.['2']?.name ?? '?')}` }, rest, base.file);
  const shift = (t: string): string => t.replace(/^(\d+)/, (n) => String(Number(n) + start + 1)).replace(/step (\d+)/, (_m, n) => `step ${Number(n) + start + 1}`);
  return { ...r, conversion: `menu start + ${r.conversion}`, steps: base.steps, played: played + 1 + r.played, cut: r.cut ? shift(r.cut) : '', detail: r.detail ? shift(r.detail) : '' };
}

async function runWithFixture(base: Row, sc: HarnessScenario, f: string): Promise<Row> {
  const fx = info(String(sc.fixture));
  if (fx === null) return { ...base, conversion: 'fixture missing', reason: 'fixture not in the repo', owner: '-', detail: String(sc.fixture) };
  const conv: ConvertedScenario = convertScenario(sc, f.split('/').pop() as string, fx);
  base.conversion = conv.status;
  base.phase = conv.phase;
  base.cut = conv.cut ? `${conv.cut.index} ${conv.cut.act}` : '';
  base.dropped = conv.dropped.length;
  const owner = PHASE_OWNER[conv.phase ?? -1] ?? 'saved phase (fixture)';
  if (conv.status === 'ui_only' || conv.status === 'out_of_scope') {
    return { ...base, outcome: 'unsupported', reason: conv.status === 'ui_only' ? `UI only before any engine assert (cut: ${conv.cut?.why ?? '-'})` : `out of scope: ${conv.reason ?? ''}`, owner: 'board / app (Z2, Y1) + Playwright locators' };
  }
  // The harness's game: AI seats (needs_ai) played by AI4's driver.
  let run: ScenarioRun;
  try {
    const seed = typeof sc.rng_seed === 'number' && sc.rng_seed >= 0 ? sc.rng_seed : 0;
    run = new ScenarioRun({ id: conv.id, ...conv.options, steps: [] } as HarnessScenario, conv.status === 'needs_ai' ? aiSeats(seed) : null, { ...UI_HOOKS, chargeMove: aiChargeMove(seed), autoPileIn: aiAutoPileIn(seed), autoConsolidate: aiAutoConsolidate(seed), suggest: aiSuggest() });
  } catch (e) {
    if (e instanceof UnportedRuleError) return { ...base, outcome: 'blocked', reason: 'UnportedRuleError at set-up', owner: e.item, detail: e.message };
    return { ...base, outcome: 'fail', reason: 'set-up error', owner, detail: (e as Error).message };
  }
  const win = fakeWindow();
  const api: GameTestApi = installGameTestApi(harnessHost(run), win as never);
  (globalThis as unknown as { __game: GameTestApi }).__game = api;
  // textLogger: the engine logs lazy thunks (LogMessage); the page log gets their text.
  run.ctx.logger = textLogger({ debug: () => {}, info: () => {}, warn: (m: string) => api.log('warning', m, 'engine'), error: (m: string) => api.log('error', m, 'engine') });
  let rep: ScenarioReport;
  try {
    rep = await new GameDriver(inProcessPage()).runScenario({ ...sc, id: conv.id, steps: conv.steps } as never, { shotDir: '/dev/null', viewport: 'in-process' });
  } catch (e) {
    const item = unportedItem((e as Error).message);
    return { ...base, outcome: item ? 'blocked' : 'fail', reason: item ? 'UnportedRuleError' : 'driver threw', owner: item ?? owner, detail: `${(e as Error).name}: ${(e as Error).message}` };
  }
  const bad = rep.steps.find((s) => s.status !== 'pass');
  base.played = rep.steps.filter((s) => s.status === 'pass').length;
  // A script step that reached a Godot member / call with no engine binding at run time, after an
  // assertion passed, ends the converted prefix like a static cut (as the engine harness's runConverted).
  if (bad && bad.status === 'unsupported' && (bad.act === 'execute_script' || bad.act === 'wait_for_script' || UI_EMULATION_ACTS.has(String(bad.act))) && !String(bad.detail).includes('engine:')) {
    const before = rep.steps.slice(0, rep.steps.indexOf(bad));
    const asserted = before.some((s, i) => {
      const st = conv.steps[i] as Record<string, unknown>;
      return ['expect_state', 'expect_cp', 'expect_action_result', 'expect_phase', 'expect_phase_property'].includes(String(st?.act)) || ((st?.act === 'execute_script' || st?.act === 'wait_for_script') && ['equals', 'not_equals', 'exists', 'expect_min', 'expect_max'].some((k) => k in st));
    });
    if (asserted && rep.verify?.verdict !== 'FAIL') {
      base.cut = `${String((conv.steps[bad.index] as { _i?: number })?._i ?? bad.index)} ${bad.act} (run time: ${bad.detail.slice(0, 120)})`;
      return { ...base, outcome: 'pass' };
    }
  }
  base.verify = rep.verify?.verdict ?? '-';
  if (!bad) {
    if (rep.verify?.verdict === 'PASS') return { ...base, outcome: 'pass' };
    const errs = (rep.verify?.errors ?? []).map((e) => e.text).join(' | ');
    const item = unportedItem(errs);
    return { ...base, outcome: item ? 'blocked' : 'fail', reason: item ? 'UnportedRuleError (logged)' : 'engine error line (verify_delivery)', owner: item ?? owner, detail: errs.slice(0, 300) };
  }
  const where = { detail: `step ${String((conv.steps[bad.index] as { _i?: number })?._i ?? bad.index)} ${bad.act}: ${bad.detail}` };
  if (bad.status === 'blocked') return { ...base, ...where, outcome: 'blocked', reason: 'UnportedRuleError', owner: unportedItem(bad.detail) ?? (/^\[([^\]]+)\]/.exec(bad.detail)?.[1] ?? 'unported') };
  if (bad.status === 'unsupported') return { ...base, ...where, outcome: 'unsupported', reason: bad.act === 'execute_script' || bad.act === 'wait_for_script' ? 'GDScript reaches something the engine has no equivalent of' : `step ${bad.act} has no engine equivalent`, owner: 'harness (Y3b) / UI' };
  if (knownFailures.has(base.id)) return { ...base, ...where, outcome: 'fail', reason: 'fails in Godot too (_known_failures.txt)', owner: 'Godot (parity)' };
  // The SM / SW datasheet ability-card and enhancement windows (opted in by the scenario) never open, so the
  // snippet reads window_id of {}: the codex window offers are not registered here (Y6's triage of the same class).
  const card = /^(sm|sw)11e_(ab|enh)_/.exec(base.id);
  if (card && (bad.act === 'execute_script' || bad.act === 'wait_for_script') && /window_id|get_pending_strata/.test(bad.detail)) {
    return { ...base, ...where, outcome: 'fail', reason: 'codex ability-card / enhancement window offer not registered (no window opens)', owner: card[1] === 'sm' ? 'Z5 (SMAbilities A/B/C window offers)' : 'Z3b (SWAbilities / SWEnhancements window offers)' };
  }
  // Engine gaps the converted Custodes scenarios reach (evidence: the step's expectation and the engine state).
  if (/expected phase_end, got/.test(bad.detail)) return { ...base, ...where, outcome: 'fail', reason: 'phase_end window not ported (PhaseManager._on_phase_completed -> BasePhase.cus11e_open_phase_end_window)', owner: 'phase machine / Custodes stratagems (Z4)' };
  const abOffer = ((api.getState().phase_state?.base?._window_pending?.offers ?? []) as Array<{ stratagem_id?: string }>).some((o) => /^(cus|sm|sw)11e_ab_/.test(String(o.stratagem_id ?? '')));
  if (abOffer && !['custodes_abilities', 'sw_abilities', 'sm_abilities_a', 'sm_abilities_b', 'sm_abilities_c'].some((k) => sc[k] === true)) {
    return { ...base, ...where, outcome: 'fail', reason: 'datasheet ability-card offered though the scenario does not opt in (window_offers ignores ctx.settings.offersSuppressed)', owner: 'Custodes abilities (3.3 WP-C7, src/codex/custodes/abilities.ts)' };
  }
  const ui = controllerAction(api.getState(), bad.detail);
  if (ui !== null) return { ...base, ...where, outcome: 'unsupported', reason: `needs the action Godot's ShootingController makes itself: ${ui}`, owner: 'board (Z2): ShootingController auto-actions' };
  return { ...base, ...where, outcome: 'fail', reason: bad.act === 'execute_script' || bad.act === 'wait_for_script' ? 'GDScript expectation differs' : `${bad.act} differs`, owner: conv.status === 'needs_ai' ? `${owner} / AI (AI4)` : owner };
}

/**
 * A failure that is a UI controller's own dispatch the harness has no controller for, read off the
 * engine state at the failing step (evidence, not the scenario's name):
 *   - ShootingController._refresh_unit_list auto-selects a shooter at phase entry / after each shooter
 *     (SELECT_SHOOTER, payload.auto_selected): a read of active_shooter_id while the engine has none;
 *   - ShootingController._on_weapon_order_required answers a one-weapon order itself
 *     (RESOLVE_WEAPON_SEQUENCE, deferred): the engine still waits in awaiting_weapon_order with one weapon.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a Godot state dictionary, read loosely
function controllerAction(state: Record<string, any>, detail: string): string | null {
  if (Number(state?.meta?.phase) !== 8) return null;
  const sh = state?.phase_state?.shooting ?? {};
  if (/active_shooter_id/.test(detail) && String(sh.active_shooter_id ?? '') === '') return 'the phase-entry / next-shooter auto-select (SELECT_SHOOTER auto_selected)';
  const rs = sh.resolution_state ?? {};
  const weapons = new Set(((rs.assignments ?? []) as Array<{ weapon_id?: string }>).map((a) => String(a.weapon_id ?? '')));
  if (rs.phase === 'awaiting_weapon_order' && weapons.size <= 1) return 'the one-weapon RESOLVE_WEAPON_SEQUENCE (no order to choose)';
  return null;
}

const all = files(ROOT).filter((f) => !f.startsWith('goldens/') && (only === '' || f.includes(only)));
const t0 = Date.now();
/**
 * Gamepad input was dropped from the port by the user's decision (coordinator, wave 8): a scenario that is
 * about the pad (pad_*), or that is gated by a pad step (simulate_joy_*, pad_cursor_glide, InputDeviceManager),
 * is a decision cut: neither pass nor fail, and not open work. Keyboard steps (simulate_key) are not the pad.
 */
const PAD_GATE = /\b(simulate_joy_\w+|pad_cursor_glide|InputDeviceManager)\b/;
/** Scenarios about Godot's camera itself: camera_pan_unsticks_on_focus_change. */
const CAMERA_SUBJECT: ReadonlySet<string> = new Set(['camera_pan_unsticks_on_focus_change']);
/**
 * Camera scenarios the web now has a camera for, covered by a Playwright twin on that board (coordinator, 2026-12-24):
 * run-all cannot emulate them until that board is in this tree, so a cut there names the twin instead of "no camera".
 */
const CAMERA_TWIN: ReadonlyMap<string, string> = new Map([
  ['ork11e_ctrl_a_select_all_no_pan', "covered by Z1's Playwright twin (claude/w40k-z1-orks aae0d2aa4, z1-ctrl-a-select-all-twin-on-z2-454ec7167.patch) on Z2's Ctrl+A + camera (454ec7167); run-all emulation once Z2's board is in this tree"],
]);

function decisionCut(r: Row): Row {
  // W: Godot's weapon_range_panel is unbound by default and W pans the camera; the web board has no camera
  // (the whole board is always in view) — coordinator, wave 8.
  if (/^\d+ simulate_key$/.test(r.cut.trim())) {
    const step = ((JSON.parse(readFileSync(join(ROOT, r.file), 'utf8')) as { steps?: Array<{ keycode?: string }> }).steps ?? [])[Number(r.cut.trim().split(' ')[0])];
    if (step?.keycode === 'W') return { ...r, outcome: 'decision_cut', engineOutcome: r.outcome, reason: 'decision-cut: no camera (W pans Godot\'s camera; the web board has none)', owner: '-' };
  }
  // Scenarios whose SUBJECT is Godot's camera (not ones that only read view_offset for screen coordinates) cut at a
  // camera script are the same decision as W: the web board has no camera. Named, so an in-scope scenario is never hidden.
  const twin = CAMERA_TWIN.get(r.id);
  if (twin !== undefined && r.cut.trim() !== '') return { ...r, outcome: 'decision_cut', engineOutcome: r.outcome, reason: `decision-cut: ${twin}`, owner: 'Z2 / Z1 (twin)' };
  if (CAMERA_SUBJECT.has(r.id) && r.cut.trim() !== '') return { ...r, outcome: 'decision_cut', engineOutcome: r.outcome, reason: 'decision-cut: no camera (the scenario tests Godot\'s camera; the web board has none)', owner: '-' };
  // The cut step's own script counts too when nothing was played before it (Z5): with InputDeviceManager's KBM members
  // bound, a pad-glyph scenario's first script now cuts on its OTHER Godot reach (e.g. Main._get_phase_button_text), so
  // its reason no longer names the device manager. A pass row (an engine prefix played) keeps its pass, as before.
  const cutAt = r.outcome === 'pass' ? null : /^(\d+) /.exec(r.cut.trim());
  const cutScript = cutAt === null ? '' : String((((JSON.parse(readFileSync(join(ROOT, r.file), 'utf8')) as { steps?: Array<{ script?: string }> }).steps ?? [])[Number(cutAt[1])] ?? {}).script ?? '');
  if (!/^pad_/.test(r.id) && !PAD_GATE.test(`${r.cut} ${r.reason} ${cutScript}`)) return r;
  return { ...r, outcome: 'decision_cut', engineOutcome: r.outcome, reason: 'decision-cut: gamepad (pad input dropped from the port by the user\'s decision)', owner: '-' };
}

const rows: Row[] = [];
for (const f of all) rows.push(decisionCut(await runOne(f)));
const secs = (Date.now() - t0) / 1000;

// ── agreement with the engine-side pins (Y3b: phases 6, 7, 9; non-pass pinned in expected.json) ──
const expected = JSON.parse(readFileSync(join(SCENARIO_FIXTURES_DIR, 'expected.json'), 'utf8')) as { strict: Record<string, { outcome: string; cause?: string }> };
const y3Scope = rows.filter((r) => (r.conversion === 'converted' || r.conversion === 'prefix') && [6, 7, 9].includes(r.phase ?? -1) && r.file.startsWith('sp/'));
const y3Pass = y3Scope.filter((r) => !Object.prototype.hasOwnProperty.call(expected.strict, r.id));
// A decision cut is compared by what its played steps did (the engine pins know nothing of the decision).
const engineOutcomeOf = (r: Row): Outcome => r.engineOutcome ?? r.outcome;
// A pin the engine's own run stops at for want of a UI model (ScenarioUiHooks: the board's attack dialog / suggestion card,
// the AI's charge-move solver) is where run-all, which injects that model, goes on: any outcome here agrees with it.
const injectedOnly = (r: Row): boolean => /run-all injects/.test(expected.strict[r.id]?.cause ?? '');
const agree = y3Scope.filter((r) => injectedOnly(r) || (expected.strict[r.id]?.outcome ?? 'pass') === (engineOutcomeOf(r) === 'pass' && r.verify !== 'FAIL' ? 'pass' : engineOutcomeOf(r)));
const disagree = y3Scope.filter((r) => !agree.includes(r));

const count = (o: Outcome): number => rows.filter((r) => r.outcome === o).length;
const byReason = new Map<string, Row[]>();
for (const r of rows) if (r.outcome !== 'pass') byReason.set(`${r.outcome}|${r.reason}|${r.owner}`, [...(byReason.get(`${r.outcome}|${r.reason}|${r.owner}`) ?? []), r]);
const conversions = new Map<string, number>();
for (const r of rows) conversions.set(r.conversion, (conversions.get(r.conversion) ?? 0) + 1);
const full = rows.filter((r) => r.outcome === 'pass' && r.cut === '' && r.dropped === 0).length;

const L: string[] = [];
L.push('# Godot scenarios through the browser scenario runner');
L.push('');
L.push('Generated by `node web/packages/game-test/scripts/run-all.ts`. Every `40k/tests/scenarios/**/*.json` (goldens excluded) runs through `window.__game` and `GameDriver.runScenario` on the in-process page. The run reuses the engine scenario harness (Y3b, `@w40k/engine/testing/scenarios`):');
L.push('- `convertScenario` keeps each scenario\'s engine steps up to the first state-changing UI step;');
L.push('- a `ScenarioRun` plays them through `__game.scenarioStep`, including its GDScript interpreter;');
L.push('- AIPlayer seats are played by AI4\'s driver;');
L.push('- the driver adds the browser-level verify_delivery gate (no engine error line, no page error).');
L.push('');
L.push('**Outcome** is the outcome of the steps that were played:');
L.push('- **pass**: every converted step passed and verify_delivery passed.');
L.push('- **fail**: an expectation differs, or an error line was logged.');
L.push('- **blocked**: UnportedRuleError (another item\'s rule).');
L.push('- **unsupported**: a step reaches something with no engine equivalent, or the scenario has nothing to play.');
L.push('- **decision_cut**: out of the port by decision: gamepad input dropped (a pad scenario, or one gated by a pad step), or W (Godot camera pan; the web board has no camera). Not a pass, not a fail, not open work.');
L.push('');
L.push('**Coverage** is how much of the Godot scenario was played. `cut` is the first state-changing UI step (nothing after it is played). `dropped` counts the UI-only reads that were skipped. A pass with a cut is a pass of its engine prefix, not of the whole windowed scenario.');
L.push('');
L.push(`Total ${rows.length}: **${count('pass')} pass** (${full} of them the whole scenario, no cut and no dropped UI read), ${count('fail')} fail, ${count('blocked')} blocked, ${count('unsupported')} unsupported, ${count('decision_cut')} decision-cut (gamepad / no camera). ${secs.toFixed(0)} s.`);
const noCut = rows.filter((r) => r.outcome === 'pass' && !r.cut).length;
const runtimeCuts = rows.filter((r) => r.outcome === 'pass' && /run time/.test(r.cut ?? '')).length;
L.push('');
L.push(`Complete engine runs: **${noCut} pass with no cut**: every state-changing step was played, and only UI reads were dropped. Of the passes with a cut, ${runtimeCuts} stop at a run-time cut (a script step whose Godot call has no engine binding).`);
L.push('');
L.push(`Conversions: ${[...conversions].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ')}.`);
L.push('');
L.push(`Agreement with the engine-side pins (Y3b expected.json: phases 6/7/9 converted or prefix, ${y3Scope.length} scenarios, ${y3Pass.length} pinned pass): **${agree.length}/${y3Scope.length} agree**.${disagree.length ? ` Disagree: ${disagree.map((r) => `${r.id} (pin ${expected.strict[r.id]?.outcome ?? 'pass'}, here ${r.outcome}${r.verify === 'FAIL' ? ', verify FAIL' : ''})`).join('; ')}.` : ''}`);
L.push('');
L.push('## By codex focus (Orks and Custodes first)');
L.push('');
L.push('Focus = the codex the scenario is about (from its id). "Involves Orks or Custodes" = either army of its fixture. whole = no cut and no dropped UI read; complete = no cut (only UI reads dropped).');
L.push('');
L.push('| focus | scenarios | pass | of which complete | of which whole | fail | blocked | unsupported | decision cut |');
L.push('|---|---|---|---|---|---|---|---|---|');
const focusRow = (label: string, rs: Row[]): string => {
  const n = (o: Outcome): number => rs.filter((r) => r.outcome === o).length;
  const pass = rs.filter((r) => r.outcome === 'pass');
  return `| ${label} | ${rs.length} | ${n('pass')} | ${pass.filter((r) => !r.cut).length} | ${pass.filter((r) => !r.cut && r.dropped === 0).length} | ${n('fail')} | ${n('blocked')} | ${n('unsupported')} | ${n('decision_cut')} |`;
};
for (const fo of ['Orks', 'Custodes', 'Space Marines', 'Space Wolves', 'core rules']) L.push(focusRow(fo, rows.filter((r) => r.focus === fo)));
L.push(focusRow('**involves Orks or Custodes (fixture armies)**', rows.filter((r) => /Orks|Custodes/.test(r.armies))));
L.push('');
L.push('## Non-pass by reason class');
L.push('');
L.push('| outcome | reason class | owner | count | scenarios (first 6) |');
L.push('|---|---|---|---|---|');
for (const [k, rs] of [...byReason].sort((a, b) => b[1].length - a[1].length)) {
  const [o, reason, own] = k.split('|');
  L.push(`| ${o} | ${reason.replace(/\|/g, '\\|')} | ${own} | ${rs.length} | ${rs.slice(0, 6).map((r) => r.id).join(', ')} |`);
}
L.push('');
L.push('## Every scenario');
L.push('');
L.push('| scenario | conversion | outcome | verify | steps played / Godot | cut | dropped UI reads | reason | owner | first non-pass |');
L.push('|---|---|---|---|---|---|---|---|---|---|');
const esc = (s: string): string => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
for (const r of rows) L.push(`| ${r.file} | ${r.conversion} | ${r.outcome} | ${r.verify} | ${r.played}/${r.steps} | ${esc(r.cut)} | ${r.dropped || ''} | ${r.outcome === 'pass' ? '' : esc(r.reason)} | ${r.outcome === 'pass' ? '' : r.owner} | ${r.outcome === 'pass' ? '' : esc(r.detail).slice(0, 160)} |`);
writeFileSync(mdPath, L.join('\n') + '\n');
if (!existsSync(dirname(jsonPath))) mkdirSync(dirname(jsonPath), { recursive: true });
writeFileSync(jsonPath, JSON.stringify({ total: rows.length, pass: count('pass'), fail: count('fail'), blocked: count('blocked'), unsupported: count('unsupported'), decisionCut: count('decision_cut'), agreeWithPins: `${agree.length}/${y3Scope.length}`, rows }, null, 1) + '\n');
process.stdout.write(`${rows.length} scenarios: ${count('pass')} pass (${full} whole), ${count('fail')} fail, ${count('blocked')} blocked, ${count('unsupported')} unsupported, ${count('decision_cut')} decision-cut (${secs.toFixed(0)} s); pins agree ${agree.length}/${y3Scope.length}\n${mdPath}\n`);
for (const [k, rs] of [...byReason].sort((a, b) => b[1].length - a[1].length).slice(0, 25)) process.stdout.write(`  ${String(rs.length).padStart(4)}  ${k}\n`);
if (disagree.length) process.stdout.write(`DISAGREE: ${disagree.map((r) => `${r.id}=${r.outcome}/${r.verify}`).join(', ')}\n`);
