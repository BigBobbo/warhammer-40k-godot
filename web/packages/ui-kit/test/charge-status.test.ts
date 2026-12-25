// ChargeController's status block in the HUD (Z2 sweep rows 36 / 39), on cf_g01's charge_reroll scenario (Godot's own
// dice: 4 + 2 = 6" against a target 6.8" away): "Charges: N completed, M eligible", "No failed charges yet"; declining
// the re-roll records the failure and the list shows "[INSUFFICIENT_ROLL] Custodian Guard (rolled 6")" with its detail
// bullet and the rule as the hover text (ChargePhase.get_failure_category_tooltip).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { cloneValue, dispatch } from '@w40k/engine/core';
import type { Action } from '@w40k/engine/core';
import { engineContextFor } from '@w40k/engine/replay';
import { chargeFailureTooltip, eligibleChargeUnits } from '@w40k/engine/phases/charge';
import { chargeTargetsWithin12 } from '@w40k/engine/rules/charge';
import { mountHud } from '../src/hud.ts';
import { chargeStatusView } from '../src/charge-status.ts';
import type { State } from '../src/model.ts';
import { scenarios } from './scenarios.ts';

test('Charge status: counts, "No failed charges yet", then the declined roll\'s failure with Godot\'s texts; hidden outside the Charge phase', () => {
  const all = scenarios();
  const sc = all.scenarios.find((x) => x.id === 'charge_reroll')!;
  const ctx = engineContextFor(all.source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
  const win = new Window({ width: 1440, height: 900 });
  const host = win.document.createElement('div');
  win.document.body.appendChild(host);
  const sent: Action[] = [];
  const state = cloneValue(sc.state) as State;
  const hud = mountHud(host as unknown as HTMLElement, { ctx, state, viewer: sc.viewer, log: [], selectedUnitId: null }, { onAction: (a) => sent.push(a) });
  const block = (): HTMLElement => hud.el.querySelector('.uk-charge-host') as unknown as HTMLElement;
  const l = state.phase_state.charge;
  const eligible = eligibleChargeUnits(ctx, state).filter((id) => Object.keys(chargeTargetsWithin12(id, state)).length > 0).length;
  assert.equal(block().hidden, false);
  assert.equal(block().querySelector('[data-uk-charge-count]')?.textContent, `Charges: ${l.completed_charges.length} completed, ${eligible} eligible`);
  assert.equal(block().querySelector('.uk-charge-fails')?.textContent, 'No failed charges yet');
  // Keep Roll on the HUD's re-roll prompt; the engine records the failure.
  const keep = [...hud.panels.prompt.el.querySelectorAll('[data-uk-action]')].find((b) => /Keep Roll|Decline/.test(b.textContent ?? '')) as unknown as HTMLElement;
  assert.ok(keep, `the re-roll prompt's Keep Roll (${hud.panels.prompt.request()?.dialog})`);
  keep.click();
  assert.equal(sent.length, 1);
  const r = dispatch(ctx, state, sent[0]);
  assert.equal(r.success, true, String(r.error));
  const fail = state.phase_state.charge.failed_charge_attempts[0];
  assert.ok(fail, 'the engine recorded the failed charge');
  hud.update({ ctx, state, viewer: sc.viewer, log: [], selectedUnitId: null });
  const li = block().querySelector(`[data-uk-failed="${fail.unit_id}"]`)!;
  assert.ok(li, 'the failure entry');
  assert.equal(li.querySelector('div')?.textContent, `[${fail.primary_category}] ${fail.unit_name} (rolled ${fail.roll}")`);
  assert.match(li.textContent ?? '', new RegExp(`• ${String(fail.categorized_errors[0].detail).slice(0, 30).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.equal(li.getAttribute('title'), `[${fail.primary_category}] ${chargeFailureTooltip(fail.primary_category)}`);
  // Outside the Charge phase: nothing.
  const later = cloneValue(state) as State;
  later.meta.phase = 0;
  assert.equal(chargeStatusView({ ctx, state: later, viewer: 1, log: [], selectedUnitId: null }), null);
  hud.update({ ctx, state: later, viewer: sc.viewer, log: [], selectedUnitId: null });
  assert.equal(block().hidden, true);
  hud.destroy();
  void win;
});
