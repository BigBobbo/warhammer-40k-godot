// The version of the new AI that plays people: the parts that have won their matches so far (.llm/new-ai-build-plan.md).
// A new version is swapped in here once it has beaten this one; the old weights stay beside it to switch back to.
import weights from '../weights/judge-3.json' with { type: 'json' };
import learned from '../weights/leanings-1.json' with { type: 'json' };
import movement from '../weights/general-movement-3.json' with { type: 'json' };
import setup from '../weights/general-setup-1.json' with { type: 'json' };
import { createSetupExpert } from './experts/setup.ts';
import type { BrainOptions } from './brain.ts';
import type { EngineData } from '@w40k/engine/engine';
import { createMovementExpert } from './experts/movement.ts';
import { createGeneralMoveModel } from './models/general-movement.ts';
import type { GeneralMoveWeights } from './models/general-movement.ts';
import type { MoveModel } from './models/movement.ts';
import { createThinker, worthALook } from './think.ts';
import { createBlend } from './judge/blend.ts';
import { createJudge } from './judge/index.ts';
import { createLearnedJudge } from './judge/learned.ts';
import type { JudgeWeights } from './judge/learned.ts';
import { createLeaning, withoutNudges } from './leanings.ts';

let model: MoveModel | undefined, arrive: MoveModel | undefined;

/** The parts of the best version, for createBrain. The trained movement model scores the moves and the judge picks from its
 * best three; the nudges for movement are off (.llm/new-ai-phase-models.md).
 * With `ahead` it plays its turn out in its head before it moves or charges: the best 4 steps, 6 dice outcomes each. That is
 * stronger and slower. Inside its head the units move without the model, as in the match that version won. */
export function bestParts(ahead?: { data: EngineData; seed: number }): Pick<BrainOptions, 'judge' | 'think' | 'lean' | 'experts'> {
  // heard together, the learned and the hand-written judge play better than either alone
  const judge = createBlend([[createLearnedJudge(weights as unknown as JudgeWeights), 1], [createJudge(), 1]]);
  model ??= createGeneralMoveModel(movement as unknown as GeneralMoveWeights);
  arrive ??= createGeneralMoveModel(setup as unknown as GeneralMoveWeights);
  // which kinds of option are better or worse than they look, learned from practice games
  const quick = { judge, lean: createLeaning(withoutNudges(withoutNudges(learned, 'movement'), 'setup')), experts: { setup: createSetupExpert({ model: arrive, guides: true, keep: 2 }), movement: createMovementExpert({ model, guides: true, keep: 3 }) } };
  if (!ahead) return quick;
  const look = createThinker({ data: ahead.data, judge, dice: 6, halve: true, sure: 1, seed: ahead.seed, inside: { lean: createLeaning(learned) } });
  return { ...quick, think: { steps: 4, within: 0.05, choose: (c) => (worthALook(c) ? look(c) : 0) } };
}
