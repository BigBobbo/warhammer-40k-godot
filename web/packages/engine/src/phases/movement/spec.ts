// The Movement phase's stratagem-window hooks (BasePhase virtuals Godot's
// MovementPhase overrides): resume methods by Godot name, and the follow-up
// executor (_execute_window_followup).

import type { Action, ProcessResult } from '../../core/registry.ts';
import type { WindowCtx, WindowPhaseSpec } from '../../engine/windows/state.ts';
import { str as gdStr } from '../../compat/format.ts';
import { Phase } from '../../state/schema.ts';
import { unported } from '../unported.ts';
import { fromWindow, result } from './context.ts';
import type { Dict } from './local.ts';
import { resumeAfterEnemyEndedMove, resumeAfterSelectedToMove, resumeAfterUnitEndedNormalMove, CODEX_ORKS } from './moves.ts';
import { processBeginAdvanceAfterWindows } from './advance.ts';
import { resolveSnapShootingFollowup, resumeAfterMovementPhaseEnd } from './end.ts';
import { resumeAfterIngressWindow, sm11eResumeAfterDropPodWindow } from './reserves.ts';
import { cus11eFollowupReactiveCharge, cus11eFollowupShoot } from './custodes.ts';
import { beginReactiveNormalMove } from './reactive-normal.ts';
import { beginAssaultDisembark } from './assault-disembark.ts';

export const MOVEMENT_WINDOW_SPEC: WindowPhaseSpec = {
  phaseType: Phase.MOVEMENT,
  resume: {
    _resume_after_selected_to_move: (w: WindowCtx, rctx: Dict): ProcessResult =>
      resumeAfterSelectedToMove(fromWindow(w), rctx, {
        advance: processBeginAdvanceAfterWindows,
        disembark: (_m, a: Action) => unported('2.12 transports (disembark after windows)', 'MovementPhase._process_disembark_unit_after_windows', gdStr(a.actor_unit_id ?? '')),
      }),
    _resume_after_unit_ended_normal_move: (w: WindowCtx, rctx: Dict): ProcessResult => resumeAfterUnitEndedNormalMove(fromWindow(w), rctx),
    _resume_after_enemy_ended_move: (w: WindowCtx, rctx: Dict): ProcessResult => resumeAfterEnemyEndedMove(fromWindow(w), rctx),
    _resume_after_movement_phase_start: (): ProcessResult => result(true, []),
    _resume_after_movement_phase_end: (w: WindowCtx): ProcessResult => resumeAfterMovementPhaseEnd(fromWindow(w)),
    _cus11e_resume_after_ingress_window: (w: WindowCtx, rctx: Dict): ProcessResult => resumeAfterIngressWindow(fromWindow(w), rctx),
    _sm11e_resume_after_drop_pod_window: (w: WindowCtx, rctx: Dict): ProcessResult => sm11eResumeAfterDropPodWindow(fromWindow(w), rctx),
  },
  /** MovementPhase._execute_window_followup. */
  executeFollowup(w: WindowCtx, player: number, windowId: string, followup: Dict): boolean {
    switch (gdStr(followup.type ?? '')) {
      case 'snap_shooting':
        return resolveSnapShootingFollowup(fromWindow(w), player, followup);
      case 'reactive_normal_move':
        return beginReactiveNormalMove(fromWindow(w), player, followup);
      case 'assault_disembark':
        // READIED BRAWLERS (Codex: Orks 11e): ./assault-disembark.ts (Z1).
        return beginAssaultDisembark(fromWindow(w), player, followup);
      // Codex: Adeptus Custodes (CustodesCodex11e.gd) — resolved at once (./custodes.ts, Z4).
      case 'cus11e_reactive_charge':
        cus11eFollowupReactiveCharge(fromWindow(w), player, followup);
        return false;
      case 'cus11e_shoot':
        cus11eFollowupShoot(fromWindow(w), player, followup);
        return false;
    }
    w.ctx.logger.error(`[StratagemWindow] unsupported followup '${gdStr(followup.type ?? '?')}' from window ${windowId} (P${player}) in phase ${Phase.MOVEMENT} — no executor; effect skipped`);
    return false;
  },
};
