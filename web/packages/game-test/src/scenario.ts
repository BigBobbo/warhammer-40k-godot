// The Godot scenario format (40k/tests/scenarios/_schema.md) for the browser
// game: the set-up ScenarioRunner.gd does before the first step (fixture load,
// from_save, disable_ai, token loadout stamping, the test seed, the saved
// phase entered, transition_to_phase, the Martial Ka'tah policy) and the pure
// checks of the portable step types. The Playwright runner (./playwright.ts)
// plays the steps through window.__game; the same set-up runs in the engine
// test host (host/main.ts) and in Node (test/).

import { SeedSource } from '@w40k/engine/rng';
import { sanitizeForJson } from '@w40k/engine/state';
import { createEngineContext, stampTokenLoadouts } from '@w40k/engine/engine-context';
import { applyBootMissionManager } from '@w40k/engine/missions';
import { applyBootStratagemManager } from '@w40k/engine/stratagems';
import type { EngineData, Logger } from '@w40k/engine/engine';
import type { EngineContext, State } from '@w40k/engine/core';
import type { Dict } from './api.ts';
import { readPath } from './api.ts';
import { createEngineHost } from './engine-host.ts';
import type { EngineHost, EngineHostOptions } from './engine-host.ts';

export interface ScenarioStep {
  act: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- free-form step fields (40k/tests/scenarios/_schema.md)
  [key: string]: any;
}

export interface Scenario {
  id: string;
  covers?: string[];
  description?: string;
  fixture?: string;
  rng_seed?: number;
  transition_to_phase?: number;
  disable_ai?: boolean;
  /** Web-only (no Godot scenario has it): the loaded game's meta.rules_profile ({ fixed: [defect ids] }), set before
   * the room is built, so the game plays those copied Godot defects fixed (as a new app game does). */
  rules_profile?: unknown;
  /** Web-only: run test_setup AFTER transition_to_phase (Godot ScenarioRunner's order; the app's test host does it
   * before by default). Also ?setup=after on the page URL. */
  test_setup_after_transition?: boolean;
  martial_katah?: boolean;
  steps: ScenarioStep[];
  /** game-test extension: viewports the e2e runs the scenario in (default both). */
  viewports?: Array<'desktop' | 'phone'>;
  /** game-test extension: where the steps came from (Godot scenario id, extended steps). */
  ported_from?: string;
  [key: string]: unknown;
}

/** The step types the browser runner plays (Godot's programmatic / assert steps). Input steps on Godot nodes are not portable. */
export const PORTABLE_ACTS = new Set([
  'wait_seconds',
  'wait_frames',
  'wait_for_tweens',
  'expect_state',
  'expect_phase',
  'expect_cp',
  'dispatch_action',
  'dispatch_offered',
  'expect_action_result',
  'expect_offered',
  'select_unit',
  'screenshot',
  'verify_delivery',
  'expect_phase_property',
  'click_if_visible',
]);

/**
 * click_if_visible targets with one fixed engine meaning (the dialog button's handler in the Godot source),
 * the same table as the engine scenario harness (Y3b classify.ts MAPPED_CLICKS):
 *   StratagemDialog Decline -> Main._on_window_stratagem_declined: DECLINE_WINDOW_STRATAGEM for the waiting window
 *   SecondaryMissionReviewDialog Done -> only clears the phase's newly-drawn list (UI bookkeeping): no-op
 *   FireOverwatchDialog Decline: the 10e per-move offer, never shown at 11e: no-op
 * Any other click_if_visible target is unsupported.
 */
export const MAPPED_CLICKS: { readonly [node: string]: 'decline_pending_window' | 'noop' } = {
  '/root/StratagemDialog/Content/DeclineButton': 'decline_pending_window',
  '/root/SecondaryMissionReviewDialog/OuterScroll/MainContainer/ButtonRow/DoneButton': 'noop',
  '/root/FireOverwatchDialog/Content/Buttons/DeclineButton': 'noop',
};

/** ScenarioRunner._walk_path: a missing segment is null (GDScript has no undefined). */
export const godotValue = (v: unknown): unknown => (v === undefined ? null : v);

/** The dict a Godot phase's execute_action returns (_last_action_result): the handler's result fields, success, error(s). */
export function godotActionResult(last: Dict): Dict {
  const out: Dict = { ...((last.result as Dict) ?? {}), success: last.success };
  if (last.error !== undefined) out.error = last.error;
  if (last.errors !== undefined) out.errors = last.errors;
  return out;
}

/** A deterministic fresh-seed source for scenarios without rng_seed (Godot randomize()s; any value is legal). */
function freshSeedSource(): () => number {
  let s = 0x2545f491;
  return () => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return s;
  };
}

