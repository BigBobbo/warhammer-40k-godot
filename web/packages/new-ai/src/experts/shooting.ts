// The shooting expert: weighs up the whole army's shooting, then commits one unit: shoot (guns may
// split), do an action, or hold fire. Also Fire Overwatch, and saving wounds when shot at.
import { expandGunCopies, gunList, gunsLeft } from '@w40k/engine/rules';
import type { Decision } from '@w40k/net';
import { previewEnv } from '@w40k/engine/preview/shooting';
import { getPendingStratagemWindow } from '@w40k/engine/engine/windows';
import { hasFiredOneShot, isMonsterOrVehicle } from '@w40k/engine/weapons';
import { getEligibleShooterModels, getEligibleTargets, validateBlastTargeting } from '@w40k/engine/targeting';
import { addDamage, NO_DAMAGE } from '../facts/attack.ts';
import type { Damage, Weapon } from '../facts/attack.ts';
import { aimer } from '../facts/aimed.ts';
import { PX } from '../facts/geometry.ts';
import { bestVolley, bodyGap, ENGAGED } from '../facts/threat.ts';
import { asTarget, has, isBig, onTable, withBodies } from '../facts/world.ts';
import type { Body } from '../facts/world.ts';
import { bestActs, harmed } from '../acts/part.ts';
import type { Idea } from '../acts/part.ts';
import type { ActModel, Plan } from '../models/general-action.ts';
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
  const big = mixes(look, b);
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

// 03.03 / 19.03: a model has only its own keywords, so an attached MONSTER does not let the others mix pistols and guns.
// The engine asks the unit's own (bodyguard) keywords; b.stats has those of every attached unit as well.
const mixes = (look: Look, b: Body): boolean => (((look.rules.state as Dict).units[b.id]?.meta?.keywords ?? []) as string[]).some((k) => ['MONSTER', 'VEHICLE'].includes(String(k).toUpperCase()));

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

