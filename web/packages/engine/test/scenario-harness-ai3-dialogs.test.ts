// The scenario harness's core-rules dialogs (AI3, core-rules batch 7; bundle 9's Scoring / Command dialogs below), each as Godot wires it: Main's RollOffDialog
// (Roll / Re-roll -> ROLL_OFF_DEPLOYMENT / ROLL_OFF_FIRST_TURN; Deploy first / second -> CHOOSE_DEPLOYMENT; Continue ->
// CONFIRM_FIRST_TURN), the HUD's Skip Overwatch toggle (Main._on_stratagem_window_opened drops FIRE OVERWATCH only while
// it is ON), HeroicInterventionDialog's Leap / Fray rows (USE_HEROIC_INTERVENTION {mode}), RapidIngressDialog (Use /
// Decline) and StratagemManager._usage_history (state.stratagem_manager.usage_history).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readFixtureInfo, ScenarioRun } from './support/scenarios/harness.ts';
import type { Scenario, ScenarioStep } from './support/scenarios/harness.ts';
import { classifyStep, convertScenario } from './support/scenarios/classify.ts';

const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));

function play(id: string): ScenarioRun {
  const sc = JSON.parse(readFileSync(SP + id + '.json', 'utf8')) as Scenario & { steps: ScenarioStep[] };
  const c = convertScenario(sc, `${id}.json`, readFixtureInfo(String(sc.fixture)));
  assert.equal(c.cut, undefined, `${id}: no conversion cut`);
  const run = new ScenarioRun({ id: c.id, ...c.options, steps: [] }, null);
  for (const s of c.steps) {
    const o = run.step(s);
    assert.equal(o.status, 'pass', `${id} step ${String(s._i)} ${String(s.act)}: ${o.error ?? ''}`);
  }
  return run;
}

test('classify: the RollOffDialog buttons, Skip Overwatch, Heroic Intervention Leap / Fray and RapidIngressDialog are mapped', () => {
  const act = (node: string): string | undefined => classifyStep({ act: 'click_node', node }).map;
  for (const b of ['RollButton', 'RerollButton', 'DeployFirstButton', 'DeploySecondButton', 'ContinueButton']) assert.equal(act(`/root/Main/RollOffDialog/Content/ButtonBar/${b}`), 'roll_off_dialog');
  assert.equal(act('/root/Main/HUD_Bottom/HBoxContainer/AutoDeclineOverwatch'), 'skip_overwatch_toggle');
  assert.equal(act('/root/HeroicInterventionDialog/Content/UnitScroll/UnitList/Row_U_A/Fray_U_A'), 'use_heroic_intervention');
  assert.equal(act('/root/RapidIngressDialog/Content/UnitScroll/UnitList/Row_U_A/Use_U_A'), 'rapid_ingress_dialog');
  assert.equal(act('/root/RapidIngressDialog/Content/Buttons/DeclineButton'), 'rapid_ingress_dialog');
});

for (const id of ['85b_rolloff_dramatic', '85e_first_turn_rolloff', 'fire_overwatch_decline_11e', 'hi_abort_move_releases_phase', 'rapid_ingress_end_of_movement_11e']) {
  test(`${id}: every converted step passes`, () => {
    play(id);
  });
}

test('classify (bundle 9): CoherencyRemovalDialog, CardActionDialog and GuardSelectionDialog buttons are mapped', () => {
  const act = (node: string): string | undefined => classifyStep({ act: 'click_node', node }).map;
  assert.equal(act('/root/CoherencyRemovalDialog/Content/Row_U_A/Remove_U_A_m1'), 'coherency_removal');
  assert.equal(act('/root/CardActionDialog/Content/Pick_obj_nml_2'), 'card_action_dialog');
  assert.equal(act('/root/CardActionDialog/Content/Actions/SkipCardAction'), 'card_action_dialog');
  assert.equal(act('/root/GuardSelectionDialog/Content/Actions/KeepAutoGuards'), 'guard_selection_dialog');
});

// REMOVE_MODEL_FOR_COHERENCY then END_TURN re-dispatched (_recheck_coherency_removal); RESOLVE_CARD_ACTION /
// SKIP_CARD_ACTION then END_TURN (_recheck_card_action); DISMISS_GUARDS (Keep Auto Guards). (iss042c, the AI seat's
// turn, needs the AI driver: run-all plays it.)
for (const id of ['iss042b_coherency_removal_choice_11e', 'iss064d_triangulate_prompt_11e', 'iss064g_card_action_skip_11e', 'guard_autopicks_closest_units', 'iss065d_guard_prompt_11e']) {
  test(`${id}: every converted step passes`, () => {
    play(id);
  });
}
