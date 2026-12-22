// AIDecisionMaker._decide_scoring (AIDecisionMaker.gd:22601-) — AI4.
import { Phase } from '@w40k/engine/state';
import type { PhasePlugin } from '../driver/interfaces.ts';
import { AiNotPortedError } from '../errors.ts';

export const scoringPlugin: PhasePlugin = {
  phase: Phase.SCORING,
  owner: 'AI4',
  decide: () => {
    throw new AiNotPortedError(Phase.SCORING, '_decide_scoring (AI4, in progress)');
  },
};
