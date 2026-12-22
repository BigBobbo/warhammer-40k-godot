// Reason classes and owners for scripts/run-all.ts.

import type { ScenarioReport } from '../src/playwright.ts';
import type { Scenario } from '../src/scenario.ts';

export interface Outcome {
  file: string;
  id: string;
  outcome: 'pass' | 'fail' | 'blocked' | 'unsupported';
  reason: string;
  owner: string;
  step: number;
  act: string;
  detail: string;
}

/** Phase -> the session owning its engine port (web-migration plan sessions). */
const PHASE_OWNER: { [p: number]: string } = {
  0: 'setup (Y2)', 1: 'setup (Y2)', 2: 'setup (Y2)', 3: 'setup (Y2)', 4: 'setup (Y2)', 13: 'setup (Y2)',
  6: 'command (Y2)', 7: 'movement (Y3)', 8: 'shooting (Y4)', 9: 'charge (Y5)', 10: 'fight (Y6)', 11: 'scoring (Y1)',
};

/** Godot-node / input steps: what they drive, for the reason class. */
const UI_ACTS: { [act: string]: string } = {
  click_node: 'Godot UI node click', click_if_visible: 'Godot UI node click', expect_node_visible: 'Godot UI node assert',
  expect_node_property: 'Godot UI node assert', click_item_list: 'Godot UI node click', click_tree_item: 'Godot UI node click',
  hover_node: 'Godot UI node hover', execute_script: 'GDScript snippet', wait_for_script: 'GDScript snippet',
  expect_phase_property: 'phase-instance member', click_unit: 'token click (board input)', hover_unit: 'token hover (board input)',
  click_board_at: 'board pointer input', hover_board_at: 'board pointer input', drag_board: 'board pointer input', mouse_up_board: 'board pointer input',
  expect_token_visible: 'token visual assert', simulate_key: 'keyboard input', simulate_wheel: 'mouse wheel input',
  simulate_joy_button: 'gamepad input', simulate_joy_axis: 'gamepad input', pad_cursor_glide: 'gamepad input', pixel_diff: 'pixel diff vs Godot render',
};

const unportedItem = (text: string): string | null => {
  const m = /unported rule \(([^)]+)\)/.exec(text) ?? /NOT-PORTED \(([^)]+)\)/.exec(text);
  return m ? m[1] : null;
};

export interface ClassifyContext {
  /** Ids listed in 40k/tests/scenarios/_known_failures.txt (fail in Godot too). */
  knownFailures: ReadonlySet<string>;
  /** The scenario's game has an AIPlayer seat (fixture game_config, no disable_ai): the host plays no AI. */
  aiSeats: boolean;
}

export function classify(file: string, sc: Scenario, rep: ScenarioReport | null, setupError: string | null, cx: ClassifyContext = { knownFailures: new Set(), aiSeats: false }): Outcome {
  const id = String(sc.id ?? file);
  const base = { file, id, step: -1, act: '', detail: '' };
  const phaseOwner = PHASE_OWNER[Number(sc.transition_to_phase ?? -1)] ?? 'saved phase (fixture)';
  if (setupError !== null) {
    if (setupError === 'multiplayer') return { ...base, outcome: 'unsupported', reason: 'multiplayer peers (host + client)', owner: 'net (Y1)', detail: setupError };
    if (setupError === 'no fixture') return { ...base, outcome: 'unsupported', reason: 'no fixture (Main default state / builder flow)', owner: 'app shell (Y1)', detail: setupError };
    const item = unportedItem(setupError);
    if (item) return { ...base, outcome: 'blocked', reason: 'UnportedRuleError at set-up', owner: item, detail: setupError };
    if (setupError.startsWith('fixture not found')) return { ...base, outcome: 'unsupported', reason: 'fixture not in the repo', owner: '-', detail: setupError };
    return { ...base, outcome: 'fail', reason: 'set-up error', owner: phaseOwner, detail: setupError };
  }
  const r = rep as ScenarioReport;
  const bad = r.steps.find((s) => s.status !== 'pass');
  if (r.status === 'pass') return { ...base, outcome: 'pass', reason: '', owner: '' };
  const verifyErrors = (r.verify?.errors ?? []).map((e) => e.text).join(' | ');
  const where = bad ? { step: bad.index, act: bad.act, detail: bad.detail } : { step: -1, act: 'verify', detail: verifyErrors };
  // An engine throw inside a dispatch (UnportedRuleError) is logged and fails verify / the next assert.
  const item = unportedItem(`${where.detail} ${verifyErrors}`);
  if (item) return { ...base, ...where, outcome: 'blocked', reason: 'UnportedRuleError', owner: item };
  if (r.status === 'unsupported' && bad) return { ...base, ...where, outcome: 'unsupported', reason: UI_ACTS[bad.act] ?? (bad.act === 'click_if_visible' ? 'Godot UI node click' : bad.act === 'expect_phase_property' ? 'phase-instance member' : `step ${bad.act}`), owner: bad.act === 'execute_script' || bad.act === 'wait_for_script' ? 'GDScript interpreter (Y3b, @w40k/engine/testing/scenarios via C1)' : 'game-test mapping / UI' };
  if (cx.knownFailures.has(id)) return { ...base, ...where, outcome: 'fail', reason: 'fails in Godot too (_known_failures.txt)', owner: 'Godot (parity)' };
  if (cx.aiSeats) return { ...base, ...where, outcome: 'fail', reason: 'needs an AIPlayer seat (the host plays no AI)', owner: 'AI4 driver in the host' };
  if (!bad) return { ...base, ...where, outcome: 'fail', reason: 'engine error line (verify)', owner: phaseOwner };
  if (/threw/.test(bad.detail) || /threw/.test(verifyErrors)) return { ...base, ...where, outcome: 'fail', reason: 'engine threw', owner: phaseOwner };
  if (bad.act === 'expect_action_result') return { ...base, ...where, outcome: 'fail', reason: 'action result differs (expect_action_result)', owner: phaseOwner };
  if (bad.act === 'expect_offered' || bad.act === 'dispatch_offered') return { ...base, ...where, outcome: 'fail', reason: 'offer missing', owner: phaseOwner };
  if (bad.act.startsWith('expect_')) return { ...base, ...where, outcome: 'fail', reason: `state differs (${bad.act})`, owner: phaseOwner };
  return { ...base, ...where, outcome: 'fail', reason: `step failed (${bad.act})`, owner: phaseOwner };
}
