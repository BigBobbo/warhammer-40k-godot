// The shooting model's moves (.llm/new-ai-phase-models.md): what a plan is, and what it is expected to lead to.
// A first version that shows how a phase plugs in: it chooses from today's list. The phase's own work goes on in this file, in
// experts/shooting.ts and in scripts/acts/shooting.ts.
import { addDamage, damageOf, NO_DAMAGE } from '../facts/attack.ts';
import type { Damage } from '../facts/attack.ts';
import { PX } from '../facts/geometry.ts';
import { bestVolley, bodyGap, hidden } from '../facts/threat.ts';
import { asTarget, withBodies } from '../facts/world.ts';
import type { Body } from '../facts/world.ts';
import { shootingExpert } from '../experts/shooting.ts';
import type { Option } from '../experts/types.ts';
import type { Act, ActCard, ActTarget, Plan, Sight } from '../models/general-action.ts';
import type { Dict } from '../position.ts';
import { choosing, harmed } from './part.ts';
import type { ActPart } from './part.ts';

/** Which models fire which weapon at whom. */
export interface Shot { readonly weapon: string; readonly target: string; readonly models: readonly string[] }
export type ShootingPlan = Plan & { readonly kind: (typeof KINDS)[number]; readonly unit?: string; readonly shots?: readonly Shot[]; readonly target?: string };

const KINDS = ['shoot', 'action', 'hold', 'overwatch', 'no overwatch', 'end'] as const;

/** What an option of today's expert is, as a plan; null: it only moves things along. */
export function shootingPlan(o: Option): ShootingPlan | null {
  const a = o.actions[0] ?? {};
  const unit = String(a.actor_unit_id ?? a.unit_id ?? '');
  switch (a.type) {
    case 'SHOOT': return { kind: 'shoot', unit, shots: ((a.payload?.assignments ?? []) as Dict[]).map((x) => ({ weapon: String(x.weapon_id), target: String(x.target_unit_id), models: (x.model_ids as unknown[]).map(String) })) };
    case 'START_ACTION':
    case 'PERFORM_SECONDARY_ACTION': return { kind: 'action', unit, target: String(a.payload?.target_id ?? '') };
    case 'SKIP_UNIT': return { kind: 'hold', unit };
    case 'END_SHOOTING': return { kind: 'end' };
    case 'USE_FIRE_OVERWATCH': return { kind: 'overwatch', unit, target: String(a.payload?.enemy_unit_id ?? a.enemy_unit_id) };
    case 'DECLINE_FIRE_OVERWATCH': return { kind: 'no overwatch' };
    default: return null;
  }
}

function actOf({ world, seat }: Sight, plan: Plan): Act {
  const p = plan as ShootingPlan;
  const b = p.unit === undefined ? undefined : world.bodies.get(p.unit);
  if (!b) return { kind: p.kind, unit: null, targets: [], after: world };
  // 13.09: whoever shoots is not hidden in the next turn
  const done = (fired: boolean): Body => ({ ...b, flags: { ...b.flags, has_shot: true }, revealed: fired || b.revealed });
  const struck = (hits: ReadonlyMap<Body, Damage>, sent: (d: Body) => number, cp = 0): Act => ({
    kind: p.kind, unit: b.id,
    targets: [...hits].map(([d, damage]): ActTarget => ({ unit: d.id, sent: sent(d), damage })),
    after: withBodies(world, [[b.id, done(true)], ...[...hits].map(([d, damage]) => [d.id, harmed(d, damage.mean)] as const)], cp === 0 ? {} : { cp: { ...world.cp, [seat]: world.cp[seat] + cp } }),
  });
  if (p.kind === 'shoot') {
    const hits = new Map<Body, Damage>();
    const guns = new Map<Body, number>();
    for (const s of p.shots ?? []) {
      const [d, weapon] = [world.bodies.get(s.target), b.stats.ranged.find((c) => c.weapon.id === s.weapon)?.weapon];
      if (!d || !weapon) continue;
      const damage = damageOf(weapon, s.models.length, asTarget(d), { cover: hidden(d, world.table), half: bodyGap(b, d) / PX <= weapon.range / 2, stationary: !b.flags.moved });
      hits.set(d, addDamage(hits.get(d) ?? NO_DAMAGE, damage));
      guns.set(d, (guns.get(d) ?? 0) + s.models.length);
    }
    const all = [...guns.values()].reduce((x, y) => x + y, 0);
    return struck(hits, (d) => guns.get(d)! / all);
  }
  const target = world.bodies.get(p.target ?? '');
  if (p.kind === 'overwatch' && target) return struck(new Map([[target, bestVolley(b, target, bodyGap(b, target) / PX, { sixes: true }).reduce((s, x) => addDamage(s, x.damage), NO_DAMAGE)]]), () => 1, -1);
  const place = world.table.objectives.find((o) => o.id === p.target);
  return { kind: p.kind, unit: b.id, targets: target ? [{ unit: target.id }] : place ? [{ objective: place.id }] : [], after: withBodies(world, [[b.id, done(false)]]) };
}

const card: ActCard = { phase: 'shooting', kinds: KINDS, more: [], battle: false, actOf };
export const shootingPart: ActPart = { card, expert: (o) => choosing(shootingExpert, shootingPlan, o) };
