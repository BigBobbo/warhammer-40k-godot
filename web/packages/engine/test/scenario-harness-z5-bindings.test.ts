// Z5's scenario-harness bindings (Orks / Custodes scenario cuts, block 2): the classifier maps each Godot UI step to
// its harness emulation, and the scenarios they unblock run with no cut (every state-changing step played).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Scenario, ScenarioStep } from './support/scenarios/harness.ts';
import { readFixtureInfo, ScenarioRun } from './support/scenarios/harness.ts';
import { classifyStep, convertScenario } from './support/scenarios/classify.ts';
import { runConverted } from './support/scenarios/run.ts';

const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));
const scenario = (id: string): Scenario & { steps: ScenarioStep[] } => JSON.parse(readFileSync(SP + id + '.json', 'utf8'));
const cls = (id: string, i: number) => classifyStep(scenario(id).steps[i]);

test('phase-end confirm OK by its bare label (End Redeployment) and the PhaseActionButton by "[Enter] <label>"', () => {
  assert.deepEqual(cls('ork11e_enh_kaptins_hat', 16), { index: -1, cls: 'mapped', why: 'click_node "End Redeployment"', map: 'phase_end_text', args: { text: 'End Redeployment' } });
  const c = cls('ork11e_unstable_energies_budget', 8);
  assert.equal(c.map, 'phase_action_text');
  assert.deepEqual(c.args, { text: '[Enter] End Movement Phase' });
});

test('the camera framing scripts are view-only no-ops; the decline-if-decider form through a `ph` local maps to the decline', () => {
  const cam = cls('charge_attached_leader_within_roll_11e', 12);
  assert.equal(cam.cls, 'mapped');
  assert.equal(cam.map, 'noop');
  const d = cls('cus11e_det_lions_of_the_emperor', 24);
  assert.equal(d.map, 'decline_pending_window');
  assert.deepEqual(d.args, { decider: 1, returns: true });
});

test('the press-by-text tree walk takes the phase-end confirm labels as well as the fight step end buttons', () => {
  const c = cls('ork11e_enh_surly_as_a_squiggoth', 217);
  assert.equal(c.map, 'press_step_end_text');
  assert.deepEqual(c.args, { labels: ['End Fight Phase', 'Finish Consolidations'] });
});

test('DiceRollVisual header read and FightResolutionDock modifier rows', () => {
  const t = cls('ork11e_hulking_brutes', 58);
  assert.equal(t.map, 'dice_tray_label');
  assert.deepEqual(t.args, { context: 'to_wound', ends_with: ', -1 to wound)' });
  const m = cls('cus11e_katah_kaptaris_fight_start', 40);
  assert.equal(m.map, 'fight_dock');
  assert.deepEqual(m.args, { op: 'read', read: 'modifiers', contains: 'Kaptaris' });
});

test('helper scripts: H.main() set_meta / get_meta and the codex single_reroll_available are engine steps; MissionManager._check_objective_control is bound', () => {
  for (const i of [32, 34, 37, 38]) assert.equal(cls('cus11e_prime_target', i).cls, 'engine', `cus11e_prime_target step ${i}`);
  assert.equal(cls('ork11e_instinctive_hunters', 36).cls, 'engine');
  // a bare `main` (the Main header local used for something else) is still a UI script
  assert.equal(classifyStep({ act: 'execute_script', multiline: true, script: 'var main = tree.current_scene\nvar H = load("res://tests/helpers/cus11e_c5_scen.gd")\nreturn main.get_node("X") != null' }).cls, 'cut');
});

// (cus11e_katah_kaptaris_fight_start / ork11e_enh_surly_as_a_squiggoth also run whole, but through the AttackAssignmentDialog
// model that game-test's run-all injects (@w40k/board/attack-dialog), not here.)
for (const id of ['cus11e_prime_target', 'ork11e_hulking_brutes', 'ork11e_instinctive_hunters', 'ork11e_unstable_energies_budget']) {
  test(`${id}: converted whole (no static cut) and played with no run-time cut`, () => {
    const sc = scenario(id);
    const c = convertScenario(sc, `sp/${id}.json`, readFixtureInfo(String(sc.fixture)));
    assert.equal(c.status, 'converted', `${id}: ${c.status} ${JSON.stringify((c as { cut?: unknown }).cut ?? null)}`);
    const r = runConverted(c);
    assert.equal(r.outcome, 'pass', `${id}: ${r.outcome} at ${String(r.failedAt)} ${String(r.error ?? '')}`);
    assert.equal(r.runtimeCut, undefined, `${id}: run-time cut ${JSON.stringify(r.runtimeCut)}`);
  });
}

