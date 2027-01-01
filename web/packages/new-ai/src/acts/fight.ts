// The fight model's moves (.llm/new-ai-phase-models.md): what a plan is, and what it is expected to lead to.
// A first version that shows how a phase plugs in: it chooses from today's list. The phase's own work goes on in this file, in
// experts/fight.ts and in scripts/acts/fight.ts.
import { generateWeaponId } from '@w40k/engine/data';
import { addDamage, damageOf, NO_DAMAGE } from '../facts/attack.ts';
import type { Damage } from '../facts/attack.ts';
import { engaged } from '../facts/threat.ts';
import { asTarget, placed, withBodies } from '../facts/world.ts';
import type { Body, World } from '../facts/world.ts';
import { fightExpert } from '../experts/fight.ts';
import type { Option } from '../experts/types.ts';
import type { Act, ActCard, ActTarget, Plan, Sight } from '../models/general-action.ts';
import type { Dict } from '../position.ts';
import { choosing, harmed } from './part.ts';
import type { ActPart } from './part.ts';

/** Which models strike whom with what. `unit`: whose models they are, in an Attached unit: its leader may carry a weapon of the same name with a profile
 *  of its own (02.04). */
export interface Blow { readonly unit?: string; readonly weapon: string; readonly target: string; readonly models: readonly string[] }
export type FightPlan = Plan & {
  readonly kind: (typeof KINDS)[number]; readonly unit?: string; readonly blows?: readonly Blow[];
  /** Where models end, by "index" for the unit's own and "unit:index" for its characters' (as the game writes them). */
  readonly to?: Readonly<Record<string, { readonly x: number; readonly y: number }>>;
  readonly objective?: string;
  /** Command Points it costs (less than 0). */
  readonly cp?: number;
};

const KINDS = ['pile in', 'consolidate', 'stand', 'fight next', 'strike', 'pass', 'use', 'decline', 'end'] as const;

/** What an option of today's expert is, as a plan; null: it only moves things along. */
export function fightPlan(o: Option): FightPlan | null {
  const a = o.actions[0] ?? {};
  const unit = String(a.unit_id ?? a.actor_unit_id ?? '');
  switch (a.type) {
    case 'PILE_IN':
    case 'CONSOLIDATE': {
      const to = (a.movements ?? {}) as Record<string, { x: number; y: number }>;
      if (Object.keys(to).length === 0) return { kind: 'stand', unit };
      return { kind: a.type === 'PILE_IN' ? 'pile in' : 'consolidate', unit, to, ...(a.chosen_objective ? { objective: String(a.chosen_objective) } : {}) };
    }
    case 'SELECT_FIGHTER': return { kind: 'fight next', unit };
    case 'ASSIGN_ATTACKS': return { kind: 'strike', unit, blows: o.actions.filter((x) => x.type === 'ASSIGN_ATTACKS').map((x: Dict) => ({ unit: String(x.unit_id), weapon: String(x.weapon_id), target: String(x.target_id), models: (x.attacking_models as unknown[]).map(String) })) };
    case 'SKIP_UNIT': return { kind: 'pass', unit };
    case 'USE_EPIC_CHALLENGE': return { kind: 'use', unit, cp: -1 }; // 15.03
    case 'USE_COUNTER_OFFENSIVE': return { kind: 'use', unit, cp: -2 }; // 15.12
    case 'DECLINE_EPIC_CHALLENGE':
    case 'DECLINE_COUNTER_OFFENSIVE': return { kind: 'decline' };
    case 'END_PILE_IN':
    case 'END_CONSOLIDATION':
    case 'END_FIGHT': return { kind: 'end' };
    default: return null;
  }
}

const facing = (w: World, b: Body): Body[] => [...w.bodies.values()].filter((x) => x.owner !== b.owner && x.where === 'table' && engaged(b, x));

function actOf({ world, seat }: Sight, plan: Plan): Act {
  const p = plan as FightPlan;
  // a character of an Attached unit may be the one that is asked about
  const b = p.unit === undefined ? undefined : world.bodies.get(p.unit) ?? [...world.bodies.values()].find((x) => x.parts.includes(p.unit!));
  if (!b) return { kind: p.kind, unit: null, targets: [], after: world };
  if (p.to) {
    const at = placed(b, b.models.map((m) => p.to![m.unit === b.id ? String(m.index) : `${m.unit}:${m.index}`] ?? m.base));
    const after = withBodies(world, [[b.id, at]]);
    return { kind: p.kind, unit: b.id, targets: [...facing(after, at).map((d): ActTarget => ({ unit: d.id })), ...(p.objective ? [{ objective: p.objective }] : [])], after };
  }
  if (p.blows) {
    const hits = new Map<Body, Damage>();
    const sent = new Map<Body, number>();
    for (const s of p.blows) {
      // the game takes a melee weapon by its name and by the id it makes of that
      const [d, weapon] = [world.bodies.get(s.target), b.stats.melee.find((c) => c.unit === (s.unit ?? c.unit) && (c.weapon.id === s.weapon || generateWeaponId(c.weapon.id, 'Melee') === s.weapon))?.weapon];
      if (!d || !weapon) continue;
      hits.set(d, addDamage(hits.get(d) ?? NO_DAMAGE, damageOf(weapon, s.models.length, asTarget(d), { charged: Boolean(b.flags.charged_this_turn) })));
      sent.set(d, (sent.get(d) ?? 0) + s.models.length);
    }
    const all = [...sent.values()].reduce((x, y) => x + y, 0);
    return {
      kind: p.kind, unit: b.id, targets: [...hits].map(([d, damage]): ActTarget => ({ unit: d.id, sent: sent.get(d)! / all, damage })),
      after: withBodies(world, [[b.id, { ...b, flags: { ...b.flags, has_fought: true } }], ...[...hits].map(([d, damage]) => [d.id, harmed(d, damage.mean)] as const)]),
    };
  }
  return { kind: p.kind, unit: b.id, targets: facing(world, b).map((d): ActTarget => ({ unit: d.id })), after: p.cp === undefined ? world : { ...world, cp: { ...world.cp, [seat]: world.cp[seat] + p.cp } } };
}

const card: ActCard = { phase: 'fight', kinds: KINDS, more: [], battle: false, actOf };
export const fightPart: ActPart = { card, expert: (o) => choosing(fightExpert, fightPlan, o) };
