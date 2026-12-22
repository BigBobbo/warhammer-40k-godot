// AI3's MOVEMENT decider (phases/movement.ts decideMovement = AIDecisionMaker
// _decide_movement) as a per-phase plug-in (src/driver/interfaces.ts).
// Coordinator merge glue: AI3 wired decideMovement into decide.ts's switch
// while AI4 replaced that switch with the plug-in registry.

import { Phase } from '@w40k/engine/state';
import type { PhasePlugin } from '../driver/interfaces.ts';
import { decideMovement } from './movement.ts';

export const movementPlugin: PhasePlugin = {
  phase: Phase.MOVEMENT,
  owner: 'AI3',
  decide: (c, snapshot, available, player) => decideMovement(c, snapshot, available, player),
};