// Block 3: CommandController's battle-shock roll call (BattleShockSequenceDialog).
test('roll call card: ButtonBar clicks and Content reads are mapped', () => {
  const b = cls('ork11e_ab_thatll_learn_ya', 16);
  assert.equal(b.map, 'roll_call_button');
  assert.equal(cls('ork11e_ab_thatll_learn_ya', 18).map, 'roll_call_button');
  assert.deepEqual(cls('ork11e_ab_thatll_learn_ya', 15).args, { read: 'text', path: 'UnitLabel', fn: 'contains', arg: 'Gretchin' });
  assert.deepEqual(cls('battleshock_roll_call_command_reroll', 13).args, { read: 'text', path: 'TargetLabel' });
  assert.deepEqual(cls('ork11e_mob_mentality', 26).args, { read: 'gone' });
  assert.deepEqual(cls('cus11e_det_null_maiden_vigil', 24).args, { read: 'text', path: 'UnitLabel' });
  assert.deepEqual(cls('cus11e_det_null_maiden_vigil', 30).args, { read: 'text', path: 'DiceRow/TotalLabel', fn: 'contains', arg: '(-1)' });
});

// The roll-call rows run whole here: the card's texts are checked against the Godot scenarios' own expectations
// (UnitLabel / ReasonLabel / TargetLabel / VerdictLabel / EffectsLabel / TotalLabel), the BREAKIN' HEADS refresh and the
// reopen after the battle_shock_step_start window included.
for (const id of ['ork11e_ab_thatll_learn_ya', 'ork11e_breakin_heads', 'ork11e_mob_mentality', 'cus11e_det_null_maiden_vigil']) {
  test(`${id}: the roll call plays with no cut`, () => {
    const sc = scenario(id);
    const c = convertScenario(sc, `sp/${id}.json`, readFixtureInfo(String(sc.fixture)));
    assert.equal(c.status, 'converted', `${id}: ${c.status}`);
    const r = runConverted(c);
    assert.equal(r.outcome, 'pass', `${id}: ${r.outcome} at ${String(r.failedAt)} ${String(r.error ?? '')}`);
    assert.equal(r.runtimeCut, undefined, `${id}: run-time cut ${JSON.stringify(r.runtimeCut)}`);
  });
}

// Block 4 (SM / SW): the Space Marines / Space Wolves codex modules as the sm11e_ / sw11e_ scripts load them (directly
// or through a helper's codex() / common() / det()), the m3b helper's mods / charge, EffectPrimitivesData, MissionManager
// model_oc / refresh_objective_control_display, RulesEngine get_unit_fnp / _get_model_effective_invuln /
// has_effect_precision_melee, DebugLogger.get_log_file_path. These rows run whole here; each checks the codex answers
// against the Godot scenario's own expectations.
test('SM / SW helper and module scripts classify as engine steps', () => {
  for (const [id, i] of [['sm11e_umbral_evasion', 27], ['sm11e_relentless_assault', 25], ['sm11e_det_walking_fortress', 19], ['sw11e_eye_of_the_pack', 25], ['sm11e_stand_unyielding', 23], ['sm11e_tactical_dreadnought_fortitude', 39], ['sm11e_for_the_emperor', 17], ['sm11e_det_gauntlet', 43]] as const) {
    assert.equal(cls(id, i).cls, 'engine', `${id} step ${i}`);
  }
});

for (const id of ['sm11e_annihilating_force_linebreaker', 'sm11e_annihilating_force_siege', 'sm11e_armour_of_contempt_devastator_brethren', 'sm11e_det_codex_fire_patterns', 'sm11e_det_gauntlet', 'sm11e_det_stormlance', 'sm11e_det_walking_fortress', 'sm11e_det_wrath_of_the_chapter', 'sm11e_domination_fire', 'sm11e_enh_narthecis_gauntlet', 'sm11e_enh_tactical_insight', 'sm11e_for_the_emperor', 'sm11e_for_the_emperor_opponent', 'sm11e_gene_wrought_might', 'sm11e_headhunter_doctrine', 'sm11e_hurtling_targets', 'sm11e_merciless_veterans', 'sm11e_mercy_is_weakness', 'sm11e_might_of_the_machine_spirit', 'sm11e_purgation_push', 'sm11e_relentless_assault', 'sm11e_relentless_assault_tacticus_attack_force', 'sm11e_stand_unyielding', 'sm11e_storm_and_secure', 'sm11e_storm_of_fire', 'sm11e_umbral_evasion', 'sw11e_ab_command_cards', 'sw11e_ab_wargear_shields', 'sw11e_ar_curse_of_the_wulfen', 'sw11e_ar_transhuman_strategist', 'sw11e_birth_of_a_saga', 'sw11e_enh_howlmaw', 'sw11e_enh_preyslayer', 'sw11e_eye_of_the_pack', 'sm11e_ab_c_movement_cards']) {
  test(`${id}: plays with no cut`, () => {
    const sc = scenario(id);
    const c = convertScenario(sc, `sp/${id}.json`, readFixtureInfo(String(sc.fixture)));
    assert.equal(c.status, 'converted', `${id}: ${c.status}`);
    const r = runConverted(c);
    assert.equal(r.outcome, 'pass', `${id}: ${r.outcome} at ${String(r.failedAt)} ${String(r.error ?? '')}`);
    assert.equal(r.runtimeCut, undefined, `${id}: run-time cut ${JSON.stringify(r.runtimeCut)}`);
  });
}

