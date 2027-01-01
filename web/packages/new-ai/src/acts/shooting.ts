// The shooting model's moves (.llm/new-ai-phase-models.md, .llm/new-ai-plans/shooting.md): what a plan is expected to lead to.
// The list of moves is in experts/shooting.ts, the lessons in scripts/acts/shooting.ts.
import { previewEnv } from '@w40k/engine/preview/shooting';
import { expandGunCopies } from '@w40k/engine/rules';
import { getPendingStratagemWindow } from '@w40k/engine/engine/windows';
import { aimer } from '../facts/aimed.ts';
import { addDamage, NO_DAMAGE } from '../facts/attack.ts';
import type { Damage } from '../facts/attack.ts';
import { PX } from '../facts/geometry.ts';
import { bestVolley, bodyGap } from '../facts/threat.ts';
import { asTarget, withBodies } from '../facts/world.ts';
import type { Body, World } from '../facts/world.ts';
import { areaAt } from '../cards/build.ts';
import { createShootingExpert } from '../experts/shooting.ts';
import type { ShootingPlan } from '../experts/shooting.ts';
import type { Act, ActCard, ActTarget, Plan, Sight } from '../models/general-action.ts';
import type { Dict } from '../position.ts';
import { harmed } from './part.ts';
import type { ActPart } from './part.ts';

export { shootingPlan } from '../experts/shooting.ts';
export type { Shot, ShootingPlan } from '../experts/shooting.ts';

const KINDS = ['shoot', 'action', 'hold', 'explosives', 'overwatch', 'no overwatch', 'end'] as const;

/** One volley as the game's own forecast has it (cover, -1 in a fight, [HEAVY], indirect fire), kept for the position. */
const known = new WeakMap<World, Map<string, { aim: Map<string, ReturnType<typeof aimer>>; damage: Map<string, Damage> }>>();
function volley({ world, rules }: Sight, b: Body, d: Body, weaponId: string, models: readonly string[]): Damage {
  const weapon = b.stats.ranged.find((c) => c.weapon.id === weaponId)!.weapon;
  let mine = known.get(world);
  if (!mine) known.set(world, (mine = new Map()));
  let of = mine.get(b.id);
  if (!of) mine.set(b.id, (of = { aim: new Map(), damage: new Map() }));
  const key = `${weaponId}>${d.id}>${models.join()}`;
  let damage = of.damage.get(key);
  if (!damage) {
    let aim = of.aim.get('');
    if (!aim) of.aim.set('', (aim = aimer(previewEnv(rules.ctx, rules.state as Dict), b.id)));
    of.damage.set(key, (damage = aim(d.id, weapon, models, asTarget(d), bodyGap(b, d) / PX <= weapon.range / 2)));
  }
  return damage;
}

/** What the open window asks for it (1 where no window says otherwise). */
function overwatchCost({ rules }: Sight): number {
  const offers = ((getPendingStratagemWindow(rules.state) as Dict | null)?.offers ?? []) as Dict[];
  return Number(offers.find((o) => String(o.stratagem_id).startsWith('fire_overwatch'))?.cp_cost ?? 1);
}

function actOf(sight: Sight, plan: Plan): Act {
  const { world, seat } = sight;
  const p = plan as ShootingPlan;
  const b = p.unit === undefined ? undefined : world.bodies.get(p.unit);
  if (!b) return { kind: p.kind, unit: null, targets: [], after: world };
  const charge = !b.flags.advanced && !b.flags.fell_back;
  // 13.09: whoever shoots is not hidden in the next turn
  const done = (fired: boolean): Body => ({ ...b, flags: { ...b.flags, has_shot: true }, revealed: fired || b.revealed });
  const paid = (cp: number): Partial<World> => (cp === 0 ? {} : { cp: { ...world.cp, [seat]: world.cp[seat] + cp } });
  const struck = (hits: ReadonlyMap<Body, Damage>, sent: (d: Body) => number, self: Body, can: Act['can'], cp = 0): Act => ({
    kind: p.kind, unit: b.id, can,
    targets: [...hits].map(([d, damage]): ActTarget => ({ unit: d.id, sent: sent(d), damage })),
    after: withBodies(world, [[b.id, self], ...[...hits].map(([d, damage]) => [d.id, harmed(d, damage.mean)] as const)], paid(cp)),
  });
  const target = world.bodies.get(p.target ?? '');
  if (p.kind === 'shoot') {
    const hits = new Map<Body, Damage>();
    const guns = new Map<Body, number>();
    // one id for every gun that fires, as the game itself counts them (GUN-COPIES)
    const counted = expandGunCopies((p.shots ?? []).map((s) => ({ weapon_id: s.weapon, target_unit_id: s.target, model_ids: s.models })), b.id, sight.rules.state as Dict);
    for (const s of counted) {
      const [d, weapon, models] = [world.bodies.get(String(s.target_unit_id)), String(s.weapon_id), s.model_ids as string[]];
      if (!d || !b.stats.ranged.some((c) => c.weapon.id === weapon)) continue;
      hits.set(d, addDamage(hits.get(d) ?? NO_DAMAGE, volley(sight, b, d, weapon, models)));
      guns.set(d, (guns.get(d) ?? 0) + models.length);
    }
    const all = [...guns.values()].reduce((x, y) => x + y, 0);
    return struck(hits, (d) => guns.get(d)! / all, done(true), { charge });
  }
  // 15.08: in the enemy's turn; it costs Command Points, gives the unit away (13.09) and takes nothing of its own turn
  if (p.kind === 'overwatch' && target) return struck(new Map([[target, bestVolley(b, target, bodyGap(b, target) / PX, { sixes: true }).reduce((s, x) => addDamage(s, x.damage), NO_DAMAGE)]]), () => 1, { ...b, revealed: true }, { shoot: true, charge: true, act: true }, -overwatchCost(sight));
  // 15.05: six dice, each 4+ a mortal wound; the unit may still shoot
  if (p.kind === 'explosives' && target) return struck(new Map([[target, { mean: 3, variance: 1.5 }]]), () => 0, b, { shoot: true, charge, act: false }, -1);
  if (p.kind === 'action') {
    const place = world.table.objectives.find((o) => o.id === p.target);
    const at: ActTarget[] = target ? [{ unit: target.id }] : place ? [{ objective: place.id }] : p.target && areaAt(world.table, p.target) >= 0 ? [{ area: p.target }] : [];
    const vp = p.vp ? { vp: { ...world.vp, [seat]: world.vp[seat] + p.vp } } : {};
    // 16.01: whoever starts an action may neither shoot nor charge
    return { kind: p.kind, unit: b.id, targets: at, after: withBodies(world, [[b.id, done(false)]], vp) };
  }
  return { kind: p.kind, unit: b.id, targets: [], after: withBodies(world, [[b.id, done(false)]]), can: { charge } };
}

const card: ActCard = { phase: 'shooting', kinds: KINDS, more: [], battle: false, actOf };
export const shootingPart: ActPart = { card, expert: createShootingExpert };
