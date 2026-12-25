// The Fight phase's side of the codex modules that take FightPhase itself as
// `phase` (Godot passes the node): Space Marines WIND-SWIFT EVASION
// (SMCodexAMovement.fight_move_*, session Z5) — FightPhase.gd:55-70 (the
// sm11e_fight_move member and the move panel), :564 (validate gate), :643
// (process), :5557 (window follow-up) — and the Ork follow-ups
// (_ork11e_embark_followup_diffs / _ork11e_strategic_reserves_followup_diffs,
// bodies in src/codex/orks/phases/fight.ts, session Z1).

import type { Change } from '../../core/diff.ts';
import { gameLogEntry } from '../../core/game-log.ts';
import { finishWindowFollowup, windowError } from '../../engine/windows/queue.ts';
import type { WindowCtx } from '../../engine/windows/state.ts';
import { orkFightPhase as orkFight } from '../../codex/orks/phases/index.ts';
import { unported } from '../unported.ts';
import { createResult } from './flow.ts';
import type { FightRt, Dict } from './runtime.ts';
import { get } from './runtime.ts';

/**
 * What SMCodexAMovement's fight_move_* hooks need from FightPhase (the
 * structural twin of codex/space_marines' SmFightMovePhase). Every GameState
 * write is visible in the live state at once, as PhaseManager.apply_state_changes.
 */
export interface FightMovePhase {
  logPhaseMessage(msg: string): void;
  isAiWindowDecider(player: number): boolean;
  applySyncDiffs(diffs: Change[]): void;
  applyPhaseState(diffs: Change[]): void;
  createResult(success: boolean, diffs: Change[], error?: string, extra?: Dict): Dict;
  finishWindowFollowup(diffs: Change[]): Dict;
  emitSignal?(name: string, payload: Dict): void;
}

/** FightPhase as the `phase` argument of the fight_move_* hooks, over a working copy. */
export function fightMovePhase(rt: FightRt): FightMovePhase {
  return {
    logPhaseMessage: (msg) => rt.log(msg),
    // BasePhase._is_ai_window_decider: the AI owns that seat.
    isAiWindowDecider: (player) => rt.ctx.seats.isAi(player),
    applySyncDiffs(diffs) {
      if (diffs.length === 0) return;
      const w = rt.w; // flushes the working copy
      w.tx.apply('window', diffs);
      w.run.syncDiffs.push(...diffs);
      rt.reload();
    },
    applyPhaseState(diffs) {
      if (diffs.length === 0) return;
      rt.flush();
      rt.apply(diffs);
      rt.reload();
    },
    createResult: (success, diffs, error = '', extra = {}) => createResult(success, diffs, error, extra) as Dict,
    finishWindowFollowup(diffs) {
      const r = finishWindowFollowup(rt.w, diffs);
      rt.reload();
      return r as Dict;
    },
    emitSignal: (name, payload) => rt.tx.emit({ type: 'phase_signal', name, data: payload }),
  };
}

const SM_MOVE = '3 Codex: Space Marines (Z5)';

/** FightPhase.validate_action's first gate (SMCodexAMovement.fight_move_gate): {} = not the move's business. */
export function fightMoveGate(rt: FightRt, action: Dict): Dict {
  if (rt.ctx.codex.has('fight_move_gate')) return (rt.ctx.codex.first('fight_move_gate', rt.env, fightMovePhase(rt), action) ?? {}) as Dict;
  // Without the module no move can be in progress (sm11e_fight_move stays {}).
  const t = String(get(action, 'type', ''));
  if (t.startsWith('ORK11E_REACTIVE_MOVE_')) return { valid: false, errors: ['No move is in progress'] };
  return {};
}

/** _process_fight_action for ORK11E_REACTIVE_MOVE_* (SMCodexAMovement.fight_move_action). */
export function fightMoveAction(rt: FightRt, action: Dict): Dict {
  if (!rt.ctx.codex.has('fight_move_action')) return unported(SM_MOVE, 'SMCodexAMovement.fight_move_action', String(get(action, 'type', '')));
  return (rt.ctx.codex.first('fight_move_action', rt.env, fightMovePhase(rt), action) ?? {}) as Dict;
}

/**
 * FightPhase._execute_window_followup for the Fight phase's own follow-up
 * types; null = not one of them (the generic executor runs).
 */
export function executeFightFollowup(rt: FightRt, w: WindowCtx, player: number, windowId: string, followup: Dict): boolean | null {
  let diffs: Change[] = [];
  switch (String(get(followup, 'type', ''))) {
    case 'embark': {
      // source: the stratagem's name for the log (KEEP IT RUNNIN'; Codex: Space Marines DUTY IS NEVER DONE).
      const r = orkFight.embarkFollowupDiffs(rt.env, String(get(followup, 'unit_id', '')), String(get(followup, 'transport_id', '')), String(get(followup, 'source', "KEEP IT RUNNIN'")));
      if (r.error !== undefined) windowError(w, r.error);
      if (r.log !== undefined) {
        rt.log(r.log);
        gameLogEntry(rt.ctx, 'combat_result', `  ${r.log}`); // FightPhase.gd:5598 / :5628 gel.add_combat_result("  " + msg)
      }
      diffs = r.diffs;
      break;
    }
    // Codex: Space Marines (11e) WIND-SWIFT EVASION: a normal / fall-back move at the end of the phase.
    case 'sm11e_fight_move':
      if (!rt.ctx.codex.has('fight_move_start')) return unported(SM_MOVE, 'SMCodexAMovement.fight_move_start', windowId);
      return rt.ctx.codex.any('fight_move_start', rt.env, fightMovePhase(rt), player, followup);
    case 'strategic_reserves': {
      // source: the stratagem's name for the log (INSTINCTIVE HUNTERS; Space Wolves CO-ORDINATED STRIKE).
      const r = orkFight.strategicReservesFollowupDiffs(rt.env, String(get(followup, 'unit_id', '')), String(get(followup, 'source', 'INSTINCTIVE HUNTERS')));
      if (r.error !== undefined) windowError(w, r.error);
      if (r.log !== undefined) {
        rt.log(r.log);
        gameLogEntry(rt.ctx, 'combat_result', `  ${r.log}`); // FightPhase.gd:5598 / :5628 gel.add_combat_result("  " + msg)
      }
      diffs = r.diffs;
      break;
    }
    default:
      return null;
  }
  if (diffs.length > 0) fightMovePhase(rt).applySyncDiffs(diffs);
  return false;
}
