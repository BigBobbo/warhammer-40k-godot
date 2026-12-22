// The engine's real phase registry: one entry per ported phase handler.
// Phase 2 adds handlers here in game order. Setup phases (2.9) and COMMAND (2.11) are in.

import { PhaseRegistry } from '../core/registry.ts';
import { Phase } from '../state/schema.ts';
import type { PhaseHandler } from '../core/registry.ts';
import { SETUP_PHASE_HANDLERS } from '../phases/setup/index.ts';
import { CHARGE_PHASE_HANDLER } from '../phases/charge/index.ts';
import { commandPhase } from '../phases/command/index.ts';
import { movementPhase } from '../phases/movement/index.ts';
import { fightPhase } from '../phases/fight/index.ts';
import { scoringPhase } from '../phases/scoring/index.ts';
import { shootingPhase } from '../phases/shooting/index.ts';

export const PORTED_PHASE_HANDLERS: readonly PhaseHandler[] = [...SETUP_PHASE_HANDLERS, commandPhase, movementPhase, shootingPhase, CHARGE_PHASE_HANDLER, fightPhase, scoringPhase];

/**
 * Phase-ending actions Godot never records: the AI sends them, the phase emits
 * phase_completed inside process_action, so action_taken never fires and the
 * bundle goes straight to the next phase step. The replayer sends them when
 * Godot's next step is that phase change (engine mode). A handler's own
 * PhaseHandler.unrecordedCompletion takes precedence (replayer.ts
 * inferUnrecordedCompletion); this table is for plain ending actions.
 */
export const UNRECORDED_END_ACTIONS: { readonly [phase: number]: string } = {
  [Phase.COMMAND]: 'END_COMMAND',
};

export function engineRegistry(): PhaseRegistry {
  return new PhaseRegistry(PORTED_PHASE_HANDLERS);
}
