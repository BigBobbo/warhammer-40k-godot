// The scenario harness's Snap to Contact + Confirm Charge Moves (Z2) with the board's snap (flows snapToContact, the
// ChargeController._on_auto_path_charge port) injected as run-all does: the charge scenarios that stopped at the
// Snap button play through the Confirm and their charged_this_turn check. ork11e_det_taktikal_brigade is the one the
// board's snap used to round into an overlap the phase refused (board test/snap-contact.test.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { convertScenario, readFixtureInfo, ScenarioRun } from '@w40k/engine/testing/scenarios';
import type { Scenario } from '@w40k/engine/testing/scenarios';
import { snapToContact } from '@w40k/board/flows';
import { groupDragPreview } from '@w40k/board/move-preview';

const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));

for (const [id, unit] of [['ork11e_det_green_tide', 'U_KOMMANDOS_A'], ['ork11e_det_kult_of_speed', 'U_WARBIKERS_A'], ['ork11e_det_taktikal_brigade', 'U_BOYZ_B']] as const) {
  test(`${id}: Snap to Contact + Confirm Charge Moves charge ${unit} (COMPLETE_UNIT_CHARGE after charge_resolved)`, () => {
    const sc = JSON.parse(readFileSync(SP + id + '.json', 'utf8')) as Scenario;
    const c = convertScenario(sc as never, `${id}.json`, readFixtureInfo(String(sc.fixture)));
    const run = new ScenarioRun({ id: c.id, ...c.options, steps: [] } as Scenario, null, {
      snapToContact: (ctx, state, unitId) => (snapToContact(ctx, state as never, unitId).actions?.[0]?.payload as { per_model_paths?: Record<string, unknown> } | undefined)?.per_model_paths ?? null,
      groupDragClamp: (state, unitId, members, dx, dy) => {
        const p = groupDragPreview(state as never, unitId, members, dx, dy, true);
        return { dx: p.dx, dy: p.dy };
      },
    });
    const confirm = c.steps.findIndex((s) => s.act === 'charge_panel' && s.op === 'confirm');
    assert.ok(confirm > 0, 'the converted scenario reaches Confirm Charge Moves');
    const check = c.steps.findIndex((s, i) => i > confirm && s.act === 'expect_state' && String(s.path) === `units.${unit}.flags.charged_this_turn`);
    assert.ok(check > confirm, 'and its charged_this_turn check');
    for (const s of c.steps.slice(0, check + 1)) {
      const o = run.step(s);
      assert.equal(o.status, 'pass', `step ${String(s._i)} ${String(s.act)}: ${o.error ?? ''}`);
    }
    const ch = (run.state.phase_state as { charge: { completed_charges?: string[] } }).charge;
    assert.ok((ch.completed_charges ?? []).includes(unit), 'COMPLETE_UNIT_CHARGE followed charge_resolved');
  });
}