/** ScenarioRunner steps 3-3b and Main._recreate_unit_visuals on the loaded state (in place). */
export function prepareLoadedState(state: State, scenario: Scenario, data: EngineData): void {
  reloadTerrainLayout(state, data);
  // GameState.load_from_snapshot: a save with no mission_manager section keeps MissionManager's boot mission
  // (its autoload _ready: take_and_hold, Battlefield Dominance for both players; GameState.gd:1790).
  // ... and StratagemManager's boot armies' faction stratagems (AI3-SM-BOOT; the fixed profile rebuilds them for the
  // loaded factions).
  const bootCtx = createEngineContext(data, { initialState: state });
  applyBootMissionManager(bootCtx, state);
  applyBootStratagemManager(bootCtx, state);
  // ScenarioRunner: tell Main._ready() to honour the loaded state.
  state.meta.from_save = true;
  // disable_ai: player types -> HUMAN in the loaded game_config.
  if (scenario.disable_ai) {
    const gc = (state.meta.game_config ?? {}) as Dict;
    gc.player1_type = 'HUMAN';
    gc.player2_type = 'HUMAN';
    state.meta.game_config = gc;
  }
  if (scenario.rules_profile !== undefined) state.meta.rules_profile = scenario.rules_profile as never;
  // Main._recreate_unit_visuals: TokenVisual stamps the resolved loadout (port-inventory N17).
  if (data.loadout) stampTokenLoadouts(state, data.loadout);
}

/**
 * GameState.load_from_snapshot's terrain step: a save naming board.terrain_layout has its
 * terrain reloaded from the layout (TerrainManager.load_terrain_layout, which also mirrors it
 * into board.terrain), and the live board.terrain_features is set to that copy; the saved
 * features are not used (loadSave keeps them and notes terrainLayoutReload).
 */
export function reloadTerrainLayout(state: State, data: EngineData): void {
  const board = (state.board ?? {}) as Dict;
  const layout = String(board.terrain_layout ?? '');
  if (layout === '' || !data.terrainLayouts) return;
  const loaded = data.terrainLayouts.load(layout);
  board.terrain = sanitizeForJson(loaded.terrain_features);
  if (loaded.terrain_features.length > 0) board.terrain_features = sanitizeForJson(loaded.terrain_features);
}

/** The engine context ScenarioRunner's game runs with (test seed, hermetic settings: ability-card offers off unless opted in). */
export function scenarioContext(state: State, scenario: Scenario, data: EngineData, logger?: Logger): EngineContext {
  const optIn = ['custodes_abilities', 'sw_abilities', 'sm_abilities_a', 'sm_abilities_b', 'sm_abilities_c'].some((k) => scenario[k] === true);
  const seed = typeof scenario.rng_seed === 'number' && scenario.rng_seed >= 0 ? scenario.rng_seed : null;
  return createEngineContext(data, { initialState: state }, {
    seeds: seed !== null ? new SeedSource({ testModeSeed: seed }) : new SeedSource({ freshSeed: freshSeedSource() }),
    settings: { offersSuppressed: !optIn },
    ...(logger ? { logger } : {}),
  });
}

/** ScenarioRunner._katah_policy_on_phase_changed: clear flags.cus11e_readied on every COMMAND entry unless "martial_katah": true. */
function katahPolicy(state: State, scenario: Scenario): void {
  for (const c of katahPolicyDiffs(state, scenario)) delete (state.units[c.path.split('.')[1]] as Dict).flags.cus11e_readied;
}

/** The katah policy as removal diffs (for a host whose writes must go through a result, e.g. a net Room). */
export function katahPolicyDiffs(state: State, scenario: Scenario): Array<{ op: 'remove'; path: string }> {
  if (scenario.martial_katah) return [];
  if (Number(state.meta.phase) !== 6) return [];
  const out: Array<{ op: 'remove'; path: string }> = [];
  for (const [id, u] of Object.entries(state.units ?? {}) as Array<[string, Dict]>) {
    if (u.flags && Object.prototype.hasOwnProperty.call(u.flags, 'cus11e_readied')) out.push({ op: 'remove', path: `units.${id}.flags.cus11e_readied` });
  }
  return out;
}

/**
 * The game of a scenario on a loaded fixture state: context, host, the saved
 * phase entered (Main._ready from_save), then transition_to_phase.
 */
