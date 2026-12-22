// ScenarioRef target for the mini game: {module: <this file's URL>} or, after
// importing this module (it registers itself), {id: 'mini'}.
import { registerScenario } from '../scenario.ts';
import type { Scenario } from '../scenario.ts';
import { createMiniScenario } from './mini.ts';

export function createScenario(): Scenario {
  return createMiniScenario();
}

registerScenario('mini', createScenario);
