// The shooting model's lessons (.llm/new-ai-plans/shooting.md): one unit that may shoot and what it could do (today's ways to share its
// guns, others of the model's list, any legal one, its actions, Explosives, holding its fire), and the first move of one or two other units,
// so that "who shoots first" and "who waits" can be learned.
import { shootingPart, shootingPlan } from '../../src/acts/shooting.ts';
import { actors, anyShots, holdIdea, isOverwatch, otherIdeas, overwatchIdeas, shootingExpert, shotIdeas } from '../../src/experts/shooting.ts';
import { hidden } from '../../src/facts/threat.ts';
import { windowOptions } from '../../src/experts/stratagems.ts';
import type { Body } from '../../src/facts/world.ts';
import type { Look, Option } from '../../src/index.ts';
import type { Plan } from '../../src/models/general-action.ts';
import { expected, mixed, some } from './hook.ts';
import type { Hook, Move } from './hook.ts';

type Planned = { plan: Plan; option: Option };
const planned = (l: readonly Option[]): Planned[] => l.flatMap((option) => { const plan = shootingPlan(option); return plan ? [{ plan, option }] : []; });

/** Per brain: the rare questions already asked about. */
const asked = new WeakMap<object, Set<string>>();

/** Rare, and what the model is for: a unit with an action on offer, or a hidden one. Every such question is asked, once in a turn. */
const rare = (look: Look, b: Body): boolean => hidden(b, look.world.table)
  || look.offers.some((a) => (a.type === 'START_ACTION' || a.type === 'PERFORM_SECONDARY_ACTION') && String(a.actor_unit_id) === b.id);

export const shootingHook: Hook = {
  phase: 'shooting',
  byUnit: true,
  claims: isOverwatch,
  consider(ask) {
    const { look } = ask;
    // Fire Overwatch (15.08): rare, so every window is a lesson: today's few, every other shot, and not now
    if (ask.question && isOverwatch(ask.question)) {
      const list = planned(overwatchIdeas(look, ask.question));
      const moves = mixed(ask, { today: planned(windowOptions(look, ask.question, 'movement')), list, stay: list[0]! });
      return moves.length < 2 ? null : { type: 'OVERWATCH', unit: null, listed: list.length, moves };
    }
    if (ask.question || !look.offers.some((a) => a.type === 'END_SHOOTING')) return null;
    const units = actors(look);
    let seen = asked.get(look.rules);
    if (!seen) asked.set(look.rules, (seen = new Set()));
    const key = (x: Body): string => `${look.world.round} ${look.world.turn} ${x.id}`;
    let b = units.find((x) => rare(look, x) && !seen.has(key(x)));
    if (b) seen.add(key(b));
    else {
      const x = some(ask.random, units, 1)[0];
      if (x && ask.due(x.id)) b = x;
    }
    if (!b) return null;
    const options = shootingExpert.suggest(look);
    const today = planned(options);
    const mine = today.filter((m) => m.plan.unit === b.id);
    const list = planned([...shotIdeas(look, b), ...otherIdeas(look, b)]);
    // today's expert holds a unit's fire by ending the phase: when that is worth more to it than any shot
    const end = options.find((o) => o.actions[0]?.type === 'END_SHOOTING');
    const stay = { ...planned([holdIdea(look, b)])[0]!, ...(end ? { now: ask.today(end) } : {}) };
    const moves: Move[] = mixed(ask, { today: mine, list, random: (n) => planned(anyShots(look, b, n, ask.random)).map((m) => expected(ask, shootingPart.card, m.plan, m.option)), stay });
    if (moves.length === 0) return null;
    // what today's expert would do with one or two other units instead
    for (const other of some(ask.random, units.filter((x) => x !== b), 2)) {
      const best = today.filter((m) => m.plan.unit === other.id).map((m) => ({ ...m, now: ask.today(m.option) })).sort((x, y) => y.now - x.now)[0];
      const option = best && ask.legal(best.option);
      if (best && option) moves.push({ from: 'grid', plan: best.plan, option, now: best.now });
    }
    return moves.length < 3 ? null : { type: 'SHOOT', unit: b.id, listed: list.length, moves };
  },
};
