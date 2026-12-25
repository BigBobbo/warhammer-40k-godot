// The scenario harness's Game Log (Z1, test/support/scenarios/game-event-log.ts): GameEventLog._format_action over the
// recorded action, add_player_entry for the engine's game_log events, AIPlayer's add_ai_entry for an AI submission and
// its window uses, the engine's combat lines (game_log_entry); the classifier binds the "at least N" waits and count
// reads on it (the log is a subset of Godot's: it can count low, never high).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatGodotLogAction, godotAiSubmissionLines, godotLogLines } from './support/scenarios/game-event-log.ts';
import { classifyStep, eventLogClauses } from './support/scenarios/classify.ts';

const state = { units: { U_A: { meta: { name: 'Deff Dread' }, models: [{ alive: true }, { alive: false }] }, U_B: { meta: { name: 'Custodian Guard' }, models: [] } } };

test('GameEventLog._format_action: filtered, AI description, _log_text first where Godot prefers it, the fallbacks', () => {
  assert.equal(formatGodotLogAction(state, { type: 'SELECT_SHOOTER', player: 1, actor_unit_id: 'U_A', _ai_description: 'x' }), '');
  assert.equal(formatGodotLogAction(state, { type: 'SHOOT', player: 1, actor_unit_id: 'U_A', _ai_description: 'Deff Dread shoots at Custodian Guard', _log_text: 'Deff Dread → Custodian Guard: 2 hits' }), 'P1: Deff Dread → Custodian Guard: 2 hits');
  assert.equal(formatGodotLogAction(state, { type: 'SHOOT', player: 2, actor_unit_id: 'U_A', payload: { assignments: [{ target_unit_id: 'U_B' }] } }), 'P2: Deff Dread shot at Custodian Guard');
  assert.equal(formatGodotLogAction(state, { type: 'DEPLOY_UNIT', player: 1, unit_id: 'U_A' }), 'P1: Deployed Deff Dread (1 model)');
  assert.equal(formatGodotLogAction(state, { type: 'END_MOVEMENT', player: 1, _ai_description: 'ignored' }), 'P1: Ended Movement Phase');
  assert.equal(formatGodotLogAction(state, { type: 'DECLARE_CHARGE', player: 1 }), '');
  assert.equal(formatGodotLogAction(state, { type: 'CONSOLIDATE', player: 1, unit_id: 'U_A', chosen_objective: 'obj_nml_1' }), 'P1: Deff Dread consolidated toward NML 1');
  // A line Godot builds from what the harness does not model is left out (null), never guessed: a reinforcement with no
  // placement type and no reserve_type needs GameState.unit_has_deep_strike (the env's), else no line.
  assert.equal(formatGodotLogAction(state, { type: 'PLACE_REINFORCEMENT', player: 1, unit_id: 'U_A' }), null);
  assert.equal(formatGodotLogAction(state, { type: 'SOMETHING_ELSE', player: 2, _log_text: 'hello' }), 'P2: hello');
});

test('GameEventLog._format_action: reinforcements name the rule used and the whole Attached unit (:301-325)', () => {
  const st = {
    units: {
      U_GUARD: { meta: { name: 'Custodian Guard' }, reserve_type: 'deep_strike', attachment_data: { attached_characters: ['U_BC'] }, models: [{ alive: true }, { alive: true }, { alive: false }] },
      U_BC: { meta: { name: 'Blade Champion' }, models: [{ alive: true }] },
      U_JET: { meta: { name: 'Dakkajet' }, models: [{ alive: true }] },
    },
  };
  assert.equal(formatGodotLogAction(st, { type: 'PLACE_REINFORCEMENT', player: 1, unit_id: 'U_GUARD' }), 'P1: Custodian Guard + Blade Champion arrived from Reserves (Deep Strike) (3 models)');
  assert.equal(formatGodotLogAction(st, { type: 'PLACE_REINFORCEMENT', player: 1, unit_id: 'U_GUARD', placement_type: 'strategic_reserves' }), 'P1: Custodian Guard + Blade Champion arrived from Reserves (Strategic Reserves) (3 models)');
  assert.equal(formatGodotLogAction(st, { type: 'PLACE_REINFORCEMENT', player: 1, unit_id: 'U_JET' }), null);
  assert.equal(formatGodotLogAction(st, { type: 'PLACE_REINFORCEMENT', player: 1, unit_id: 'U_JET' }, { unitHasDeepStrike: () => false }), 'P1: Dakkajet arrived from Reserves (Strategic Reserves) (1 model)');
  assert.equal(formatGodotLogAction(st, { type: 'PLACE_REINFORCEMENT', player: 1, unit_id: 'U_JET' }, { unitHasDeepStrike: () => true }), 'P1: Dakkajet arrived from Reserves (Deep Strike) (1 model)');
  assert.equal(formatGodotLogAction(st, { type: 'PLACE_REINFORCEMENT', player: 2, unit_id: 'U_JET', _ai_description: 'Dakkajet arrives from Deep Strike' }), 'P2: Dakkajet arrives from Deep Strike');
  assert.equal(formatGodotLogAction(st, { type: 'PLACE_RAPID_INGRESS_REINFORCEMENT', player: 2, unit_id: 'U_GUARD' }), 'P2: Custodian Guard + Blade Champion arrived via Rapid Ingress (3 models)');
});

