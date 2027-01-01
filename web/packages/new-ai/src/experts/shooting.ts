// The shooting expert: weighs up the whole army's shooting, then commits one unit: shoot (guns may
// split), do an action, or hold fire. Also Fire Overwatch, and saving wounds when shot at.
import { gunList } from '@w40k/engine/rules';
import type { Decision } from '@w40k/net';
import { previewEnv } from '@w40k/engine/preview/shooting';
import { hasFiredOneShot } from '@w40k/engine/weapons';
import { getEligibleShooterModels, getEligibleTargets, validateBlastTargeting } from '@w40k/engine/targeting';
import { addDamage, NO_DAMAGE } from '../facts/attack.ts';
import type { Damage, Weapon } from '../facts/attack.ts';
import { aimer } from '../facts/aimed.ts';
import { PX } from '../facts/geometry.ts';
import { bestVolley, bodyGap, ENGAGED } from '../facts/threat.ts';
import { asTarget, onTable } from '../facts/world.ts';
import type { Body } from '../facts/world.ts';
import type { Dict } from '../position.ts';
import { extraMove } from './extra.ts';
import { doctrines, enemies, flag, outcomesOf, Prices, step } from './shared.ts';
import { windowOptions } from './stratagems.ts';
import type { Expert, Look, Option } from './types.ts';

const NAME = 'shooting';

/** Actions that only move an attack along; whoever may send them does so at once. */
const CARRY_ON = ['ALLOCATE_SAVES', 'APPLY_SAVES', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'CONTINUE_SEQUENCE', 'COMPLETE_SHOOTING_FOR_UNIT', 'RESOLVE_SHOOTING', 'CONFIRM_TARGETS'];

export const shootingExpert: Expert = {
  name: NAME,
  suggest(look) {
    const extra = extraMove(look, NAME);
    if (extra) return extra;
    for (const t of CARRY_ON) {
      const a = look.offers.find((o) => o.type === t);
      if (a) return [step(look, NAME, 'carry on', [t === 'APPLY_SAVES' ? { type: 'ALLOCATE_SAVES', payload: {}, player: look.seat } : clean(a, look.seat)])];
    }
    const prices = new Prices(look);
    const out: Option[] = [];
    for (const a of look.offers) {
      const id = String(a.actor_unit_id ?? a.grenade_unit_id ?? '');
      const b = look.world.bodies.get(id);
      if (a.type === 'SELECT_SHOOTER' && b) out.push(...shots(look, prices, b));
      else if ((a.type === 'PERFORM_SECONDARY_ACTION' || a.type === 'START_ACTION') && b) out.push(action(look, prices, b, a));
      else if (a.type === 'END_SHOOTING') out.push(step(look, NAME, 'end shooting', [{ type: 'END_SHOOTING', player: look.seat }]));
    }
    return out;
  },
  answer(look, d) {
    return d.kind === 'fire_overwatch' ? overwatch(look, d) : windowOptions(look, d, NAME);
  },
};

function clean(a: Dict, player: number): Dict {
  const { description: _d, ...rest } = a;
  return { ...rest, player: rest.player ?? player };
}

// ── one unit's shooting ─────────────────────────────────────────────────

export interface Aim { readonly weapon: Weapon; readonly models: readonly string[]; readonly damage: Damage; readonly target: Body }

/** Every gun the unit may fire, at every unit it may fire it at, as the engine allows. */
export function aims(look: Look, b: Body): Aim[] {
  const { rules } = look;
  const env = previewEnv(rules.ctx, rules.state as Dict);
  const deps = env.targeting;
  const volley = aimer(env, b.id);
  const me = (rules.state as Dict).units[b.id] as Dict;
  const targets = getEligibleTargets(b.id, rules.state as Dict, deps) as Dict;
  const byId = new Map<string, Weapon>();
  for (const c of b.stats.ranged) byId.set(c.weapon.id, c.weapon);
  const running = flag(b, 'advanced') && !flag(b, 'effect_advance_and_shoot') && !doctrines(look, b).includes('devastator'); // 09.06: [ASSAULT] weapons only
  const out: Aim[] = [];
  for (const [tid, t] of Object.entries(targets)) {
    const d = look.world.bodies.get(tid);
    if (!d || !onTable(d)) continue;
    for (const wid of (t.weapons_in_range ?? []) as string[]) {
      const weapon = byId.get(wid);
      if (!weapon || (running && !weapon.assault) || !validateBlastTargeting(b.id, tid, wid, rules.state as Dict, deps).valid) continue;
      // 10.06, 24.05: no [BLAST] at a unit any of ours is locked with, this one included
      if (weapon.blast > 0 && [...look.world.bodies.values()].some((f) => f.owner === b.owner && onTable(f) && bodyGap(f, d) <= ENGAGED + (f.models[0].base.round && d.models[0].base.round ? 0 : 0.15 * PX))) continue; // ovals read up to 0.14" too far apart
      // 24.26: a [ONE SHOT] weapon "can only be selected to make attacks with once per battle"
      const models = getEligibleShooterModels(b.id, wid, tid, rules.state as Dict, deps).eligible.map(String).filter((m) => !weapon.oneShot || !hasFiredOneShot(me, m, wid));
      if (models.length === 0) continue;
      out.push({ weapon, models, damage: volley(tid, weapon, gunList(rules.state as Dict, b.id, weapon.id, models), asTarget(d), bodyGap(b, d) / PX <= weapon.range / 2), target: d });
    }
  }
  return out;
}

