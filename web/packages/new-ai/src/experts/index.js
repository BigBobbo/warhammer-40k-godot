import { chargeExpert } from './charge.ts';
import { commandExpert } from './command.ts';
import { fightExpert } from './fight.ts';
import { movementExpert } from './movement.ts';
import { setupExpert } from './setup.ts';
import { shootingExpert } from './shooting.ts';
export { chargeExpert, commandExpert, fightExpert, movementExpert, setupExpert, shootingExpert };
/** The first team: hand-written, no learning. Swap any one of them in createBrain({ experts }). */
export const FIRST_TEAM = { setup: setupExpert, command: commandExpert, movement: movementExpert, shooting: shootingExpert, charge: chargeExpert, fight: fightExpert };
