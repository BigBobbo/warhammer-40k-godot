// The fight model's lessons (.llm/new-ai-plans/fight.md): one decision of one unit at a time, with the model's whole list, random legal moves
// that are not on it (for the "what's missing" check), today's choice and doing nothing.
import { fightPlan } from '../../src/acts/fight.ts';
import { counterIdeas, epicIdeas, fightDecision, fightExpert, fightIdeas, overrunIdeas, strikeIdeas } from '../../src/experts/fight.ts';
import type { FightIdea } from '../../src/experts/fight.ts';
import { engaged } from '../../src/facts/threat.ts';
import type { Option } from '../../src/index.ts';
import type { Plan } from '../../src/models/general-action.ts';
import { mixed } from './hook.ts';
import type { Ask, Hook, Lesson } from './hook.ts';

const STILL = new Set(['stand', 'pass', 'decline', 'end']);

function lesson(ask: Ask, type: string, unit: string | null, ideas: readonly FightIdea[], random?: (n: number) => readonly FightIdea[]): Lesson | null {
  const { look, question } = ask;
  // what today's expert has on its list here, for the same unit
  const planned = (l: readonly Option[]): { plan: Plan; option: Option }[] => l.flatMap((option) => { const plan = fightPlan(option, look); return plan ? [{ plan, option }] : []; });
  const all = planned(question ? fightExpert.answer!(look, question) : fightExpert.suggest(look));
  const today = unit === null ? all.filter((m) => m.plan.kind !== 'stand') : all.filter((m) => m.plan.unit === undefined ? m.plan.kind === 'decline' : m.plan.unit === unit || look.world.bodies.get(unit)?.parts.includes(String(m.plan.unit)));
  const moves = mixed(ask, { today, list: ideas, ...(random ? { random } : {}), stay: ideas.find((m) => STILL.has(m.plan.kind)) ?? null });
  return moves.length < 2 ? null : { type, unit, listed: ideas.length, moves };
}

export const fightHook: Hook = {
  phase: 'fight',
  byUnit: true,
  consider(ask) {
    const { look, question } = ask;
    const any = (n: number): { count: number; random: () => number } => ({ count: n, random: ask.random });
    if (question) {
      const ideas = question.kind === 'epic_challenge' ? epicIdeas(look, question) : question.kind === 'counter_offensive' ? counterIdeas(look, question) : [];
      const unit = question.kind === 'epic_challenge' ? String(question.data.unit_id ?? '') : null;
      if (ideas.length < 2 || !ask.due(`${question.kind} ${unit}`)) return null;
      return lesson(ask, question.kind, unit, ideas);
    }
    const d = fightDecision(look);
    if (!d || d.ideas.length < 2) return null;
    // an order shows only when somebody may be weakened before striking
    if (d.type === 'SELECT_FIGHTER') {
      const units = d.ideas.flatMap((i) => (i.plan.unit ? [look.world.bodies.get(i.plan.unit)!] : []));
      if (units.length < 2 || !units.some((u) => [...look.world.bodies.values()].some((e) => e.owner !== u.owner && !e.flags.has_fought && engaged(u, e)))) return null;
    }
    const b = d.unit;
    if (!ask.due(`${d.type} ${b?.id ?? units(d.ideas)}`)) return null;
    const random = !b ? undefined
      : d.type === 'ASSIGN_ATTACKS' ? (n: number) => [...strikeIdeas(look, b, look.world, undefined, any(n)), ...(look.offers.some((a) => a.type === 'PILE_IN') ? overrunIdeas(look, b, any(Math.ceil(n / 3))) : [])]
        : (n: number) => fightIdeas(look, b, d.type as 'PILE_IN' | 'CONSOLIDATE', any(n));
    return lesson(ask, d.type, b?.id ?? null, d.ideas, random);
  },
};

const units = (ideas: readonly FightIdea[]): string => ideas.map((i) => i.plan.unit ?? '').join();
