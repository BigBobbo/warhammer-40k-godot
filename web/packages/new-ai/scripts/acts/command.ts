// The command model's lessons (.llm/new-ai-plans/command.md): at a decision of the command expert, which moves are played out.
import { commandIdeasFor, makesCall } from '../../src/acts/command.ts';
import { commandExpert } from '../../src/experts/command.ts';
import type { Idea } from '../../src/acts/part.ts';
import type { Expert, Look, Option } from '../../src/index.ts';
import { mixed } from './hook.ts';
import type { Hook } from './hook.ts';

/** With this many moves or fewer, every one of them is played out. */
const ALL = 8;
/** Decisions that come up too seldom to leave any of them out. */
const RARE = new Set(['call', 'doctrine: shoot after advancing', 'doctrine: charge after advancing', 'doctrine: act after falling back', 'choose', 'leave']);
/** What was taught already in this turn, for the rare ones that don't go by the share. */
const taught = new WeakMap<object, Set<string>>();

/**
 * Today's expert, which takes a free call after any step but ending the phase, without the calls for the rest of this turn.
 * Where a call is on the list, the moves are played out with it: else every other move would mean "this, and call now", and
 * a useless one would beat ending the phase by what the call is worth. The move that is tried itself goes through as it is.
 */
export function holdingCalls({ round, turn }: Look['world']): Expert {
  const hold = (look: Look, options: Option[]): Option[] => (look.world.round === round && look.world.turn === turn ? options.filter((o) => !makesCall(o.actions)) : options);
  return { ...commandExpert, suggest: (look) => hold(look, commandExpert.suggest(look)), answer: (look, d) => hold(look, commandExpert.answer!(look, d)) };
}

const STAY = new Set(['end', 'no stratagem', 'no doctrine', 'no card action', 'battle-shock test', 'stay']);

const typeOf = (question: string | undefined, ideas: readonly Idea[]): string =>
  question ?? (ideas.some((i) => i.option.actions[0]!.type === 'END_SCORING') ? 'end of the turn' : 'Command phase');

export const commandHook: Hook = {
  phase: 'command',
  consider(ask) {
    const ideas = commandIdeasFor(ask.look, ask.question);
    if (ideas.length < 2) return null;
    const type = typeOf(ask.question?.kind, ideas);
    const name = `${type} ${[...new Set(ideas.map((i) => i.plan.kind))].sort().join()}`;
    if (ideas.some((i) => RARE.has(i.plan.kind))) {
      let done = taught.get(ask.look.rules);
      if (!done) taught.set(ask.look.rules, (done = new Set()));
      const key = `${ask.look.world.round} ${ask.look.world.turn} ${name}`;
      if (done.has(key)) return null;
      done.add(key);
    } else if (!ask.due(name)) return null;

    const options: readonly Option[] = ask.question ? commandExpert.answer!(ask.look, ask.question) : commandExpert.suggest(ask.look);
    const sent = (o: Option): string => JSON.stringify(o.actions);
    // today's list, in the model's plans: its own option for today's score, ours (the expected battle) for the play-out
    const today = options.flatMap((option) => { const i = ideas.find((x) => sent(x.option) === sent(option)); return i ? [{ plan: i.plan, option }] : []; });
    const mix = ideas.length <= ALL ? { ...ask.mix, first: ALL, grid: ALL } : ask.mix;
    // beside a call, 'not now' is ending the phase: after any other step today's expert, playing on, makes the call at once
    const call = ideas.some((i) => i.plan.kind === 'call');
    const stay = (call ? ideas.find((i) => i.plan.kind === 'end' || i.plan.kind === 'no stratagem') : undefined) ?? ideas.find((i) => STAY.has(i.plan.kind)) ?? null;
    const moves = mixed({ ...ask, mix }, { today, list: ideas, stay }).map((m) => {
      const ours = ask.legal(ideas.find((i) => i.plan === m.plan)?.option ?? m.option);
      return ours ? { ...m, option: ours } : m;
    });
    return moves.length < 2 ? null : { type, unit: null, listed: ideas.length, moves, ...(call ? { experts: { command: holdingCalls(ask.look.world) } } : {}) };
  },
};