export function startScenarioGame(state: State, scenario: Scenario, data: EngineData, hostOpts: EngineHostOptions = {}, logger?: Logger): EngineHost {
  prepareLoadedState(state, scenario, data);
  const ctx = scenarioContext(state, scenario, data, logger);
  const host = createEngineHost(ctx, state, hostOpts);
  const enteredCommand = (): void => katahPolicy(state, scenario);
  host.start();
  enteredCommand();
  if (typeof scenario.transition_to_phase === 'number') {
    host.transitionToPhase!(scenario.transition_to_phase);
    enteredCommand();
  }
  return host;
}

// ── pure step checks (Node side of the Playwright runner; unit-tested) ──

export interface StepCheck {
  ok: boolean;
  detail: string;
}

/** ScenarioRunner._values_equal: deep, int/float widen, "true"/"false" strings equal their bools. */
export function same(a: unknown, b: unknown): boolean {
  if (typeof a === 'string' && typeof b === 'boolean') return a === String(b);
  if (typeof a === 'boolean' && typeof b === 'string') return String(a) === b;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null || typeof a !== 'object') return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((x, i) => same(x, (b as unknown[])[i]));
  const ka = Object.keys(a as Dict);
  const kb = Object.keys(b as Dict);
  return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && same((a as Dict)[k], (b as Dict)[k]));
}

/**
 * ScenarioRunner's value comparison for expect_state / expect_action_result:
 * equals | not_equals | contains | not_contains | exists | gt | gte | lt | lte | length.
 */
export function compareValue(actual: unknown, step: Dict): StepCheck {
  const show = (v: unknown): string => JSON.stringify(v) ?? 'undefined';
  if ('equals' in step) return { ok: same(actual, step.equals), detail: `${show(actual)} == ${show(step.equals)}` };
  if ('not_equals' in step) return { ok: !same(actual, step.not_equals), detail: `${show(actual)} != ${show(step.not_equals)}` };
  if ('contains' in step) {
    const ok = Array.isArray(actual) ? actual.some((x) => same(x, step.contains)) : typeof actual === 'string' ? actual.includes(String(step.contains)) : actual !== null && typeof actual === 'object' ? Object.prototype.hasOwnProperty.call(actual, String(step.contains)) : false;
    return { ok, detail: `${show(actual)} contains ${show(step.contains)}` };
  }
  if ('not_contains' in step) {
    const ok = Array.isArray(actual) ? !actual.some((x) => same(x, step.not_contains)) : typeof actual === 'string' ? !actual.includes(String(step.not_contains)) : true;
    return { ok, detail: `${show(actual)} does not contain ${show(step.not_contains)}` };
  }
  if ('exists' in step) return { ok: (actual !== undefined && actual !== null) === Boolean(step.exists), detail: `exists(${show(actual)}) == ${String(step.exists)}` };
  for (const [k, op] of [['gt', (a: number, b: number) => a > b], ['gte', (a: number, b: number) => a >= b], ['lt', (a: number, b: number) => a < b], ['lte', (a: number, b: number) => a <= b]] as const) {
    if (k in step) return { ok: typeof actual === 'number' && op(actual, Number(step[k])), detail: `${show(actual)} ${k} ${show(step[k])}` };
  }
  if ('length' in step) {
    const n = Array.isArray(actual) || typeof actual === 'string' ? actual.length : actual !== null && typeof actual === 'object' ? Object.keys(actual).length : -1;
    return { ok: n === Number(step.length), detail: `length ${n} == ${String(step.length)}` };
  }
  return { ok: actual !== undefined, detail: `${show(actual)} (no comparison given: present)` };
}

/** expect_state over a state copy. */
export function checkState(state: Dict, step: Dict): StepCheck {
  const c = compareValue(godotValue(readPath(state, String(step.path))), step);
  return { ok: c.ok, detail: `${String(step.path)}: ${c.detail}` };
}

/** expect_cp: players.<player>.cp, or its delta from the CP at the start of the scenario (delta_from_start). */
export function checkCp(state: Dict, startCp: Dict, step: Dict): StepCheck {
  const pid = String(Math.trunc(Number(step.player)));
  const cp = godotValue(readPath(state, `players.${pid}.cp`));
  if ('delta_from_start' in step) {
    const delta = Number(cp) - Number(startCp[pid]);
    return { ok: delta === Number(step.delta_from_start), detail: `players.${pid}.cp delta ${delta} == ${String(step.delta_from_start)}` };
  }
  const c = compareValue(cp, step);
  return { ok: c.ok, detail: `players.${pid}.cp: ${c.detail}` };
}

/** An offer matches `match` when every key of `match` equals the offer's (deep). */
export function offerMatches(offer: Dict, match: Dict): boolean {
  return Object.keys(match).every((k) => same(offer[k], match[k]));
}
