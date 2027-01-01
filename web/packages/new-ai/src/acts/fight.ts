// The fight model's moves (.llm/new-ai-phase-models.md): what a plan is, and what it is expected to lead to.
// The lists of moves and the expert that plays with the model are in experts/fight.ts, the lessons in scripts/acts/fight.ts.
import { addDamage, damageOf, NO_DAMAGE } from '../facts/attack.ts';
import type { Damage } from '../facts/attack.ts';
import { engaged } from '../facts/threat.ts';
import { asTarget, placed, withBodies } from '../facts/world.ts';
import type { Body, World } from '../facts/world.ts';
import { generateWeaponId } from '@w40k/engine/data';
import { createFightExpert } from '../experts/fight.ts';
import type { Look, Option } from '../experts/types.ts';
import type { Act, ActCard, ActTarget, Plan, Sight } from '../models/general-action.ts';
import type { Dict } from '../position.ts';
import { harmed } from './part.ts';
import type { ActPart } from './part.ts';

/** Which models strike whom with what. `unit`: whose models they are, in an Attached unit: its leader may carry a weapon of the same name with a profile
 *  of its own (02.04). `weapon`: as the unit's cards name it; the game takes a melee weapon by that name and by the id it makes of it. */
export interface Blow { readonly unit?: string; readonly weapon: string; readonly target: string; readonly models: readonly string[] }
export type FightPlan = Plan & {
  readonly kind: (typeof KINDS)[number]; readonly unit?: string; readonly blows?: readonly Blow[];
  /** Where models end, by "index" for the unit's own and "unit:index" for its characters' (as the game writes them). */
  readonly to?: Readonly<Record<string, { readonly x: number; readonly y: number }>>;
  readonly objective?: string;
  /** Command Points it costs (less than 0). */
  readonly cp?: number;
};

const KINDS = ['pile in', 'overrun', 'consolidate', 'stand', 'fight next', 'strike', 'pass', 'epic challenge', 'counteroffensive', 'decline', 'end'] as const;
/** Command Points a use costs (15.03, 15.12). */
const COST: Readonly<Record<string, number>> = { 'epic challenge': 1, counteroffensive: 2 };

/** What an option of today's expert is, as a plan; null: it only moves things along. */
export function fightPlan(o: Option, look?: Look): FightPlan | null {
  const a = o.actions[0] ?? {};
  const unit = String(a.unit_id ?? a.actor_unit_id ?? '');
  switch (a.type) {
    case 'PILE_IN':
    case 'CONSOLIDATE': {
      const to = (a.movements ?? {}) as Record<string, { x: number; y: number }>;
      if (Object.keys(to).length === 0) return { kind: 'stand', unit };
      const overrun = (look?.rules.state.phase_state as Dict | undefined)?.fight?.overrun_pile_in_unit_11e === unit;
      return { kind: a.type === 'CONSOLIDATE' ? 'consolidate' : overrun ? 'overrun' : 'pile in', unit, to, ...(a.chosen_objective ? { objective: String(a.chosen_objective) } : {}) };
    }
    case 'SELECT_FIGHTER': return { kind: 'fight next', unit };
    case 'ASSIGN_ATTACKS': {
      // the engine is told weapons by another name and models by their place in the unit
      const blows = o.actions.filter((x) => x.type === 'ASSIGN_ATTACKS').map((x: Dict): Blow => {
        const b = look && [...look.world.bodies.values()].find((y) => y.parts.includes(String(x.unit_id)));
        const weapon = b?.stats.melee.find((c) => c.unit === String(x.unit_id) && generateWeaponId(c.weapon.id, 'Melee') === String(x.weapon_id))?.weapon.id ?? String(x.weapon_id);
        return { unit: String(x.unit_id), weapon, target: String(x.target_id), models: (x.attacking_models as unknown[]).map((i) => String((look?.rules.state.units as Dict | undefined)?.[String(x.unit_id)]?.models?.[Number(i)]?.id ?? i)) };
      });
      // the whole unit, as on the model's list, also when only its character strikes: else the lessons hold the same move twice
      const whole = look && [...look.world.bodies.values()].find((y) => y.parts.includes(blows[0]!.unit!));
      return { kind: 'strike', unit: whole?.id ?? blows[0]!.unit!, blows };
    }
    case 'SKIP_UNIT': return { kind: 'pass', unit };
    case 'USE_EPIC_CHALLENGE': return { kind: 'epic challenge', unit };
    case 'USE_COUNTER_OFFENSIVE': return { kind: 'counteroffensive', unit };
    case 'DECLINE_EPIC_CHALLENGE':
    case 'DECLINE_COUNTER_OFFENSIVE': return { kind: 'decline', ...(unit ? { unit } : {}) };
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
    const sent = new Map<Body, Set<string>>();
    for (const s of p.blows) {
      // the game takes a melee weapon by its name and by the id it makes of that
      const [d, weapon] = [world.bodies.get(s.target), b.stats.melee.find((c) => c.unit === (s.unit ?? c.unit) && (c.weapon.id === s.weapon || generateWeaponId(c.weapon.id, 'Melee') === s.weapon))?.weapon];
      if (!d || !weapon) continue;
      hits.set(d, addDamage(hits.get(d) ?? NO_DAMAGE, damageOf(weapon, s.models.length, asTarget(d), { charged: Boolean(b.flags.charged_this_turn) })));
      const who = sent.get(d) ?? new Set<string>();
      for (const m of s.models) who.add(`${s.unit}:${m}`);
      sent.set(d, who);
    }
    return {
      kind: p.kind, unit: b.id, targets: [...hits].map(([d, damage]): ActTarget => ({ unit: d.id, sent: sent.get(d)!.size / b.models.length, damage })),
      after: withBodies(world, [[b.id, { ...b, flags: { ...b.flags, has_fought: true } }], ...[...hits].map(([d, damage]) => [d.id, harmed(d, damage.mean)] as const)]),
    };
  }
  return { kind: p.kind, unit: b.id, targets: facing(world, b).map((d): ActTarget => ({ unit: d.id })), after: COST[p.kind] ? { ...world, cp: { ...world.cp, [seat]: world.cp[seat] - COST[p.kind]! } } : world };
}

const card: ActCard = { phase: 'fight', kinds: KINDS, more: [], battle: false, actOf };
export const fightPart: ActPart = { card, expert: createFightExpert };
