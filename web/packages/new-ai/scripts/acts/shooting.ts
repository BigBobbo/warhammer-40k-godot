// The shooting model's lessons: one unit that may shoot, and what it could do: today's ways to share its guns, others, any legal one, an action,
// and holding its fire. A first version (src/acts/shooting.ts).
import { previewEnv } from '@w40k/engine/preview/shooting';
import { getEligibleShooterModels, getEligibleTargets, validateBlastTargeting } from '@w40k/engine/targeting';
import { shootingPart, shootingPlan } from '../../src/acts/shooting.ts';
import { shootingExpert } from '../../src/experts/shooting.ts';
import { flag, step } from '../../src/experts/shared.ts';
import { isBig } from '../../src/facts/world.ts';
import type { Body } from '../../src/facts/world.ts';
import type { Look, Option } from '../../src/index.ts';
import type { Plan } from '../../src/models/general-action.ts';
import { expected, mixed, some } from './hook.ts';
import type { Hook } from './hook.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

const planned = (l: readonly Option[]): { plan: Plan; option: Option }[] => l.flatMap((option) => { const plan = shootingPlan(option); return plan ? [{ plan, option }] : []; });

export const shootingHook: Hook = {
  phase: 'shooting',
  byUnit: true,
  consider(ask) {
    const { look, seat } = ask;
    if (ask.question || !look.offers.some((a) => a.type === 'END_SHOOTING')) return null;
    const id = some(ask.random, look.offers.filter((a) => a.type === 'SELECT_SHOOTER').map((a) => String(a.actor_unit_id)), 1)[0];
    const b = id !== undefined && ask.due(id) ? look.world.bodies.get(id) : undefined;
    if (!b) return null;
    const of = (l: { plan: Plan; option: Option }[]): { plan: Plan; option: Option }[] => l.filter((m) => m.plan.unit === b.id);
    const options = shootingExpert.suggest(look);
    const today = of(planned(options));
    const list = of(planned(shootingExpert.suggest({ ...look, wide: 3 })));
    const stay = step(look, 'shooting', `${b.name} holds its fire`, [{ type: 'SKIP_UNIT', actor_unit_id: b.id, player: seat }]);
    // today's expert holds a unit's fire by ending the phase: when that is worth more to it than any shot
    const end = options.find((o) => o.actions[0]?.type === 'END_SHOOTING');
    const moves = mixed(ask, { today, list, random: (n) => planned(anyShots(look, b, n, ask.random)).map((m) => expected(ask, shootingPart.card, m.plan, m.option)), stay: { ...expected(ask, shootingPart.card, shootingPlan(stay)!, stay), ...(end ? { now: ask.today(end) } : {}) } });
    return moves.length < 3 ? null : { type: 'SHOOT', unit: b.id, listed: list.length + 1, moves };
  },
};

/** Legal ways to share the guns, by chance: every model's every gun at any enemy it may fire at. */
function anyShots(look: Look, b: Body, count: number, random: () => number): Option[] {
  const { rules } = look;
  const deps = previewEnv(rules.ctx, rules.state as Dict).targeting;
  const byId = new Map(b.stats.ranged.map((c) => [c.weapon.id, c.weapon]));
  const running = flag(b, 'advanced') && !flag(b, 'effect_advance_and_shoot'); // 09.06
  const guns = new Map<string, { model: string; cq: boolean; at: { weapon: string; target: string }[] }>();
  for (const [target, t] of Object.entries(getEligibleTargets(b.id, rules.state as Dict, deps) as Dict)) for (const weapon of (t.weapons_in_range ?? []) as string[]) {
    const w = byId.get(weapon);
    if (!w || (running && !w.assault) || !validateBlastTargeting(b.id, target, weapon, rules.state as Dict, deps).valid) continue;
    for (const model of getEligibleShooterModels(b.id, weapon, target, rules.state as Dict, deps).eligible.map(String)) {
      const key = `${model}|${w.gun}`;
      let g = guns.get(key);
      if (!g) guns.set(key, (g = { model, cq: w.closeQuarters, at: [] }));
      g.at.push({ weapon, target });
    }
  }
  const all = [...guns.values()];
  return Array.from({ length: all.length === 0 ? 0 : count }, () => {
    // 24.07: a model fires its [CLOSE-QUARTERS] weapons or its other guns, never both
    const close = new Map<string, boolean>();
    for (const g of all) if (!close.has(g.model)) close.set(g.model, all.some((x) => x.model === g.model && !x.cq) ? random() < 0.2 : true);
    const shots = new Map<string, { weapon_id: string; target_unit_id: string; model_ids: string[] }>();
    for (const g of all) {
      if (!isBig(b) && g.cq !== close.get(g.model)) continue;
      const { weapon, target } = g.at[Math.floor(random() * g.at.length)]!;
      const key = `${weapon}|${target}`;
      if (!shots.has(key)) shots.set(key, { weapon_id: weapon, target_unit_id: target, model_ids: [] });
      shots.get(key)!.model_ids.push(g.model);
    }
    return shots;
  }).filter((s) => s.size > 0).map((s) => step(look, 'shooting', `${b.name} shoots`, [{ type: 'SHOOT', actor_unit_id: b.id, player: look.seat, payload: { assignments: [...s.values()] } }]));
}
