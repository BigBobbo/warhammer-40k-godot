// AIDecisionMaker._decide_command (AIDecisionMaker.gd:6351-6744) — AI4.
import { Phase } from '@w40k/engine/state';
import type { PhasePlugin } from '../driver/interfaces.ts';
import { AiNotPortedError } from '../errors.ts';

export const commandPlugin: PhasePlugin = {
  phase: Phase.COMMAND,
  owner: 'AI4',
  decide: () => {
    throw new AiNotPortedError(Phase.COMMAND, '_decide_command (AI4, in progress)');
  },
};
