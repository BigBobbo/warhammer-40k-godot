// Static classification of a Godot scenario's steps for the engine (Y3b,
// Phase 7 scenario migration). Each step is one of:
//   engine   — runs against the engine (dispatch_action, expect_state,
//              expect_cp, expect_action_result, expect_phase,
//              expect_phase_property, and execute_script / wait_for_script
//              snippets the GDScript subset can run: only GameState,
//              PhaseManager, GameConstants, RulesEngine, SettingsService,
//              StratagemManager and builtins)
//   neutral  — no game-state effect (wait_*, screenshot): dropped
//   ui_read  — reads the UI only (expect_node_*, expect_token_visible,
//              hover_*, a UI execute_script WITH an expectation whose calls
//              are getters): dropped, listed in the report
//   mapped   — a UI click with a known engine equivalent (see MAPPED_CLICKS)
//   cut      — a UI step that can change the game state (clicks, drags,
//              keys, pad input, UI execute_script without an expectation or
//              calling a mutator): the scenario is converted up to here
// A scenario's converted steps are its prefix up to the first `cut`.

import { assignsNonLocal, BUILTIN_NAMES, freeNames, parseScript, UnsupportedScript } from './gdscript.ts';
import type { ParsedScript } from './gdscript.ts';
import { hasExpectation } from './harness.ts';
import { portableHelperScript } from './helpers.ts';
import type { Scenario, ScenarioStep } from './harness.ts';

export const ENGINE_GLOBALS: ReadonlySet<string> = new Set(['NetworkIntegration', 'GameState', 'PhaseManager', 'GameConstants', 'RulesEngine', 'SettingsService', 'StratagemManager']);
const NEUTRAL = new Set(['wait_seconds', 'wait_frames', 'wait_for_tweens', 'screenshot']);
const ENGINE_ACTS = new Set(['dispatch_action', 'expect_state', 'expect_cp', 'expect_action_result', 'expect_phase', 'expect_phase_property']);
const UI_READ_ACTS = new Set(['expect_node_visible', 'expect_node_property', 'expect_token_visible', 'hover_unit', 'hover_board_at', 'hover_node', 'pixel_diff']);
export const ASSERT_ACTS = new Set(['expect_state', 'expect_cp', 'expect_action_result', 'expect_phase', 'expect_phase_property']);

/**
 * click_if_visible targets with a known engine meaning (the dialog's button
 * handler, read in the Godot source):
 *   StratagemDialog Decline -> Main._on_window_stratagem_declined:
 *     DECLINE_WINDOW_STRATAGEM {player: decider, window_id} when a window waits
 *   SecondaryMissionReviewDialog Done -> CommandController._on_mission_review_completed:
 *     only clears the phase's newly-drawn list (UI bookkeeping): no-op
 *   FireOverwatchDialog Decline: the 10e per-move offer; never shown at 11e: no-op
 */
export const MAPPED_CLICKS: { readonly [node: string]: 'decline_pending_window' | 'noop' } = {
  '/root/StratagemDialog/Content/DeclineButton': 'decline_pending_window',
  '/root/SecondaryMissionReviewDialog/OuterScroll/MainContainer/ButtonRow/DoneButton': 'noop',
  '/root/FireOverwatchDialog/Content/Buttons/DeclineButton': 'noop',
};

/**
 * The generic stratagem window's buttons (Y2): their node names carry the offer they act on.
 *   StratagemDialog .../Card_<sid>/Buttons/Use_<sid>_<uid|none>[_<variant>] -> Main._on_window_stratagem_selected:
 *     USE_WINDOW_STRATAGEM for the pending window (a target with a secondary pick waits for it)
 *   StratagemTargetDialog/Content/Pick_<id>, StratagemChoiceDialog/Content/Choice_<id> -> that secondary pick
 */
export function windowDialogClick(node: string): 'use_window_offer' | 'pick_window_secondary' | null {
  if (/^\/root\/StratagemDialog\/Content\/StratScroll\/StratList\/Card_[^/]+\/Buttons\/Use_[^/]+$/.test(node)) return 'use_window_offer';
  if (/^\/root\/Stratagem(Target|Choice)Dialog\/Content\/(Pick|Choice)_[^/]+$/.test(node)) return 'pick_window_secondary';
  return null;
}

