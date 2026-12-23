// The End-Phase button's gate (Godot Main.gd _on_phase_action_pressed +
// _phase_action_needs_confirm :6827, and the dialogs that stand in for the
// plain confirm). This is UI flow, not a rule: which question to ask before the
// phase's own END_* action goes out. The facts it asks about come from engine
// queries (untested battle-shock units, the fight step and its status, active
// secondary missions, the shooting units that shot).
//
//   COMMAND   untested battle-shock units -> BattleShockConfirmationDialog; else the plain confirm
//   DEPLOYMENT                           -> DeploymentSummaryDialog (always, Godot's deployment summary)
//   SHOOTING                             -> ShootingPhaseSummaryDialog (the summary is the confirmation)
//   FIGHT     12.04 Fight step, step over -> EndFightConfirmationDialog; pile-in / consolidate steps: none
//   SCORING   no active secondary missions -> plain confirm; game complete: none
//   MOVEMENT / CHARGE / others            -> plain confirm
//   FORMATIONS / ROLL_OFF / FIRST_TURN_ROLLOFF: none (the action goes straight out)

import type { Action, EngineContext } from '@w40k/engine/core';
import { getUntestedBattleShockUnits } from '@w40k/engine/phases/command';
import { fightEndStatus, fightStep } from '@w40k/engine/phases/fight';
import { getActiveMissions } from '@w40k/engine/missions/secondary';
import { Phase, phaseName } from '@w40k/engine/state';
import { unitLabel } from './model.ts';
import type { Dict, State } from './model.ts';
import type { DecisionRequest } from './prompt.ts';

const word = (phase: number): string => (phaseName(phase) ?? '').toLowerCase().replace(/_/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase());

function confirm(dialog: string, title: string, body: string, end: Action, player: number, yes = 'End phase'): DecisionRequest {
  return {
    key: `end:${dialog}`,
    dialog,
    variant: 'confirm',
    player,
    title,
    body,
    options: [{ id: 'yes', label: yes, tone: 'primary', action: end }],
    decline: { id: 'no', label: 'Keep playing', tone: 'decline', action: { type: '__UI_CANCEL__' } },
  };
}

/**
 * The question to ask before sending `end` (the phase's END_* action), or null
 * to send it straight away. The host shows it with hud.prompt(); "yes" is `end`.
 */
export function endPhaseRequest(ctx: EngineContext, state: State, end: Action): DecisionRequest | null {
  const phase = Number(state.meta?.phase);
  const player = Number(end.player ?? state.meta?.active_player ?? 0);
  switch (phase) {
    case Phase.FORMATIONS:
    case Phase.ROLL_OFF:
    case Phase.FIRST_TURN_ROLLOFF:
      return null;
    case Phase.DEPLOYMENT: {
      const left = Object.values((state.units ?? {}) as Dict).filter((u) => Number((u as Dict).owner) === player && Number((u as Dict).status) === 0).length;
      return confirm('DeploymentSummaryDialog', 'End deployment?', left > 0 ? `${left} unit(s) not deployed yet.` : 'All units are deployed or in reserves.', end, player, 'End deployment');
    }
    case Phase.SHOOTING: {
      const shot = ((state.phase_state?.shooting?.units_that_shot ?? []) as string[]).filter((id) => Number(state.units?.[id]?.owner) === player);
      return confirm('ShootingPhaseSummaryDialog', 'End the Shooting phase?', shot.length ? `Shot: ${shot.map((id) => unitLabel(state, id)).join(', ')}.` : 'No unit has shot this phase.', end, player);
    }
    case Phase.COMMAND: {
      const untested = getUntestedBattleShockUnits(state) as Dict[];
      if (untested.length > 0) {
        return confirm('BattleShockConfirmationDialog', 'Battle-shock tests not taken', `${untested.map((u) => String(u.unit_name ?? u.name ?? unitLabel(state, String(u.unit_id ?? u.id ?? '')))).join(', ')} still need a battle-shock test. End the Command phase anyway?`, end, player);
      }
      return confirm('PhaseEndConfirm', 'End the Command phase?', 'The phase cannot be resumed once ended.', end, player);
    }
    case Phase.FIGHT: {
      if (fightStep(state) !== 'FIGHT') return null; // "Finish pile ins / consolidations": nothing forfeited
      const st = fightEndStatus(ctx, state) as Dict;
      if (st.step_over === false) return null; // units still to select: the phase handler refuses END_FIGHT anyway
      return confirm('EndFightConfirmationDialog', 'End the Fight phase?', 'Every eligible unit has fought or passed.', end, player);
    }
    case Phase.SCORING: {
      if (state.meta?.game_ended === true) return null;
      if (getActiveMissions(state, player).length > 0) return null; // the score / hold dialog asks instead
      return confirm('PhaseEndConfirm', 'End your turn?', 'No secondary mission to score or hold.', end, player, 'End turn');
    }
    default:
      return confirm('PhaseEndConfirm', `End the ${word(phase)} phase?`, 'The phase cannot be resumed once ended.', end, player);
  }
}