// Block 5 (SM / SW): the CommandPanel's Combat Doctrines / HOWLING ONSLAUGHT / End Command Phase buttons, MoveTypes
// select_mode, InputDeviceManager (KBM), MovementPhase._validate_confirm_disembark, JSON.stringify / PI / cos / sin, and
// the Tempered in Battle game-log line (CommandPhase.gd:1031).
test('CommandPanel buttons map to their controller actions', () => {
  const CP = '/root/Main/HUD_Right/VBoxContainer/CommandScrollContainer/CommandPanel/';
  const click = (node: string) => classifyStep({ act: 'click_node', node });
  assert.equal(click(`${CP}FactionAbilitiesSection/SW11eDoctrinesBox/SW11eDoctrine_assault`).map, 'sw_doctrine_button');
  assert.equal(click(`${CP}FactionAbilitiesSection/SW11eDoctrinesBox/SW11eDoctrine_skip`).map, 'sw_doctrine_button');
  assert.equal(click(`${CP}FactionAbilitiesSection/SW11eHowlingOnslaughtButton`).map, 'sw_howling_button');
  assert.equal(click(`${CP}EndCommandPhaseButton`).map, 'command_end_button');
  assert.equal(cls('sm11e_det_ironstorm', 28).cls, 'engine');
  assert.equal(cls('sm11e_ab_a_drop_pod', 19).cls, 'engine');
});

for (const id of ['sm11e_ab_a_drop_pod', 'sm11e_ab_a_movement_cards', 'sm11e_det_codex_discipline', 'sm11e_det_ironstorm', 'sm11e_enh_tempered_in_battle']) {
  test(`${id}: plays with no cut`, () => {
    const sc = scenario(id);
    const c = convertScenario(sc, `sp/${id}.json`, readFixtureInfo(String(sc.fixture)));
    assert.equal(c.status, 'converted', `${id}: ${c.status}`);
    const r = runConverted(c);
    assert.equal(r.outcome, 'pass', `${id}: ${r.outcome} at ${String(r.failedAt)} ${String(r.error ?? '')}`);
    assert.equal(r.runtimeCut, undefined, `${id}: run-time cut ${JSON.stringify(r.runtimeCut)}`);
  });
}

// Block 6 (Y2's handed-off rows): RulesEngine.eligible_to_charge, the conditional End Consolidation press, a bare
// "Decline", ShootingController's N (SKIP_UNIT), the Examine Board toggle, Main's disconnect AI takeover; and the engine's
// _window_exempt_action override (ShootingPhase.gd:1449: an ASSIGN_TARGET burst continues while its deferred
// unit_selected_to_shoot window waits).
test('block 6 mappings', () => {
  assert.equal(cls('cus11e_enh_unstoppable_destroyer', 19).map, 'end_consolidation_if');
  assert.deepEqual(cls('cus11e_enh_unstoppable_destroyer', 19).args, { player: 2, returns: true });
  assert.equal(cls('ork11e_det_brute_bosses', 46).map, 'decline_text');
  assert.equal(cls('ork11e_deferred_window_panel_refresh', 33).map, 'key_shoot_skip');
  assert.equal(cls('ork11e_flyin_headbutt_ai_attacker_defender_saves', 24).map, 'examine_board_toggle');
  assert.equal(cls('ork11e_ai_takeover_pending_window', 26).map, 'ai_takeover');
  assert.equal(cls('cus11e_ab_mobile_hunter', 67).cls, 'engine');
  const conv = convertScenario(scenario('ork11e_ai_takeover_pending_window'), 'sp/ork11e_ai_takeover_pending_window.json', readFixtureInfo(String(scenario('ork11e_ai_takeover_pending_window').fixture)));
  assert.equal(conv.status, 'needs_ai', 'the takeover gives a seat to the AI');
});

