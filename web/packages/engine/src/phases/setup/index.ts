// The setup phases (checklist 2.9): roll-off, deployment, redeployment,
// first-turn roll-off, scout, formations.
export { rollOffPhase, firstTurnRollOffPhase, rollOffAvailableActions, firstTurnAvailableActions } from './roll-off.ts';
export { deploymentPhase, deploymentAvailableActions, allUnitsDeployed, deploymentUndeployedUnits, deploymentUndeployedUnitNames, DEPLOYMENT_ACTIONS, findDeploymentPlace } from './deployment.ts';
export { redeploymentPhase, redeploymentAvailableActions, REDEPLOYMENT_ACTIONS } from './redeployment.ts';
export { scoutPhase, scoutAvailableActions, SCOUT_ACTIONS } from './scout.ts';
export { formationsPhase, formationsAvailableActions, declaredReservesPoints, declaredReservesCount, FORMATIONS_ACTIONS, findSupremeCommanderUnit } from './formations.ts';
export * as setupQueries from './queries.ts';

import type { SetupPhaseHandler } from '../base.ts';
import { firstTurnRollOffPhase, rollOffPhase } from './roll-off.ts';
import { deploymentPhase } from './deployment.ts';
import { redeploymentPhase } from './redeployment.ts';
import { scoutPhase } from './scout.ts';
import { formationsPhase } from './formations.ts';

export const SETUP_PHASE_HANDLERS: readonly SetupPhaseHandler[] = [formationsPhase, rollOffPhase, deploymentPhase, redeploymentPhase, firstTurnRollOffPhase, scoutPhase];
export { newGameState, defaultState, LAYOUT_SOURCE, CARD_DATA_VERSION } from './new-game.ts';
export type { NewGameOptions } from './new-game.ts';
export { UnportedRuleError } from '../unported.ts';
export type { SetupPhaseHandler } from '../base.ts';
export { servicesOf, DEFAULT_SERVICES } from '../services.ts';
export type { RulesServices, CharacterAttachmentManagerPort, TransportManagerPort, FactionAbilityManagerPort } from '../services.ts';
// Placement geometry (Measurement wrappers over state px dicts), exported for the AI port (@w40k/ai context.ts).
export * as placement from './placement.ts';
