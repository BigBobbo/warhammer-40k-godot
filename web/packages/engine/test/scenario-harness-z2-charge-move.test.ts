// The scenario harness's ChargeController move bindings (Z2): Snap to Contact (_on_auto_path_charge, through the
// snapToContact UI hook — the board's flows port, injected by game-test's run-all) and Confirm Charge Moves
// (_on_confirm_charge_moves: APPLY_CHARGE_MOVE with the 11e targets inferred from the moves, COMPLETE_UNIT_CHARGE
// after charge_resolved). The run with the board's snap is game-test/test/scenario-charge-move.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readFixtureInfo, ScenarioRun } from './support/scenarios/harness.ts';
import type { Scenario, ScenarioStep, ScenarioUiHooks } from './support/scenarios/harness.ts';
import { classifyStep, convertScenario } from './support/scenarios/classify.ts';

const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));
const scenario = (id: string): Scenario & { steps: ScenarioStep[] } => JSON.parse(readFileSync(SP + id + '.json', 'utf8'));
const CR = '/root/Main/HUD_Right/VBoxContainer/ChargeScrollContainer/ChargePanel/ChargeActionButtons/ConfirmRow/';

test('classify: Snap to Contact / Confirm Charge Moves are mapped (charge_panel), not cuts', () => {
  assert.deepEqual([classifyStep({ act: 'click_node', node: `${CR}SnapToContactButton`, emit_pressed: true }).map, classifyStep({ act: 'click_node', node: `${CR}SnapToContactButton`, emit_pressed: true }).args], ['charge_panel', { op: 'snap' }]);
  assert.deepEqual([classifyStep({ act: 'click_node', node: `${CR}ConfirmChargeButton`, emit_pressed: true }).map, classifyStep({ act: 'click_node', node: `${CR}ConfirmChargeButton`, emit_pressed: true }).args], ['charge_panel', { op: 'confirm' }]);
});

/** The Green Tide charge up to the Snap press, with `ui` injected. */
function greenTide(ui: ScenarioUiHooks): { run: ScenarioRun; rest: ScenarioStep[] } {
  const sc = scenario('ork11e_det_green_tide');
  const c = convertScenario(sc, 'ork11e_det_green_tide.json', readFixtureInfo(String(sc.fixture)));
  const run = new ScenarioRun({ id: c.id, ...c.options, steps: [] }, null, ui);
  const at = c.steps.findIndex((s) => s.act === 'charge_panel' && s.op === 'snap');
  assert.ok(at > 0, 'the converted scenario reaches the Snap press');
  for (const s of c.steps.slice(0, at)) {
    const o = run.step(s);
    assert.equal(o.status, 'pass', `step ${String(s._i)} ${String(s.act)}: ${o.error ?? ''}`);
  }
  return { run, rest: c.steps.slice(at) };
}

test('Snap to Contact with no snap model injected is a run-time cut (unsupported), not a failure', () => {
  const { run, rest } = greenTide({});
  assert.equal(run.step(rest[0]).status, 'unsupported');
});

test('Confirm with a move the phase refuses: no COMPLETE, the models go back to move (Snap asks again)', () => {
  const seen: string[] = [];
  // one Kommando walked straight at the nearest Custodian Guard, the rest left behind: the phase refuses the move
  const { run, rest } = greenTide({
    snapToContact: (_ctx, state, unitId) => {
      seen.push(unitId);
      const units = state.units as Record<string, { models: Array<{ id: string; alive?: boolean; base_mm?: number; position: { x: number; y: number } }> }>;
      const pend = (state.phase_state as { charge: { pending_charges: Record<string, { targets: string[] }> } }).charge.pending_charges[unitId];
      const tgt = units[pend.targets[0]].models.filter((m) => m.alive !== false);
      const m = units[unitId].models.filter((x) => x.alive !== false)[0];
      const t = tgt[0];
      return { [m.id]: [[m.position.x, m.position.y], [(m.position.x + t.position.x) / 2, (m.position.y + t.position.y) / 2]] };
    },
  });
  const snap = rest[0];
  const confirm = rest.find((s) => s.act === 'charge_panel' && s.op === 'confirm')!;
  assert.equal(run.step(snap).status, 'pass');
  assert.equal(run.step(confirm).status, 'pass');
  assert.deepEqual(seen, ['U_KOMMANDOS_A']);
  const u = (run.state.units as Record<string, { flags?: Record<string, unknown> }>).U_KOMMANDOS_A;
  assert.notEqual(u.flags?.charged_this_turn, true, 'the refused move was not applied');
  const ch = (run.state.phase_state as { charge: { completed_charges?: string[] } }).charge;
  assert.ok(!(ch.completed_charges ?? []).includes('U_KOMMANDOS_A'), 'no COMPLETE_UNIT_CHARGE');
  assert.equal(run.step(snap).status, 'pass');
  assert.deepEqual(seen, ['U_KOMMANDOS_A', 'U_KOMMANDOS_A'], 'still awaiting movement: Snap is live again');
});
