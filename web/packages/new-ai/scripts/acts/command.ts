// The command model's lessons. A first version (src/acts/command.ts): what today's expert has on its list.
import { commandPlan } from '../../src/acts/command.ts';
import { commandExpert } from '../../src/experts/command.ts';
import type { Option } from '../../src/index.ts';
import type { Plan } from '../../src/models/general-action.ts';
import { mixed } from './hook.ts';
import type { Hook } from './hook.ts';

export const commandHook: Hook = {
  phase: 'command',
  consider(ask) {
    const options: readonly Option[] = ask.question ? commandExpert.answer!(ask.look, ask.question) : commandExpert.suggest(ask.look);
    const today = options.flatMap((option): { plan: Plan; option: Option }[] => { const plan = commandPlan(option, ask.look); return plan ? [{ plan, option }] : []; });
    const type = ask.question?.kind ?? (today.some((m) => m.option.actions[0]!.type === 'END_SCORING') ? 'end of the turn' : 'Command phase');
    if (today.length < 2 || !ask.due(`${type} ${today.map((m) => m.plan.kind).join()}`)) return null;
    const moves = mixed(ask, { today, stay: today.find((m) => m.plan.kind === 'end' || m.plan.kind === 'decline') ?? null });
    return moves.length < 2 ? null : { type, unit: null, listed: today.length, moves };
  },
};