/** `rest`: targets beyond the two with split outcomes are hurt by what is expected. Today's expert leaves them as they are. */
function fire(look: Look, b: Body, plan: readonly Aim[], rest = false): Option {
  const dealt = new Map<Body, Damage>();
  for (const a of plan) dealt.set(a.target, addDamage(dealt.get(a.target) ?? NO_DAMAGE, a.damage));
  const shot: Body = { ...b, flags: { ...b.flags, has_shot: true }, revealed: true }; // 13.09: whoever shoots is not hidden in the next turn
  // the biggest target decides the split outcomes, the others are taken as expected
  const hits = [...dealt].sort((x, y) => y[1].mean / y[0].wounds - x[1].mean / x[0].wounds);
  let outcomes = [{ p: 1, world: look.world }];
  for (const [d, dmg] of hits.slice(0, 2)) outcomes = outcomes.flatMap((o) => outcomesOf(o.world, d, dmg).map((x) => ({ p: o.p * x.p, world: x.world })));
  if (rest && hits.length > 2) outcomes = outcomes.map((o) => ({ p: o.p, world: withBodies(o.world, hits.slice(2).map(([d, dmg]) => [d.id, harmed(d, dmg.mean)] as const)) }));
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

// ── for the trained shooting model (.llm/new-ai-plans/shooting.md) ──────
// The list of moves: every legal way (or a fair grid of them) to hand a unit's guns to targets, holding its fire, its actions and
// Explosives. Nothing here puts a worth on a move: the model scores, the judge picks.

/** Which models fire which weapon at whom. */
export interface Shot { readonly weapon: string; readonly target: string; readonly models: readonly string[] }
export type ShootingKind = 'shoot' | 'action' | 'hold' | 'explosives' | 'overwatch' | 'no overwatch' | 'end';
/** `name`: the action; `vp`: the points it brings if the turn goes on as the table stands. */
export type ShootingPlan = Plan & { readonly kind: ShootingKind; readonly unit?: string; readonly shots?: readonly Shot[]; readonly target?: string; readonly name?: string; readonly vp?: number };

/** What an option is, as a plan; null: it only moves things along. */
export function shootingPlan(o: Option): ShootingPlan | null {
  const a = o.actions[0] ?? {};
  const unit = String(a.actor_unit_id ?? a.unit_id ?? '');
  switch (a.type) {
    case 'SHOOT': return { kind: 'shoot', unit, shots: ((a.payload?.assignments ?? []) as Dict[]).map((x) => ({ weapon: String(x.weapon_id), target: String(x.target_unit_id), models: (x.model_ids as unknown[]).map(String) })) };
    case 'START_ACTION':
    case 'PERFORM_SECONDARY_ACTION': return { kind: 'action', unit, target: String(a.payload?.target_id ?? a.payload?.location ?? ''), name: String(a.payload?.action_name ?? a.type), vp: a.payload?.on_track === false ? 0 : Number(a.payload?.vp_value ?? 0) };
    case 'USE_STRATAGEM': return a.stratagem_id === 'explosives' ? { kind: 'explosives', unit: String(a.target_unit_id), target: String(a.context?.enemy_unit_id) } : null;
    case 'SKIP_UNIT': return { kind: 'hold', unit };
    case 'END_SHOOTING': return { kind: 'end' };
    case 'USE_FIRE_OVERWATCH': return { kind: 'overwatch', unit, target: String(a.payload?.enemy_unit_id ?? a.enemy_unit_id) };
    case 'DECLINE_FIRE_OVERWATCH':
    case 'DECLINE_WINDOW_STRATAGEM': return { kind: 'no overwatch' };
    case 'USE_WINDOW_STRATAGEM': return String(a.stratagem_id).startsWith('fire_overwatch') ? { kind: 'overwatch', unit: String(a.target_unit_id), target: String(a.context?.secondary_id) } : null;
    default: return null;
  }
}

/** How many ways to share one unit's guns are listed at most. */
export const LIMIT = 100;
/** How often a gun of a random plan stays silent. */
const SILENT = 0.1;

/** One gun of one model and everything it may do. A model named once fires every copy it carries (GUN-COPIES), so its copies go together:
 *  aiming them at different targets is not on the list, only among the random moves. */
interface Gun { readonly model: string; readonly gun: string; readonly at: Aim[] }

function gunsOf(all: readonly Aim[]): Gun[] {
  const out = new Map<string, Gun>();
  for (const a of all) for (const model of a.models) {
    const key = `${model}|${a.weapon.gun}`;
    let g = out.get(key);
    if (!g) out.set(key, (g = { model, gun: a.weapon.gun, at: [] }));
    g.at.push(a);
  }
  return [...out.values()];
}

/** Hand-outs: for each gun the aim it takes, or null for silent. */
type Hand = readonly (readonly [Gun, Aim | null])[];

/** 24.07 as the rules check it: by the unit itself. An attached MONSTER does not exempt its bodyguard, as isBig() would. */
const exempt = (look: Look, b: Body): boolean => isMonsterOrVehicle((look.rules.state as Dict).units[b.id] as Dict);

/** The models that must choose (24.07): they have both [CLOSE-QUARTERS] profiles and others, and are no MONSTER or VEHICLE. */
function choosers(big: boolean, guns: readonly Gun[]): Set<string> {
  if (big) return new Set();
  const having = (cq: boolean): Set<string> => new Set(guns.filter((g) => g.at.some((a) => a.weapon.closeQuarters === cq)).map((g) => g.model));
  const others = having(false);
  return new Set([...having(true)].filter((m) => others.has(m)));
}

/** A gun with only its profiles of one of the two kinds: one gun may have both (a pistol mode and an aimed one). */
const only = (g: Gun, cq: boolean): Gun => ({ ...g, at: g.at.filter((a) => a.weapon.closeQuarters === cq) });

/** 24.07: a model fires its [CLOSE-QUARTERS] weapons or its others; a MONSTER or VEHICLE may fire both. The unit-wide choices. */
function sides(big: boolean, guns: readonly Gun[]): Gun[][] {
  const both = choosers(big, guns);
  if (both.size === 0) return [[...guns]];
  return [false, true].map((cq) => guns.map((g) => (both.has(g.model) ? only(g, cq) : g)).filter((g) => g.at.length > 0));
}

/** Guns that are the same and may do the same are interchangeable. */
function alike(guns: readonly Gun[]): Gun[][] {
  const out = new Map<string, Gun[]>();
  for (const g of guns) {
    const key = `${g.gun}|${g.at.map((a) => `${a.weapon.id}>${a.target.id}`).sort().join()}`;
    const l = out.get(key);
    if (l) l.push(g); else out.set(key, [g]);
  }
  return [...out.values()];
}

const choose2 = (n: number, k: number): number => { let v = 1; for (let i = 1; i <= k; i++) v = (v * (n - k + i)) / i; return Math.round(v); };

/** Every way: for each group, how many of its guns take each of its aims (the rest stay silent). */
function every(groups: readonly Gun[][]): Hand[] {
  let out: Hand[] = [[]];
  for (const group of groups) {
    const at = group[0]!.at;
    const ways: Hand[] = [];
    const deal = (from: number, used: number, hand: Hand): void => {
      if (from === at.length) { ways.push([...hand, ...group.slice(used).map((g) => [g, null] as const)]); return; }
      for (let n = group.length - used; n >= 0; n--) deal(from + 1, used + n, [...hand, ...group.slice(used, used + n).map((g) => [g, g.at.find((a) => a.weapon.id === at[from]!.weapon.id && a.target === at[from]!.target)!] as const)]);
    };
    deal(0, 0, []);
    out = out.flatMap((h) => ways.map((w) => [...h, ...w]));
  }
  return out;
}

/** A fair part of the ways, where all of them are too many: by rule, never by a worth. */
function grid(groups: readonly Gun[][]): Hand[] {
  const targets = [...new Set(groups.flatMap((g) => g[0]!.at.map((a) => a.target)))];
  const profiles = Math.max(...groups.map((g) => Math.max(...targets.map((t) => g[0]!.at.filter((a) => a.target === t).length))));
  /** The aim of a gun at the first of these targets it can reach, with its p-th profile there. */
  const aim = (g: Gun, order: readonly Body[], p: number): Aim | null => {
    for (const t of order) { const at = g.at.filter((a) => a.target === t); if (at.length > 0) return at[p % at.length]!; }
    return null;
  };
  const all = (order: readonly Body[], p: number): Hand => groups.flat().map((g) => [g, aim(g, order, p)] as const);
  const whole: Hand[] = [];
  const pairs: Hand[] = [];
  const splits: Hand[] = [];
  const silent: Hand[] = [];
  for (let p = 0; p < profiles; p++) for (const t of targets) {
    whole.push(all([t], p)); // only at it
    for (const u of targets) if (u !== t) pairs.push(all([t, u], p)); // what cannot reach it goes elsewhere
  }
  for (const t of targets) for (const u of targets) if (u !== t) for (const group of groups) {
    for (let k = 1; k < group.length; k++) splits.push(groups.flat().map((g) => {
      const i = group.indexOf(g);
      return [g, aim(g, i >= 0 && i < k ? [u, t] : [t, u], 0)] as const;
    }));
    if (group.length === 1) splits.push(groups.flat().map((g) => [g, aim(g, group[0] === g ? [u, t] : [t, u], 0)] as const));
  }
  for (const t of targets) for (const group of groups) silent.push(groups.flat().map((g) => [g, group.includes(g) ? null : aim(g, [t, ...targets], 0)] as const));
  // one of each kind in turn, so that a cap cuts all of them alike
  const lists = [whole, pairs, splits, silent];
  const out: Hand[] = [];
  for (let i = 0; i < Math.max(...lists.map((l) => l.length)); i++) for (const l of lists) if (l[i]) out.push(l[i]!);
  return out;
}

/** The rows of a hand-out, by weapon and target. */
function rows(hand: Hand): Aim[] {
  const out = new Map<string, Aim>();
  for (const [g, a] of hand) {
    if (!a) continue;
    const key = `${a.weapon.id}>${a.target.id}`;
    const row = out.get(key);
    if (row) (row.models as string[]).push(g.model); else out.set(key, { ...a, models: [g.model] });
  }
  return [...out.values()];
}

const keyOfRows = (l: readonly Aim[]): string => l.map((a) => `${a.weapon.id}>${a.target.id}x${a.models.length}`).sort().join();

/** The plans as options. What each is expected to do is worked out only when somebody asks. */
function firing(look: Look, b: Body, plans: readonly Aim[][]): Option[] {
  const volley = aimer(previewEnv(look.rules.ctx, look.rules.state as Dict), b.id);
  const done = new Map<string, Damage>();
  /** `guns`: one id for every gun of the row that fires. The row itself keeps the ids as the plan names them. */
  const exactly = (a: Aim, guns: readonly string[]): Aim => {
    const key = `${a.weapon.id}>${a.target.id}>${guns.join()}`;
    let damage = done.get(key);
    if (!damage) done.set(key, (damage = volley(a.target.id, a.weapon, guns, asTarget(a.target), bodyGap(b, a.target) / PX <= a.weapon.range / 2)));
    return { ...a, damage };
  };
  return plans.map((plan) => {
    const counted = (): Dict[] => expandGunCopies(plan.map((a) => ({ weapon_id: a.weapon.id, target_unit_id: a.target.id, model_ids: [...a.models] })), b.id, look.rules.state as Dict);
    const names = [...new Set(plan.map((a) => a.target.name))].join(' and ');
    const assignments = plan.map((a) => ({ weapon_id: a.weapon.id, target_unit_id: a.target.id, model_ids: [...a.models] }));
    let outcomes: Option['outcomes'] | null = null;
    return { by: NAME, label: `${b.name} shoots ${names}`, unit: b.id, actions: [{ type: 'SHOOT', actor_unit_id: b.id, player: look.seat, payload: { assignments } }], get outcomes() { return (outcomes ??= fire(look, b, counted().map((c, i) => exactly(plan[i]!, c.model_ids as string[])), true).outcomes); } };
  });
}

/** The ways the model may share a unit's guns. */
export function shotIdeas(look: Look, b: Body): Option[] {
  const plans = new Map<string, Aim[]>();
  const choices = sides(exempt(look, b), gunsOf(aims(look, b))).filter((g) => g.length > 0);
  for (const guns of choices) {
    const groups = alike(guns);
    const ways = groups.reduce((n, g) => n * choose2(g.length + g[0]!.at.length, g[0]!.at.length), 1);
    let left = Math.ceil(LIMIT / choices.length);
    for (const hand of ways <= left ? every(groups) : grid(groups)) {
      const plan = rows(hand);
      const key = keyOfRows(plan);
      if (plan.length === 0 || plans.has(key)) continue;
      plans.set(key, plan);
      if (--left === 0) break;
    }
  }
  return firing(look, b, [...plans.values()]);
}

/** Legal ways to share the guns by chance: every model its own side of 24.07, every gun any of its aims, now and then silent. A model with several
 *  copies of a gun sometimes aims each on its own (04.02: named once it fires them all, named once a copy each goes where it is named). */
export function anyShots(look: Look, b: Body, count: number, random: () => number): Option[] {
  const guns = gunsOf(aims(look, b));
  if (guns.length === 0) return [];
  const plans: Aim[][] = [];
  const both = choosers(exempt(look, b), guns);
  for (let i = 0; i < count; i++) {
    const close = new Map<string, boolean>();
    for (const m of both) close.set(m, random() < 0.3);
    const plan = rows(guns.flatMap((g): Hand => {
      const at = both.has(g.model) ? only(g, close.get(g.model)!).at : g.at;
      if (at.length === 0 || random() < SILENT) return [[g, null]];
      const any = (): Aim => at[Math.floor(random() * at.length)]!;
      const copies = gunsLeft(look.rules.state as Dict, b.id, g.model, at[0]!.weapon.id);
      return copies > 1 && random() < 0.5 ? Array.from({ length: copies }, () => [g, any()] as const) : [[g, any()]];
    }));
    if (plan.length > 0) plans.push(plan);
  }
  return firing(look, b, plans);
}

/** 15.05 Explosives at every enemy the rules allow. */
function explosives(look: Look, b: Body): Option[] {
  if (!(has(b, 'GRENADES') || has(b, 'EXPLOSIVES')) || look.world.cp[look.seat] < 1) return [];
  const out: Option[] = [];
  for (const e of enemies(look)) {
    if (!onTable(e) || bodyGap(b, e) / PX > 8.5) continue;
    const actions = [{ type: 'USE_STRATAGEM', stratagem_id: 'explosives', target_unit_id: b.id, context: { enemy_unit_id: e.id }, player: look.seat }];
    if (!look.rules.rehearse(actions).ok) continue;
    const world = { ...look.world, cp: { ...look.world.cp, [look.seat]: look.world.cp[look.seat] - 1 } };
    out.push({ by: NAME, label: `${b.name} throws explosives at ${e.name}`, unit: b.id, actions, outcomes: outcomesOf(world, e, { mean: 3, variance: 1.5 }) });
  }
  return out;
}

/** Holding this unit's fire (it gives up its shooting and its action, and stays hidden). */
export const holdIdea = (look: Look, b: Body): Option => ({ ...step(look, NAME, `${b.name} holds its fire`, [{ type: 'SKIP_UNIT', actor_unit_id: b.id, player: look.seat }], look.world), unit: b.id });

/** An action: the points go into the expected battle, so that the judge sees them. */
function actionIdea(look: Look, b: Body, a: Dict): Option {
  const option = step(look, NAME, `${b.name}: ${String(a.payload?.action_name ?? a.type)}`, [clean(a, look.seat)], look.world);
  const vp = shootingPlan(option)!.vp!;
  const world = { ...look.world, vp: { ...look.world.vp, [look.seat]: look.world.vp[look.seat] + vp } };
  return { ...option, unit: b.id, outcomes: [{ p: 1, world }] };
}

/** The units that may do something of their own now. */
export function actors(look: Look): Body[] {
  const ids = look.offers.filter((a) => a.type === 'SELECT_SHOOTER' || a.type === 'START_ACTION' || a.type === 'PERFORM_SECONDARY_ACTION').map((a) => String(a.actor_unit_id));
  return [...new Set(ids)].flatMap((id) => look.world.bodies.get(id) ?? []);
}

/** Everything one unit may do besides sharing its guns. */
export function otherIdeas(look: Look, b: Body): Option[] {
  const out: Option[] = [];
  const mine = look.offers.filter((a) => String(a.actor_unit_id) === b.id);
  if (mine.some((a) => a.type === 'SKIP_UNIT')) out.push(holdIdea(look, b));
  // the same action is offered in two ways; START_ACTION names the place
  const started = new Set(mine.filter((a) => a.type === 'START_ACTION').map((a) => String(a.payload?.action_name).toLowerCase()));
  for (const a of mine) if (a.type === 'START_ACTION' || (a.type === 'PERFORM_SECONDARY_ACTION' && !started.has(String(a.payload?.action_name).toLowerCase()))) out.push(actionIdea(look, b, a));
  if (mine.some((a) => a.type === 'SELECT_SHOOTER')) out.push(...explosives(look, b));
  return out;
}

const ideasOf = (l: readonly Option[]): Idea[] => l.map((option) => ({ plan: shootingPlan(option)!, option }));

// ── Fire Overwatch (15.08), asked in the enemy's turn ───────────────────

/** What its guns are expected to do in snap shooting, every copy counted (GUN-COPIES): bestVolley() names each model once. */
export function snapVolley(state: Dict, b: Body, e: Body): Damage {
  return bestVolley(b, e, bodyGap(b, e) / PX, { sixes: true }).reduce((sum, x) => {
    const models = b.stats.ranged.find((c) => c.weapon === x.weapon && c.unit === x.unit)!.models;
    const k = gunList(state, b.id, x.weapon.id, models.map((m) => (x.unit === b.id ? m : `${x.unit}:${m}`))).length / models.length;
    return addDamage(sum, { mean: x.damage.mean * k, variance: x.damage.variance * k });
  }, NO_DAMAGE);
}

/** The window that offers Fire Overwatch and nothing else. */
export const isOverwatch = (d: Decision): boolean => {
  const offers = (d.data?.offers ?? []) as Dict[];
  return d.kind === 'stratagem_window' && offers.length > 0 && offers.every((o) => String(o.stratagem_id).startsWith('fire_overwatch'));
};

/** Not now, and every unit the window names at every enemy it may shoot at (all of them, not the first few). */
export function overwatchIdeas(look: Look, d: Decision): Option[] {
  const open = (getPendingStratagemWindow(look.rules.state) ?? d.data) as Dict;
  const id = String(open.window_id ?? '');
  const out: Option[] = [step(look, NAME, 'no stratagem', [{ type: 'DECLINE_WINDOW_STRATAGEM', window_id: id, player: d.actingPlayer }])];
  for (const o of (open.offers ?? []) as Dict[]) for (const t of (o.targets ?? []) as Dict[]) {
    const b = look.world.bodies.get(String(t.unit_id));
    if (!b) continue;
    for (const second of (t.secondary?.options ?? []) as Dict[]) {
      const e = look.world.bodies.get(String(second.id));
      if (!e || !onTable(e)) continue;
      const actions = [{ type: 'USE_WINDOW_STRATAGEM', window_id: id, stratagem_id: String(o.stratagem_id), target_unit_id: b.id, context: { secondary_id: e.id }, player: d.actingPlayer }];
      let outcomes: Option['outcomes'] | null = null;
      out.push({ by: NAME, label: `${String(o.name)}: ${b.name}`, unit: b.id, actions, get outcomes() {
        const world = { ...look.world, cp: { ...look.world.cp, [look.seat]: look.world.cp[look.seat] - Number(o.cp_cost ?? 1) } };
        return (outcomes ??= outcomesOf(world, e, snapVolley(look.rules.state as Dict, b, e)));
      } });
    }
  }
  return out;
}

/** The trained model's expert: every unit's moves in one list; the model scores all, the best few go to the judge. */
export function createShootingExpert({ model, keep }: { readonly model: ActModel; readonly keep: number }): Expert {
  return {
    ...shootingExpert,
    name: `${NAME} (${model.name})`,
    claims: isOverwatch,
    answer(look, d) {
      if (!isOverwatch(d)) return shootingExpert.answer!(look, d);
      const ideas = ideasOf(overwatchIdeas(look, d));
      return ideas.length > 1 ? bestActs(look, model, ideas, keep) : ideas.map((i) => i.option);
    },
    suggest(look) {
      const units = actors(look);
      // an extra move or an attack half done is today's business
      if (units.length === 0 || extraMove(look, NAME) || look.offers.some((a) => CARRY_ON.includes(String(a.type)))) return shootingExpert.suggest(look);
      const score = model.scorer(look);
      const kept = new Map<Plan, number>();
      const once = (p: Plan): number => { let v = kept.get(p); if (v === undefined) kept.set(p, (v = score(p))); return v; };
      const all: Idea[] = [];
      let worth = false;
      for (const b of units) {
        const ideas = ideasOf([...shotIdeas(look, b), ...otherIdeas(look, b)]);
        const held = once({ kind: 'hold', unit: b.id });
        for (const i of ideas) if (i.plan.kind !== 'hold' && once(i.plan) > held) worth = true;
        all.push(...ideas);
      }
      // the phase is ended only when no unit has anything the model likes better than holding its fire
      if (!worth && look.offers.some((a) => a.type === 'END_SHOOTING')) return [step(look, NAME, 'end shooting', [{ type: 'END_SHOOTING', player: look.seat }])];
      return bestActs(look, { ...model, scorer: () => once }, all, keep);
    },
  };
}
