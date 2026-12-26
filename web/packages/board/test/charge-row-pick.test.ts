// Y1's human-game gap (g70, R5 Charge): Battlewagon B charges Custodian Guard B and Blade Champion C, the character
// attached to it, each listed in its own Charge targets row. A row click used to go through the board-tap path, which
// resolves an attached character to its bodyguard: Ctrl-picking the Blade Champion's row toggled Custodian Guard B off
// again (0 targets, Declare disabled). Godot's ChargeController rows are keyed by their own target id.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chargeRowPick } from '../src/flows.ts';

test('chargeRowPick: a plain click picks the row alone; Ctrl toggles that row, never its bodyguard', () => {
  assert.deepEqual(chargeRowPick([], 'U_CUSTODIAN_GUARD_B', false), ['U_CUSTODIAN_GUARD_B']);
  assert.deepEqual(chargeRowPick(['U_CUSTODIAN_GUARD_B'], 'U_BLADE_CHAMPION_C', true), ['U_CUSTODIAN_GUARD_B', 'U_BLADE_CHAMPION_C']);
  assert.deepEqual(chargeRowPick(['U_CUSTODIAN_GUARD_B', 'U_BLADE_CHAMPION_C'], 'U_BLADE_CHAMPION_C', true), ['U_CUSTODIAN_GUARD_B']);
  assert.deepEqual(chargeRowPick(['U_CUSTODIAN_GUARD_B', 'U_BLADE_CHAMPION_C'], 'U_BLADE_CHAMPION_C', false), ['U_BLADE_CHAMPION_C']);
});
