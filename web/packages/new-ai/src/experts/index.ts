import { chargeExpert } from './charge.ts';
import { commandExpert } from './command.ts';
import { fightExpert } from './fight.ts';
import { movementExpert } from './movement.ts';
import { setupExpert } from './setup.ts';
import { shootingExpert } from './shooting.ts';
import type { ExpertTeam } from './types.ts';

export type { Expert, ExpertTeam, Look, Option, Outcome } from './types.ts';
export { chargeExpert, commandExpert, fightExpert, movementExpert, setupExpert, shootingExpert };

/** The first team: hand-written, no learning. Swap any one of them in createBrain({ experts }). */
export const FIRST_TEAM: ExpertTeam = { setup: setupExpert, command: commandExpert, movement: movementExpert, shooting: shootingExpert, charge: chargeExpert, fight: fightExpert };
