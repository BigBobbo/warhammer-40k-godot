// The Command phase (checklist 2.11): phases/CommandPhase.gd, non-codex part.
export { commandPhase, COMMAND_ACTIONS, validateCommand, processCommand, getNewlyDrawnMissions, battleShockStepWindowOpened } from './phase.ts';
export { commandAvailableActions } from './actions.ts';
export { secondarySwapped, secondarySwapRefusal } from './swap.ts';
export { getBattleShockQueue, getUntestedBattleShockUnits } from './battle-shock.ts';
export { commandMissionsOf, UNPORTED_COMMAND_MISSIONS, MISSIONS_ITEM } from './missions-port.ts';
export type { CommandMissionsPort } from './missions-port.ts';
export * as commandQueries from './queries.ts';
export { commandPhaseService, withCommandPhaseService } from './services.ts';
export type { CommandPhaseService } from './services.ts';

// OrkDetachments11e (Roar of Mork) reads CommandPhase._get_effective_leadership.
import { setOrkDetachmentsDeps } from '../../codex/orks/detachments.ts';
import { effectiveLeadership } from './queries.ts';
setOrkDetachmentsDeps({ effectiveLeadership: (env, unitId) => effectiveLeadership(env.ctx, env.state, unitId) });
export type { SecondaryInteractionResponder } from './missions-port.ts';