function shots(look: Look, prices: Prices, b: Body): Option[] {
  const all = aims(look, b);
  if (all.length === 0) return [];
  // 03.03 / 19.03: a model has only its own keywords, so an attached MONSTER does not let the others mix pistols and guns.
  // The engine asks the unit's own (bodyguard) keywords; b.stats has those of every attached unit as well.
  const big = (((look.rules.state as Dict).units[b.id]?.meta?.keywords ?? []) as string[]).some((k) => ['MONSTER', 'VEHICLE'].includes(String(k).toUpperCase()));
  const targets = [...new Set(all.map((a) => a.target))];
  const seen = new Set<string>();
  const out: Option[] = [];
  // aim everything at each target in turn; guns that cannot reach it take their own best target
  for (const main of targets) {
    for (const split of [false, true]) {
      const plan = choose(prices, all, main, split, big);
      if (plan.length === 0) continue;
      const key = plan.map((a) => `${a.weapon.id}>${a.target.id}`).sort().join();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(fire(look, b, plan));
    }
  }
  // every way to share the guns between two targets: the strongest one, two, … guns at the first, the rest at the second
  if (look.wide > 1) {
    const guns = [...new Set([...all].sort((x, y) => y.damage.mean - x.damage.mean).map((a) => a.weapon.gun))];
    for (const one of targets) for (const two of targets) for (let n = 1; one !== two && n < guns.length; n++) {
      const first = new Set(guns.slice(0, n));
      const plan = choose(prices, all.filter((a) => a.target === (first.has(a.weapon.gun) ? one : two)), one, false, big);
      const key = plan.map((a) => `${a.weapon.id}>${a.target.id}`).sort().join();
      if (plan.length === 0 || seen.has(key)) continue;
      seen.add(key);
      out.push(fire(look, b, plan));
    }
  }
  return out;
}

/** One target per gun. With `split`, a gun only joins in while the target is still likely to live. */
export function choose(prices: Prices, all: readonly Aim[], main: Body, split: boolean, big: boolean): Aim[] {
  const guns = new Map<string, Aim[]>();
  for (const a of all) guns.set(a.weapon.gun, [...(guns.get(a.weapon.gun) ?? []), a]);
  const dealt = new Map<Body, Damage>();
  const plan: Aim[] = [];
  const gain = (a: Aim): number => { const had = dealt.get(a.target) ?? NO_DAMAGE; return prices.hit(a.target, addDamage(had, a.damage)) - prices.hit(a.target, had); };
  const order = [...guns.values()].sort((x, y) => Math.max(...y.map((a) => a.damage.mean)) - Math.max(...x.map((a) => a.damage.mean)));
  for (const options of order) {
    const at = options.filter((a) => a.target === main);
    const pool = at.length > 0 && !split ? at : options;
    let top: Aim | null = null;
    let high = 0;
    for (const a of pool) { const g = gain(a) * (a.target === main ? 1.02 : 1); if (g > high) { high = g; top = a; } }
    if (!top) continue;
    plan.push(top);
    dealt.set(top.target, addDamage(dealt.get(top.target) ?? NO_DAMAGE, top.damage));
  }
  if (!plan.some((a) => a.target === main)) return [];
  if (big) return plan;
  // 24.07: a model fires its [CLOSE-QUARTERS] weapons or its other guns, never both
  const cq = plan.filter((a) => a.weapon.closeQuarters);
  const rest = plan.filter((a) => !a.weapon.closeQuarters);
  if (cq.length === 0 || rest.length === 0) return plan;
  const sum = (l: Aim[]): number => l.reduce((s, a) => s + prices.hit(a.target, a.damage), 0);
  const [keep, other] = sum(cq) > sum(rest) ? [cq, rest] : [rest, cq];
  const busy = new Set(keep.flatMap((a) => a.models));
  return [...keep, ...other.map((a) => ({ ...a, models: a.models.filter((m) => !busy.has(m)) })).filter((a) => a.models.length > 0)];
}

