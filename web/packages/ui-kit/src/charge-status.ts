// ChargeController's status block (ChargeController.gd:3972-4090; Z2 sweep rows 36 / 39): "Charges: N completed, M
// eligible" (M = the phase's eligible units with a target within 12", _filter_units_with_charge_targets) and the
// FAILED CHARGES list from ChargePhase.failed_charge_attempts — per failure "[CATEGORY] Unit (rolled X")", a bullet per
// categorized error and the rule explanation as the hover text (get_failure_category_tooltip); "No failed charges yet".

import { chargeFailureTooltip, eligibleChargeUnits } from '@w40k/engine/phases/charge';
import { chargeTargetsWithin12 } from '@w40k/engine/rules/charge';
import { Phase } from '@w40k/engine/state';
import { esc, isDict } from './model.ts';
import type { UiModel } from './model.ts';

type Dict = { [k: string]: unknown };

export interface ChargeStatusView {
  completed: number;
  eligible: number;
  failures: Array<{ unitId: string; unit: string; roll: number; category: string; details: Array<{ category: string; detail: string }>; tooltip: string }>;
}

/** ChargeController._get_category_color. */
const CATEGORY_COLOURS: { [k: string]: string } = { INSUFFICIENT_ROLL: '#FF6666', DISTANCE: '#FF9944', ENGAGEMENT: '#FFCC00', NON_TARGET_ER: '#FF44FF', COHERENCY: '#44AAFF', OVERLAP: '#FF4444', BASE_CONTACT: '#44FF44' };
const colour = (c: string): string => CATEGORY_COLOURS[c] ?? '#AAAAAA';

/** The Charge phase's status (null outside it). */
export function chargeStatusView(model: UiModel): ChargeStatusView | null {
  const s = model.state;
  if (Number(s.meta?.phase) !== Phase.CHARGE) return null;
  const l = (isDict(s.phase_state?.charge) ? s.phase_state.charge : {}) as Dict;
  let eligible = 0;
  try {
    const ids = eligibleChargeUnits(model.ctx, s as never);
    eligible = ids.filter((id) => Object.keys(chargeTargetsWithin12(id, s as never)).length > 0).length;
  } catch (e) {
    console.warn('[ui-kit charge] eligible charge units failed:', e);
  }
  const failures = ((Array.isArray(l.failed_charge_attempts) ? l.failed_charge_attempts : []) as Dict[]).map((f) => {
    const details = ((Array.isArray(f.categorized_errors) ? f.categorized_errors : []) as Dict[]).map((c) => ({ category: String(c.category ?? 'UNKNOWN'), detail: String(c.detail ?? '') }));
    const seen = [...new Set(details.map((d) => d.category).filter((c) => c !== ''))];
    return {
      unitId: String(f.unit_id ?? ''),
      unit: String(f.unit_name ?? f.unit_id ?? 'Unknown'),
      roll: Number(f.roll ?? 0),
      category: String(f.primary_category ?? 'UNKNOWN'),
      details,
      tooltip: seen.length > 0 ? seen.map((c) => `[${c}] ${chargeFailureTooltip(c)}`).join('\n\n') : 'Charge failed. Hover for details.',
    };
  });
  return { completed: (Array.isArray(l.completed_charges) ? l.completed_charges : []).length, eligible, failures };
}

export function chargeStatusHtml(v: ChargeStatusView): string {
  const list = v.failures.length
    ? v.failures
        .map((f) => `<li class="uk-charge-fail" data-uk-failed="${esc(f.unitId)}" title="${esc(f.tooltip)}"><div><span style="color:${colour(f.category)}">[${esc(f.category)}]</span> ${esc(f.unit)} (rolled ${f.roll}")</div>${f.details.map((d) => `<div class="uk-tiny"> <span style="color:${colour(d.category)}">•</span> ${esc(d.detail)}</div>`).join('')}</li>`)
        .join('')
    : '<li class="uk-empty">No failed charges yet</li>';
  return `<section class="uk-charge-status"><div class="uk-tiny" data-uk-charge-count>Charges: ${v.completed} completed, ${v.eligible} eligible</div><h4 class="uk-h">Failed charges</h4><ul class="uk-charge-fails">${list}</ul></section>`;
}