/** Method names that change something when a UI script calls them (a UI script with an expectation is only dropped when it calls none). */
const MUTATOR = /^(_?(select|click|confirm|press|emit|apply|set_|start|begin|end_|toggle|open|close|do_|execute|dispatch|place|move|drag|on_|show|hide|clear|reset|refresh|configure|load|queue|add|remove|use|decline|accept|cancel|commit|undo|_on_|_handle|handle|request|trigger|submit|finish|grab|warp|simulate|call|transition|enter|exit|advance|skip|roll|resolve|assign|perform|choose|pick|route|send|submit|spend|deal|kill|destroy|heal|damage|play|act|take|make|give|grant|spawn|deploy|redeploy|embark|disembark|attach|detach|charge|fight|shoot|fire))/;

export type StepClass = 'engine' | 'neutral' | 'ui_read' | 'mapped' | 'cut';

export interface ClassifiedStep { index: number; cls: StepClass; why?: string; map?: string }

export function classifyStep(s: ScenarioStep): ClassifiedStep & { index: -1 } {
  const r = (cls: StepClass, why?: string, map?: string) => ({ index: -1 as const, cls, why, map });
  if (NEUTRAL.has(s.act)) return r('neutral');
  if (ENGINE_ACTS.has(s.act)) return r('engine');
  if (UI_READ_ACTS.has(s.act)) return r('ui_read', s.act);
  if (s.act === 'click_if_visible' || s.act === 'click_node') {
    const m = MAPPED_CLICKS[String(s.node ?? '')] ?? windowDialogClick(String(s.node ?? ''));
    if (m) return r('mapped', String(s.node), m);
    if (s.act === 'click_node') return r('cut', s.act);
    return r('cut', `click_if_visible ${s.node}`);
  }
  if (s.act === 'execute_script' || s.act === 'wait_for_script') {
    const multiline = s.act === 'wait_for_script' ? true : !!s.multiline;
    let parsed;
    try {
      parsed = parseScript(String(s.script ?? ''), multiline);
    } catch (e) {
      if (e instanceof UnsupportedScript) return scriptUi(s, `GDScript outside the subset: ${e.message}`, null);
      throw e;
    }
    const { names, members } = freeNames(parsed);
    const foreign = [...names].filter((n) => !ENGINE_GLOBALS.has(n) && !BUILTIN_NAMES.has(n));
    if (foreign.length === 0) return r('engine');
    // A ported scenario helper (helpers.ts): load("res://tests/helpers/<x>_scen.gd") with only its game methods.
    if (foreign.every((n) => n === 'load' || n === 'tree')) {
      const h = portableHelperScript(String(s.script ?? ''));
      if (h === 'engine') return r('engine');
      if (h === 'ui_read' && hasExpectation(s)) return { index: -1, cls: 'ui_read', why: 'UI script (helper reads the Game Log / a dialog)' };
    }
    return scriptUi(s, `reaches ${foreign.join(', ')}`, parsed, members);
  }
  return r('cut', s.act);
}

