// The version of the new AI that plays people: the parts that have won their matches so far (.llm/new-ai-build-plan.md).
// A new version is swapped in here once it has beaten this one; the old weights stay beside it to switch back to.
import weights from '../weights/judge-2.json' with { type: 'json' };
import type { BrainOptions } from './brain.ts';
import { createLearnedJudge } from './judge/learned.ts';
import type { JudgeWeights } from './judge/learned.ts';

/** The parts of the best version, for createBrain. */
export const bestParts = (): Pick<BrainOptions, 'judge'> => ({ judge: createLearnedJudge(weights as unknown as JudgeWeights) });
