// The scenario harness's AllocationGroupOverlay (manual, defender-driven) and FightResolutionDock Fast Roll (Y4):
// ORDER Confirm -> Keep Rolls / a failed die -> Auto-pick -> (the batch sent at _finalize_batch) -> Done, on the
// engine's own allocate-saves steps with the overlay's seeds replayed; DockFastButton continues the activation's
// staged pauses. Each scenario now plays past the overlay / dock step where it was cut, and its Godot expectations
// there (casualties written before Done) hold.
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
  assert.equal(classifyStep(click(`${OVERLAY}PickPanel/PickVBox/PickButtons/ConfirmRemovalButton`)).cls, 'cut');
  assert.notEqual(classifyStep(click('/root/Main/HUD_Right/VBoxContainer/FightScrollContainer/FightPanel/FightResolutionDock/DockFastButton')).cls, 'cut');
});

for (const [id, overlayAt, expectAt] of [
  // the human defender's ranged saves against an AI attacker: Confirm (#7), Keep Rolls, Auto-pick, the Dakkajet dead before Done (#14)
  ['ork11e_flyin_headbutt_ai_attacker_defender_saves', 7, 14],
  // the fight dock's Fast Roll (#26), then the defender's melee saves: Confirm (#30) ... the Gretchin all dead before Done (#37)
  ['ork11e_infested_war_zone_melee_defender_saves', 30, 37],
  // VIGIL UNENDING's defender saves: Confirm (#35, click_if_visible), Done (#37)
  ['cus11e_vigil_unending', 35, 37],
] as const) {
  test(`${id}: plays past the overlay (step ${overlayAt}) and its expectation at ${expectAt}`, () => {
    const c = converted(id);
    assert.ok(c.cut === undefined || c.cut === null || Number((c.cut as { index: number }).index) > expectAt, `cut ${JSON.stringify(c.cut)} after step ${expectAt}`);
    const r = runConverted(c);
    assert.equal(r.outcome, 'pass', `${r.outcome}: ${r.error ?? ''}`);
  });
}