function fire(look: Look, b: Body, plan: readonly Aim[]): Option {
  const dealt = new Map<Body, Damage>();
  for (const a of plan) dealt.set(a.target, addDamage(dealt.get(a.target) ?? NO_DAMAGE, a.damage));
  const shot: Body = { ...b, flags: { ...b.flags, has_shot: true }, revealed: true }; // 13.09: whoever shoots is not hidden in the next turn
  // the biggest target decides the split outcomes, the others are taken as expected
  const hits = [...dealt].sort((x, y) => y[1].mean / y[0].wounds - x[1].mean / x[0].wounds);
  let outcomes = [{ p: 1, world: look.world }];
  for (const [d, dmg] of hits.slice(0, 2)) outcomes = outcomes.flatMap((o) => outcomesOf(o.world, d, dmg).map((x) => ({ p: o.p * x.p, world: x.world })));
  outcomes = outcomes.map((o) => ({ p: o.p, world: { ...o.world, bodies: new Map(o.world.bodies).set(b.id, shot) } }));
  const assignments = plan.map((a) => ({ weapon_id: a.weapon.id, target_unit_id: a.target.id, model_ids: [...a.models] }));
  return { by: NAME, label: `${b.name} shoots ${hits.map(([d]) => d.name).join(' and ')}`, actions: [{ type: 'SHOOT', actor_unit_id: b.id, player: look.seat, payload: { assignments } }], outcomes };
}

/** An action (11.07): points instead of shooting. The points count when it completes at the end of the turn. */
function action(look: Look, prices: Prices, b: Body, a: Dict): Option {
  // an action that would not complete as the table stands (on_track false) needs the turn to go right first
  // a marker that stays on the table goes on paying in the turns to come
  const later = Number(a.payload?.vp_later ?? 0) * 0.7 * Math.max(0, 5 - look.world.round);
  const vp = (Number(a.payload?.vp_value ?? 2) + later) * (a.payload?.on_track === false ? 0.15 : 0.9);
  const paid = look.judge.winChance(look.world, look.seat, vp) - prices.now;
  return step(look, NAME, `${b.name}: ${String(a.payload?.action_name ?? a.type)}`, [clean(a, look.seat)], look.world, paid);
}

// ── Fire Overwatch (15.08): one unit, only sixes hit ────────────────────

function overwatch(look: Look, d: Decision): Option[] {
  const prices = new Prices(look);
  const out: Option[] = [step(look, NAME, 'no Fire Overwatch', [{ type: 'DECLINE_FIRE_OVERWATCH', player: d.actingPlayer }])];
  const targetId = String(d.data.enemy_unit_id ?? '');
  const ids = ((d.data.eligible_units ?? []) as (Dict | string)[]).map((u) => (typeof u === 'string' ? u : String(u.unit_id)));
  for (const id of ids) {
    const b = look.world.bodies.get(id);
    if (!b) continue;
    for (const e of targetId ? [look.world.bodies.get(targetId)] : enemies(look)) {
      if (!e || !onTable(e)) continue;
      const g = bodyGap(b, e) / PX;
      if (g > 24) continue;
      const dmg = bestVolley(b, e, g, { sixes: true }).reduce((s, x) => addDamage(s, x.damage), NO_DAMAGE);
      if (dmg.mean <= 0.2) continue;
      out.push({ by: NAME, label: `Fire Overwatch: ${b.name}`, actions: [{ type: 'USE_FIRE_OVERWATCH', actor_unit_id: id, unit_id: id, enemy_unit_id: e.id, player: d.actingPlayer, payload: { shooter_unit_id: id, enemy_unit_id: e.id } }], outcomes: outcomesOf(look.world, e, dmg).map((o) => ({ ...o, bonus: -prices.command() })) });
    }
  }
  return out;
}
