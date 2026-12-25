// The board's WeaponOrderDialog (a board showing its own prompts; the kit host shows ui-kit's weaponOrderRequest):
// CONFIRM_TARGETS with several weapon types waits for the order -> Start Sequence / Fast Roll All
// (RESOLVE_WEAPON_SEQUENCE fast_roll) / Change Targets (CANCEL_WEAPON_ORDER). cf_g01 #214: the Deffkilla Wartrike Beta.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveSessionFromBundle } from '../src/index.ts';
import * as F from '../src/flows.ts';
import { B, engineTables } from './support/cf-g01.ts';

const U = 'U_DEFFKILLA_WARTRIKE_B';
function confirmed() {
  const s = liveSessionFromBundle(B as never, engineTables() as never, 214, {} as never);
  assert.ok(s.dispatch({ type: 'SELECT_SHOOTER', actor_unit_id: U }).success);
  assert.equal(F.weaponOrderDialog(s.state, (x) => x, (x) => x), null, 'not asked yet');
  const t = F.shootingTargets(s.ctx, s.state, U)[0];
  assert.ok(s.dispatchAll(F.shootingAssignActions(s.ctx, s.state, U, t)).valid);
  assert.ok(s.dispatch({ type: 'CONFIRM_TARGETS' }).success);
  return { s, t };
}

test('rows per weapon type; Fast Roll All resolves every weapon', () => {
  const { s, t } = confirmed();
  const wo = F.weaponOrderDialog(s.state, (x) => `<${x}>`, (x) => x.toUpperCase())!;
  assert.equal(wo.shooter, U);
  assert.equal(wo.rows.length, 3);
  for (const r of wo.rows) assert.match(r.text, new RegExp(`^${r.weaponId.toUpperCase()} \\(x\\d+\\) → <${t}>$`));
  assert.deepEqual(wo.buttons.map((b) => b.label), ['Start Sequence', 'Fast Roll All', 'Change Targets']);
  assert.equal(wo.buttons[1].action.type, 'RESOLVE_WEAPON_SEQUENCE');
  assert.equal((wo.buttons[1].action.payload as { fast_roll: boolean }).fast_roll, true);
  const r = s.dispatch(wo.buttons[1].action);
  assert.ok(r.success, JSON.stringify(r.errors ?? ''));
  assert.equal(F.weaponOrderDialog(s.state, (x) => x, (x) => x), null, 'answered');
});

test('Change Targets goes back to the assignments', () => {
  const { s } = confirmed();
  const wo = F.weaponOrderDialog(s.state, (x) => x, (x) => x)!;
  assert.ok(s.dispatch(wo.buttons[2].action).success);
  assert.equal(F.weaponOrderDialog(s.state, (x) => x, (x) => x), null);
  assert.ok((s.state.phase_state.shooting.pending_assignments as unknown[]).length > 0, 'the assignments are back to edit');
});