test('GameEventLog._format_action: the default line', () => {
  assert.equal(formatGodotLogAction(state, { type: 'SOMETHING_ELSE', player: 2 }), '');
});

test('a dispatch: the player entries, the AI window use, then the action line; a failed dispatch logs nothing', () => {
  const events = [
    { type: 'ai_window_decision', player: 1, windowId: 'unit_selected_to_shoot', offers: [{ stratagem_id: 's_dh', name: 'Dreadherder' }], decision: { use: true, stratagem_id: 's_dh', target_unit_id: 'U_B', context: { secondary_id: 'U_A' } } },
    { type: 'game_log', player: 1, text: "Dreadherder — Deff Dread's attacks can re-roll hit rolls of 1" },
    { type: 'stratagem_window_closed', player: 1, windowId: 'unit_selected_to_shoot', used: true },
    { type: 'ai_window_decision', player: 2, windowId: 'w', offers: [{ stratagem_id: 'x', name: 'X' }], decision: { use: true, stratagem_id: 'x', target_unit_id: '' } },
    { type: 'stratagem_window_closed', player: 2, windowId: 'w', used: false },
  ];
  assert.deepEqual(godotLogLines(state, { success: true, events, action: { type: 'END_SHOOTING', player: 1 } }), [
    "P1: Dreadherder — Deff Dread's attacks can re-roll hit rolls of 1",
    'P1: AI uses Dreadherder with Custodian Guard at Deff Dread',
    'P1: Ended Shooting Phase',
  ]);
  assert.deepEqual(godotLogLines(state, { success: false, events, action: { type: 'END_SHOOTING', player: 1 } }), []);
  assert.deepEqual(godotAiSubmissionLines({ success: true, action: { type: 'SHOOT', player: 1, _ai_description: 'Deff Dread shoots at Custodian Guard' } }), ['P1: Deff Dread shoots at Custodian Guard']);
  assert.deepEqual(godotAiSubmissionLines({ success: true, action: { type: 'REMAIN_STATIONARY', player: 1, _ai_description: 'x' } }), []);
});

test('classifier: only the "at least N" checks on ScenarioRunner.event_log_count_containing are bound', () => {
  const wait = (script: string, extra: Record<string, unknown> = {}) => ({ act: 'wait_for_script', script, equals: true, timeout_s: 180, ...extra });
  const a = 'return ScenarioRunner.event_log_count_containing("Deff Dread shoots at") >= 1';
  assert.deepEqual(eventLogClauses(wait(a)), { mode: 'all', clauses: [{ needle: 'Deff Dread shoots at', min: 1 }] });
  const both = 'return ScenarioRunner.event_log_count_containing("Used CLOSE-RANGE DAKKA") >= 1 and ScenarioRunner.event_log_count_containing(" → ") >= 2';
  assert.deepEqual(eventLogClauses(wait(both))?.clauses, [{ needle: 'Used CLOSE-RANGE DAKKA', min: 1 }, { needle: ' → ', min: 2 }]);
  assert.equal(classifyStep(wait(a)).map, 'event_log_count');
  // A count read with expect_min >= 1 is bound too (an "at least N" assertion).
  assert.deepEqual(eventLogClauses({ act: 'execute_script', script: 'ScenarioRunner.event_log_count_containing("X")', expect_min: 1 }), { mode: 'count', clauses: [{ needle: 'X', min: 1 }] });
  // Not bound: expect_min 0, an upper bound, "== 0", ">= 0", a false expectation, other code around it.
  assert.equal(eventLogClauses({ act: 'execute_script', script: 'ScenarioRunner.event_log_count_containing("X")', expect_min: 0 }), null);
  assert.equal(eventLogClauses({ act: 'execute_script', script: 'ScenarioRunner.event_log_count_containing("X")', expect_max: 0 }), null);
  assert.equal(eventLogClauses(wait('return ScenarioRunner.event_log_count_containing("X") == 0')), null);
  assert.equal(eventLogClauses(wait('return ScenarioRunner.event_log_count_containing("X") >= 0')), null);
  assert.equal(eventLogClauses(wait(a, { equals: false })), null);
  assert.equal(eventLogClauses(wait(`${a} or true`)), null);
});