for (const id of ['cus11e_ab_mobile_hunter', 'ork11e_deferred_window_panel_refresh', 'ork11e_flyin_headbutt_ai_attacker_defender_saves', 'ork11e_grab_it']) {
  test(`${id}: plays with no cut`, () => {
    const sc = scenario(id);
    const c = convertScenario(sc, `sp/${id}.json`, readFixtureInfo(String(sc.fixture)));
    assert.equal(c.status, 'converted', `${id}: ${c.status}`);
    const r = runConverted(c);
    assert.equal(r.outcome, 'pass', `${id}: ${r.outcome} at ${String(r.failedAt)} ${String(r.error ?? '')}`);
    assert.equal(r.runtimeCut, undefined, `${id}: run-time cut ${JSON.stringify(r.runtimeCut)}`);
  });
}

// Block 7 (Z5's Orks rows): Main._on_stratagem_panel_use_requested called by a script, ShootingController's
// Shoot All Remaining (plan, confirmation, the 0.3 s SHOOT queue that waits on windows and follow-ups), and a
// StratagemDialog Use button a script renamed.
test('block 7 mappings', () => {
  assert.equal(cls('ork11e_grab_it_last_shooter', 44).map, 's_panel_use_direct');
  const id = 'ork11e_auto_shoot_grab_it';
  assert.deepEqual([6, 20, 21].map((i) => cls(id, i).args), [{ read: 'plan_size' }, { read: 'in_progress' }, { read: 'queue_size' }]);
  assert.equal(cls(id, 7).map, 'shoot_all_remaining');
  assert.equal(cls(id, 9).map, 'shoot_all_confirm_name');
  assert.equal(cls(id, 11).map, 'shoot_all_ok');
  assert.deepEqual(cls(id, 15).args, { sid: 'faction_ork_wreckas_grab_it', alias: 'UseGrabItFirst' });
  assert.equal(cls(id, 17).map, 'use_window_offer');
});

test('ork11e_auto_shoot_grab_it: plays with no cut (the queue waits through the GRAB IT move, then resumes)', () => {
  const id = 'ork11e_auto_shoot_grab_it';
  const sc = scenario(id);
  const c = convertScenario(sc, `sp/${id}.json`, readFixtureInfo(String(sc.fixture)));
  assert.equal(c.status, 'converted');
  const r = runConverted(c);
  assert.equal(r.outcome, 'pass', `${r.outcome} at ${String(r.failedAt)} ${String(r.error ?? '')}`);
  assert.equal(r.runtimeCut, undefined, `run-time cut ${JSON.stringify(r.runtimeCut)}`);
});

test('Shoot All: the OK button is not found until a script names the shown confirmation', () => {
  const id = 'ork11e_auto_shoot_grab_it';
  const sc = scenario(id);
  const steps = sc.steps.filter((_, i) => i !== 9); // no naming script
  const c = convertScenario({ ...sc, steps }, `sp/${id}.json`, readFixtureInfo(String(sc.fixture)));
  const r = runConverted(c);
  assert.equal(r.outcome, 'fail');
  assert.match(String(r.error ?? ''), /ShootAllOk/);
});

test('Unstoppable Destroyer ConsolidateDialog: mode picker reads, Objective pick, Confirm sends chosen_mode / chosen_objective', () => {
  const id = 'cus11e_enh_unstoppable_destroyer';
  assert.deepEqual([27, 28, 29, 33, 34].map((i) => cls(id, i).args?.read), ['mode_label_begins', 'mode_items', 'context_mode', 'context_mode', 'base_cap']);
  assert.deepEqual(cls(id, 31).args, { index: 2 });
  const sc = scenario(id);
  const c = convertScenario(sc, `sp/${id}.json`, readFixtureInfo(String(sc.fixture)));
  assert.equal(c.status, 'converted');
  const run = new ScenarioRun({ id: c.id, ...c.options, steps: [] }, null);
  const logger = run.ctx.logger as unknown as { info: (m: unknown) => void };
  const info = logger.info.bind(logger);
  const lines: string[] = [];
  logger.info = (m: unknown) => { lines.push(String(typeof m === 'function' ? (m as () => string)() : m)); info(m); };
  for (const st of c.steps) assert.equal(run.step(st).status, 'pass', `step ${String(st._i)} ${st.act}`);
  // Objective mode's chosen_objective rode the CONSOLIDATE (FightPhase logs the marker it consolidates toward).
  assert.ok(lines.some((l) => /U_BLADE_CHAMPION_A consolidates toward \S+/.test(l)), 'CONSOLIDATE carried the chosen objective');
});
