// The version of the new AI that plays people: the parts that have won their matches so far (.llm/new-ai-build-plan.md).
// A new version is swapped in here once it has beaten this one; the old weights stay beside it to switch back to.
import weights from '../weights/judge-3.json' with { type: 'json' };
import learned from '../weights/leanings-1.json' with { type: 'json' };
import type { BrainOptions } from './brain.ts';
import type { EngineData } from '@w40k/engine/engine';
import { createThinker, worthALook } from './think.ts';
import { createBlend } from './judge/blend.ts';
import { createJudge } from './judge/index.ts';
import { createLearnedJudge } from './judge/learned.ts';
import type { JudgeWeights } from './judge/learned.ts';
import { createLeaning } from './leanings.ts';

/** The parts of the best version, for createBrain. With `ahead` it plays its turn out in its head before it moves or charges:
 * the best 4 steps, 6 dice outcomes each. That is stronger and slower. */
export function bestParts(ahead?: { data: EngineData; seed: number }): Pick<BrainOptions, 'judge' | 'think' | 'lean'> {
  // heard together, the learned and the hand-written judge play better than either alone
  const judge = createBlend([[createLearnedJudge(weights as unknown as JudgeWeights), 1], [createJudge(), 1]]);
  // which kinds of option are better or worse than they look, learned from practice games
  const lean = createLeaning(learned);
  if (!ahead) return { judge, lean };
  const look = createThinker({ data: ahead.data, judge, dice: 6, halve: true, sure: 1, seed: ahead.seed, inside: { lean } });
  return { judge, lean, think: { steps: 4, within: 0.05, choose: (c) => (worthALook(c) ? look(c) : 0) } };
}
