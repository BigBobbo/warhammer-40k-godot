// Ending a phase from the app's e2e drivers, as a player does: the board lists no END_* button under the host's
// HUD (BoardUI hud:false), so the phase ends from @w40k/ui-kit's phase bar End button (Main's phase-action
// button), then Godot's End-Phase gate when it asks (ui-kit endphase.ts: its primary option; "Go Back" when that
// option is off, e.g. ChargeConfirmFirstDialog with no staged move). Returns the End button's label, '' if none.
import type { Page } from 'playwright';

/** The End-Phase gates ui-kit's phase bar raises before its END_* goes (endphase.ts). */
export const END_PHASE_GATES = ['PhaseEndConfirm', 'BattleShockConfirmationDialog', 'ChargeConfirmFirstDialog', 'DeploymentSummaryDialog', 'EndFightConfirmationDialog', 'ShootingPhaseSummaryDialog'];

export async function pressEndPhase(page: Page, scope = ''): Promise<string> {
  const end = page.locator(`${scope} .uk-phase-bar .uk-end:not([disabled])`.trim()).first();
  if (!(await end.count())) return '';
  const label = String((await end.textContent()) ?? '').trim() || 'End phase';
  await end.click({ timeout: 3000 }).catch(() => undefined);
  const gate = page.locator(END_PHASE_GATES.map((d) => `.uk-hud-prompt [data-uk-dialog="${d}"]`).join(', ')).first();
  await gate.waitFor({ state: 'visible', timeout: 1500 }).catch(() => undefined);
  if (!(await gate.count())) return label;
  const yes = gate.locator('.uk-primary[data-uk-action]:not([disabled])').first();
  if (await yes.count()) {
    await yes.click({ timeout: 3000 }).catch(() => undefined);
    return label;
  }
  await gate.locator('.uk-prompt-foot [data-uk-action]').first().click({ timeout: 3000 }).catch(() => undefined);
  return '';
}
