// Codex: Adeptus Custodes "end of any phase" window (session Z3; checklist 3.3 site, the
// stratagems themselves are Z4's CustodesCodex11e groups: SUPERHUMAN FOCUS, IMPENETRABLE BASTION).
//
// PhaseManager._on_phase_completed (PhaseManager.gd:440-452): when a battle phase (Command,
// Movement, Shooting, Charge, Fight) completes, single-player / hot-seat only, the outgoing
// phase opens BasePhase.cus11e_open_phase_end_window (BasePhase.gd:631-648); a human decision
// holds the advance and the window's resume (_cus11e_resume_after_phase_end, :650-653)
// completes the phase again. An AI decision is synchronous: the phase then completes at once.
// Once per phase (BasePhase._cus11e_phase_end_done).

import type { ProcessResult } from '../../core/registry.ts';
import { completePhase } from '../../core/phase-machine.ts';
import { Phase } from '../../state/schema.ts';
import { godotDefect } from '../defects.ts';
import { phaseToString } from '../../stratagems/registry.ts';
import { consumeWindowDiffs, openStratagemWindowBothPlayers, windowError } from './queue.ts';
import { base, getPendingStratagemWindowDecider, hasPendingStratagemWindow, setBase } from './state.ts';
import type { Dict, WindowCtx } from './state.ts';

/** The phases whose completion opens the window (PhaseManager.gd:445-446). */
export const PHASE_END_PHASES: readonly number[] = [Phase.COMMAND, Phase.MOVEMENT, Phase.SHOOTING, Phase.CHARGE, Phase.FIGHT];

export const PHASE_END_WINDOW = 'phase_end';
export const PHASE_END_RESUME = '_cus11e_resume_after_phase_end';

/**
 * BasePhase.cus11e_open_phase_end_window: true when a phase_end window now waits for a human
 * (the completion is held). Godot's _cus11e_codex() is CustodesCodex11e only.
 */
export function cus11eOpenPhaseEndWindow(w: WindowCtx): boolean {
  const { ctx, state } = w;
  const phase = Number(state.meta?.phase);
  // GODOT DEFECT Z3-4: PhaseManager._on_phase_completed (:446-448) skips the window online, so SUPERHUMAN FOCUS /
  // IMPENETRABLE BASTION are never offered in a networked game. Fixed: the window opens from the completing action's
  // Tx (setBase / the window queue write through w.tx), so the room's result mirrors it to the other seat.
  if (!PHASE_END_PHASES.includes(phase) || (ctx.seats.networked && godotDefect(ctx, 'Z3-4'))) return false;
  if (base(state)._cus11e_phase_end_done || ctx.edition < 11) return false;
  setBase(w, '_cus11e_phase_end_done', true);
  const env = { ctx, state };
  const has = (p: number): boolean => ctx.codex.anyOf('player_has_window_stratagem', ['CustodesCodex11e'], env, p, PHASE_END_WINDOW);
  if (!(has(1) || has(2))) return false;
  if (hasPendingStratagemWindow(state) || base(state)._window_followup_pending) {
    windowError(w, `phase_end window not opened: window ${String((base(state)._window_pending as Dict).window_id ?? 'followup')} / a follow-up is still pending at the end of the phase`);
    return false;
  }
  const wctx: Dict = { phase: phaseToString(phase) };
  if (openStratagemWindowBothPlayers(w, PHASE_END_WINDOW, wctx, PHASE_END_RESUME)) {
    ctx.logger.info(`End of the ${String(wctx.phase)} phase waits for Player ${getPendingStratagemWindowDecider(state)}'s phase_end stratagem decision`);
    return true;
  }
  const sync = consumeWindowDiffs(w);
  if (sync.length > 0) ctx.logger.info(`phase_end: ${sync.length} stratagem diff(s) applied by an AI decision at the end of the ${String(wctx.phase)} phase`);
  return false;
}

/**
 * BasePhase._cus11e_resume_after_phase_end: the windows are answered, the phase completes
 * (emit_signal("phase_completed"): synchronous, as Fight's fight_phase_end resume).
 */
export function cus11eResumeAfterPhaseEnd(w: WindowCtx): ProcessResult {
  w.ctx.logger.info('phase_end windows answered — ending the phase');
  completePhase(w.ctx, w.state, w.tx);
  return { success: true, changes: [] } as ProcessResult;
}
