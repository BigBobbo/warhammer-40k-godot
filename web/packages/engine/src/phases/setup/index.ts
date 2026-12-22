// The setup phases (checklist 2.9): roll-off, deployment, redeployment,
// first-turn roll-off, scout, formations.
export { rollOffPhase, firstTurnRollOffPhase, rollOffAvailableActions, firstTurnAvailableActions } from './roll-off.ts';
export { deploymentPhase, deploymentAvailableActions, allUnitsDeployed, deploymentUndeployedUnits, DEPLOYMENT_ACTIONS } from './deployment.ts';
export { redeploymentPhase, REDEPLOYMENT_ACTIONS } from './redeployment.ts';
export { scoutPhase, SCOUT_ACTIONS } from './scout.ts';
export { formationsPhase, formationsAvailableActions, FORMATIONS_ACTIONS } from './formations.ts';
export * as setupQueries from './queries.ts';

import type { PhaseHandler } from '../../core/registry.ts';
import { firstTurnRollOffPhase, rollOffPhase } from './roll-off.ts';
import { deploymentPhase } from './deployment.ts';
import { redeploymentPhase } from './redeployment.ts';
import { scoutPhase } from './scout.ts';
import { formationsPhase } from './formations.ts';

export const SETUP_PHASE_HANDLERS: readonly PhaseHandler[] = [formationsPhase, rollOffPhase, deploymentPhase, redeploymentPhase, firstTurnRollOffPhase, scoutPhase];