function scriptUi(s: ScenarioStep, why: string, parsed: ParsedScript | null, members: Set<string> = new Set()): ClassifiedStep & { index: -1 } {
  // Unparseable snippets are never trusted to be read-only; nor is a scenario helper script
  // (res://tests/helpers/*.gd) the engine does not run: its setup() etc. write the game.
  const helper = /\bload\(\s*"res:\/\/tests\/helpers\//.test(String(s.script ?? ''));
  const mutates = parsed === null || helper || [...members].some((m) => MUTATOR.test(m)) || assignsNonLocal(parsed);
  if (hasExpectation(s) && !mutates) return { index: -1, cls: 'ui_read', why: `UI script (${why})` };
  return { index: -1, cls: 'cut', why: `UI script (${why})${!hasExpectation(s) ? ', no expectation (side effect)' : parsed === null ? ', not parseable' : ', mutates'}` };
}

export type ScenarioStatus = 'converted' | 'prefix' | 'ui_only' | 'needs_ai' | 'out_of_scope';

export interface ConvertedScenario {
  id: string;
  file: string;
  phase: number | null;
  fixture: string | null;
  status: ScenarioStatus;
  reason?: string;
  /** Index (in the Godot steps) of the first UI step that can change the state. */
  cut?: { index: number; act: string; why: string };
  /** Godot step count / steps kept / engine assertions kept. */
  totalSteps: number;
  keptSteps: number;
  asserts: number;
  dropped: Array<{ index: number; act: string; why: string }>;
  /** The converted steps (each keeps its Godot index as `_i`); `act: decline_pending_window` for mapped clicks. */
  steps: ScenarioStep[];
  /** Scenario-level options the harness needs. */
  options: Pick<Scenario, 'fixture' | 'rng_seed' | 'transition_to_phase' | 'disable_ai' | 'martial_katah'> & { [k: string]: unknown };
}

const OPTION_KEYS = ['fixture', 'rng_seed', 'transition_to_phase', 'disable_ai', 'martial_katah', 'custodes_abilities', 'sw_abilities', 'sm_abilities_a', 'sm_abilities_b', 'sm_abilities_c', 'edition'];

/** What the converter reads from the fixture: its saved phase and the seats meta.game_config makes AI. */
export interface FixtureInfo { phase: number; aiSeats: number[] }

export function convertScenario(sc: Scenario, file: string, fixture: FixtureInfo | null): ConvertedScenario {
  const fixturePhase = fixture === null ? null : fixture.phase;
  const options: ConvertedScenario['options'] = {};
  for (const k of OPTION_KEYS) if (Object.prototype.hasOwnProperty.call(sc, k)) options[k] = sc[k];
  const base = { id: String(sc.id ?? file), file, fixture: sc.fixture ?? null, totalSteps: (sc.steps ?? []).length, options };
  const phase = typeof sc.transition_to_phase === 'number' ? sc.transition_to_phase : fixturePhase;
  const out = (status: ScenarioStatus, extra: Partial<ConvertedScenario>): ConvertedScenario => ({ ...base, phase, status, keptSteps: 0, asserts: 0, dropped: [], steps: [], ...extra });
  if (sc.multiplayer) return out('out_of_scope', { reason: 'multi-peer scenario' });
  if (sc.edition !== undefined && Number(sc.edition) !== 11) return out('out_of_scope', { reason: `edition ${sc.edition} (11e only)` });
  if (!sc.fixture) return out('out_of_scope', { reason: 'no fixture (Main.initialize_default_state game set-up)' });
  if (sc.builder_e2e) return out('out_of_scope', { reason: 'Army Builder browser end-to-end' });
  if (fixturePhase === null) return out('out_of_scope', { reason: `fixture ${sc.fixture} not found / not loadable` });

  const steps: ScenarioStep[] = [];
  const dropped: ConvertedScenario['dropped'] = [];
  let cut: ConvertedScenario['cut'];
  let asserts = 0;
  (sc.steps ?? []).some((s, index) => {
    const c = classifyStep(s);
    switch (c.cls) {
      case 'neutral':
        // Waits are kept: they are the time AIPlayer seats act in (harness.ts); a no-op without them.
        if (s.act !== 'screenshot') steps.push({ ...s, _i: index });
        return false;
      case 'ui_read': dropped.push({ index, act: s.act, why: c.why ?? s.act }); return false;
      case 'mapped':
        if (c.map === 'noop') { dropped.push({ index, act: s.act, why: `${c.why}: no engine effect` }); return false; }
        steps.push({ act: c.map!, _i: index, node: s.node, ...(s.act === 'click_if_visible' ? { optional: true } : {}) });
        return false;
      case 'engine':
        steps.push({ ...s, _i: index });
        if (ASSERT_ACTS.has(s.act) || ((s.act === 'execute_script' || s.act === 'wait_for_script') && (hasExpectation(s) || s.act === 'wait_for_script'))) asserts++;
        return false;
      case 'cut':
        cut = { index, act: s.act, why: c.why ?? s.act };
        return true;
    }
    return false;
  });
  let status: ScenarioStatus = cut === undefined ? 'converted' : asserts > 0 ? 'prefix' : 'ui_only';
  // A live AI seat (the fixture's game_config, not disabled by the scenario): Godot's AIPlayer acts
  // between the steps (scenarios wait for it to play). Run with the AI driver (ai.ts), not counted
  // with the AI-free conversions.
  const live = !sc.disable_ai && fixture!.aiSeats.length > 0;
  if (live && status !== 'ui_only') status = 'needs_ai';
  return out(status, { cut, keptSteps: steps.length, asserts, dropped, steps: status === 'ui_only' ? [] : steps, ...(live ? { reason: `AIPlayer plays seat(s) ${fixture!.aiSeats.join(', ')} during the steps` } : {}) });
}
