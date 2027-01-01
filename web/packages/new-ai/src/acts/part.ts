// What a phase with a trained model of the shape of models/general-action.ts brings along, and how such a model decides: the code lists the
// legal moves, the model scores each of them, the best few go to the judge, the judge picks (.llm/new-ai-phase-models.md).
import type { ActCard, ActModel, Plan } from '../models/general-action.ts';
import type { Expert, Look, Option } from '../experts/types.ts';
import { hurt } from '../facts/world.ts';
import type { Body } from '../facts/world.ts';

/** One phase. Each has a file of its own here, and another for its lessons in scripts/acts. */
export interface ActPart {
  /** What its moves are and what their cards say. */
  readonly card: ActCard;
  /** The expert that asks the model. `keep`: how many of its best go to the judge. */
  readonly expert: (o: { readonly model: ActModel; readonly keep: number }) => Expert;
}

/** One move on the list: what the model reads of it, and the step that carries it out. */
export interface Idea { readonly plan: Plan; readonly option: Option }

const harm = new WeakMap<Body, Map<number, Body | null>>();
/** hurt() (facts/world.ts), kept: many plans do the same to the same unit, and what is known about a unit is kept with it. */
export function harmed(b: Body, wounds: number): Body | null {
  let m = harm.get(b);
  if (!m) harm.set(b, (m = new Map()));
  let h = m.get(wounds);
  if (h === undefined) m.set(wounds, (h = hurt(b, wounds)));
  return h;
}

/** How many of the others stay behind the best few, for when the rules refuse all of those. */
const SPARE = 6;

/**
 * The model's best few. The judge picks among them by what the battle looks like afterwards and nothing else: what today's expert adds by
 * hand to an option (its bonus) is left out. Where the judge sees no difference, the one the model likes best goes first (Brain.pick keeps the order).
 */
export function bestActs(look: Look, model: ActModel, ideas: readonly Idea[], keep: number): Option[] {
  const score = model.scorer(look);
  const ranked = ideas.map((i) => ({ option: i.option, v: score(i.plan) })).sort((a, b) => b.v - a.v).map((x) => x.option);
  const bare = (o: Option, bonus: number): Option => ({ ...o, outcomes: o.outcomes.map(({ p, world }) => ({ p, world, bonus })) });
  return [...ranked.slice(0, keep).map((o) => bare(o, 0)), ...ranked.slice(keep, keep + SPARE).map((o, i) => bare(o, -2 - i))];
}

/** The simplest expert with a model: today's list, chosen from by the model. Where an option is none of the model's moves (`planOf` says null:
 *  a step that only moves things along), today's expert goes on alone. */
export function choosing(base: Expert, planOf: (o: Option, look: Look) => Plan | null, { model, keep }: { readonly model: ActModel; readonly keep: number }): Expert {
  const choose = (look: Look, options: Option[]): Option[] => {
    const ideas = options.map((option) => ({ option, plan: planOf(option, look) }));
    return ideas.length > 1 && ideas.every((i): i is Idea => i.plan !== null) ? bestActs(look, model, ideas, keep) : options;
  };
  return { ...base, name: `${base.name} (${model.name})`, suggest: (look) => choose(look, base.suggest(look)), ...(base.answer ? { answer: (look, d) => choose(look, base.answer!(look, d)) } : {}) };
}
