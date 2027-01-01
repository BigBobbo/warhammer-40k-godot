// The fight model's lessons. A first version (src/acts/fight.ts): what today's expert has on its list, for the steps of one unit.
import { fightPlan } from '../../src/acts/fight.ts';
import { fightExpert } from '../../src/experts/fight.ts';
import type { Option } from '../../src/index.ts';
import type { Plan } from '../../src/models/general-action.ts';
import { mixed } from './hook.ts';
import type { Hook } from './hook.ts';

export const fightHook: Hook = {
  phase: 'fight',
  byUnit: true,
  consider(ask) {
    const planned = (l: readonly Option[]): { plan: Plan; option: Option }[] => l.flatMap((option) => { const plan = fightPlan(option); return plan ? [{ plan, option }] : []; });
    const list = (wide: number): { plan: Plan; option: Option }[] => planned(ask.question ? fightExpert.answer!({ ...ask.look, wide }, ask.question) : fightExpert.suggest({ ...ask.look, wide }));
    const today = list(1);
    const type = ask.question?.kind ?? String(today.map((m) => m.option.actions[0]!.type).find((t) => !/^(END_|SKIP)/.test(String(t))) ?? '');
    const unit = today.map((m) => m.plan.unit as string | undefined).find((u) => u !== undefined);
    if (type === '' || today.length < 2 || !ask.due(`${type} ${unit}`)) return null;
    const wide = list(3);
    const moves = mixed(ask, { today, list: wide, stay: today.find((m) => ['stand', 'pass', 'decline', 'end'].includes(m.plan.kind)) ?? null });
    return moves.length < 2 ? null : { type, unit: type === 'SELECT_FIGHTER' ? null : unit ?? null, listed: wide.length, moves };
  },
};
