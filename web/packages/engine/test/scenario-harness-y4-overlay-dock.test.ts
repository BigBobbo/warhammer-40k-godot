// The scenario harness's shooting bindings (Y4):
//   * AllocationGroupOverlay, manual (defender-driven): ORDER Confirm -> Keep Rolls / a failed die -> Auto-pick ->
//     the casualties written at _finalize_batch -> Done (the board put back, the engine's ONE ALLOCATE_SAVES with the
//     overlay's seeds replayed: windows open only then);
//   * ShootingResolutionDock DockFastButton / "Fast Roll ⏩" / "Fast Roll All ⏩" and the primary button by its label;
//   * ShootingPanel ConfirmTargetsButton (CONFIRM_TARGETS while the controller holds assignments), also by its
//     "Confirm (N weapons…)" label; ActionOnlyButton -> ActionChoiceDialog Pick_<unit>_<action> (START_ACTION);
//   * ShootingPhase's deferred _auto_continue_next_weapon (a Fast Roll All's result.continuation).
// Each scenario now plays complete (or past the step where it was cut), its Godot expectations holding. (The
// FightResolutionDock Fast Roll: DockFastButton continues the activation's staged pauses.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { classifyStep, convertScenario } from './support/scenarios/classify.ts';
import { readFixtureInfo } from './support/scenarios/harness.ts';
import type { Scenario, ScenarioStep } from './support/scenarios/harness.ts';
import { runConverted } from './support/scenarios/run.ts';

const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));
const scenario = (id: string): Scenario & { steps: ScenarioStep[] } => JSON.parse(readFileSync(SP + id + '.json', 'utf8'));
const converted = (id: string) => {
  const sc = scenario(id);
  return convertScenario(sc, `${id}.json`, sc.fixture ? readFixtureInfo(sc.fixture) : null);
};
const OVERLAY = '/root/Main/AllocationGroupOverlay/';

test('the overlay\'s manual buttons are mapped; ConfirmRemovalButton (board picks) stays a cut', () => {
  const click = (node: string): ScenarioStep => ({ act: 'click_node', node });
  assert.notEqual(classifyStep(click(`${OVERLAY}Center/Panel/Row/DecisionCol/ConfirmButton`)).cls, 'cut');
  assert.notEqual(classifyStep(click(`${OVERLAY}Center/Panel/Row/DecisionCol/RerollPanel/KeepRollsButton`)).cls, 'cut');
  assert.notEqual(classifyStep(click(`${OVERLAY}Center/Panel/Row/DecisionCol/RerollPanel/DiceChips/Die2`)).cls, 'cut');
  assert.notEqual(classifyStep(click(`${OVERLAY}PickPanel/PickVBox/PickButtons/AutoPickButton`)).cls, 'cut');
  assert.notEqual(classifyStep(click(`${OVERLAY}PickPanel/PickVBox/PickButtons/ConfirmRemovalButton`)).cls, 'cut');
  assert.notEqual(classifyStep(click('/root/Main/HUD_Right/VBoxContainer/ShootingScrollContainer/ShootingPanel/ResolutionDock/DockFastButton')).cls, 'cut');
  assert.notEqual(classifyStep(click('/root/Main/HUD_Right/VBoxContainer/ShootingScrollContainer/ShootingPanel/DeclarationBox/TargetButtonRow/ConfirmTargetsButton')).cls, 'cut');
  assert.notEqual(classifyStep(click('/root/Main/HUD_Right/VBoxContainer/FightScrollContainer/FightPanel/FightResolutionDock/DockFastButton')).cls, 'cut');
  for (const text of ['Confirm (1 weapons)', 'Confirm (4 weapons, 2 unassigned)']) assert.notEqual(classifyStep({ act: 'click_node', button_text: text }).cls, 'cut', text);
  assert.notEqual(classifyStep(click('/root/Main/HUD_Right/VBoxContainer/ShootingScrollContainer/ShootingPanel/DeclarationBox/ActionOnlyButton')).cls, 'cut');
  assert.notEqual(classifyStep(click('/root/ActionChoiceDialog/Content/Pick_U_GRETCHIN_D_hold_position')).cls, 'cut');
  for (const text of ['Fast Roll ⏩', 'Fast Roll All ⏩', 'Next Weapon ▶', 'Complete Shooting']) assert.notEqual(classifyStep({ act: 'click_node', button_text: text }).cls, 'cut', text);
});

for (const [id, overlayAt, expectAt] of [
  // the human defender's ranged saves against an AI attacker: Confirm (#7), Keep Rolls, Auto-pick, the Dakkajet dead before Done (#14)
  ['ork11e_flyin_headbutt_ai_attacker_defender_saves', 7, 14],
  // the fight dock's Fast Roll (#26), then the defender's melee saves: Confirm (#30) ... the Gretchin all dead before Done (#37)
  ['ork11e_infested_war_zone_melee_defender_saves', 30, 37],
  // VIGIL UNENDING's defender saves: Confirm (#35, click_if_visible), Done (#37)
  ['cus11e_vigil_unending', 35, 37],
  // Confirm Targets (#13), DockFastButton (#17), the overlay; FLYIN' HEADBUTT's window not open before Done (#29)
  ['ork11e_flyin_headbutt_defender_saves', 13, 29],
  // "Fast Roll ⏩" by text (#52), ... "Next Weapon ▶" (#71)
  ['ork11e_grot_shields', 52, 71],
  // Confirm Targets (#40), DockFastButton (#44)
  ['ork11e_close_range_dakka', 40, 44],
  // ActionOnlyButton (#44) -> ActionChoiceDialog Pick_U_GRETCHIN_D_hold_position (#48): the advanced Gretchin start the action (#50)
  ['ork11e_det_runt_swarm', 44, 50],
  // "Confirm (1 weapons)" (#9) / "Confirm (4 weapons)" (#11) by label
  ['ork11e_enh_da_krunch', 9, 12],
  ['ork11e_enh_targetin_squigs', 11, 14],
  // Fast Roll All, then the deferred _auto_continue_next_weapon: weapon 2 (the loaned Tankbustas guns) resolves (#53-58)
  ['ork11e_drive_by_bustin', 43, 58],
] as const) {
  test(`${id}: plays past the overlay (step ${overlayAt}) and its expectation at ${expectAt}`, () => {
    const c = converted(id);
    assert.ok(c.cut === undefined || c.cut === null || Number((c.cut as { index: number }).index) > expectAt, `cut ${JSON.stringify(c.cut)} after step ${expectAt}`);
    const r = runConverted(c);
    assert.equal(r.outcome, 'pass', `${r.outcome}: ${r.error ?? ''}`);
  });
}
