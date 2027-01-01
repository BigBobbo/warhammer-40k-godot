// The fight expert: pile in, who fights next, whom each model strikes, and consolidating. It weighs what
// the enemy will do in reply (units still to fight, 12.04).
import type { Decision } from '@w40k/net';
import { generateWeaponId } from '@w40k/engine/data';
import { fightLegalStrikes, fightMeleeTargetsForComponent } from '@w40k/engine/phases/fight';
import { modelsEngagedWithTarget } from '@w40k/engine/rules/fight';
import { bestActs } from '../acts/part.ts';
import type { Idea } from '../acts/part.ts';
import type { FightPlan } from '../acts/fight.ts';
import type { ActModel } from '../models/general-action.ts';
import { addDamage, chanceToLose, damageOf, NO_DAMAGE } from '../facts/attack.ts';
import type { Damage, Weapon } from '../facts/attack.ts';
import { gap, moveBase, PX } from '../facts/geometry.ts';
import type { Base, Pt } from '../facts/geometry.ts';
import { bodyGap, brawl, engaged, ENGAGED } from '../facts/threat.ts';
import { asTarget, centre, placed, withBodies } from '../facts/world.ts';
import type { Body, Model, World } from '../facts/world.ts';
import { Ground, HAIR } from '../placement/ground.ts';
import type { Spot } from '../placement/ground.ts';
import { coherent } from '../placement/index.ts';
import type { Layout } from '../placement/index.ts';
import type { Dict } from '../position.ts';
import { extraMove } from './extra.ts';
import { enemies, outcomesOf, Prices, step } from './shared.ts';
import { windowOptions } from './stratagems.ts';
import type { Expert, Look, Option } from './types.ts';

const NAME = 'fight';
const CARRY_ON = ['ALLOCATE_SAVES', 'APPLY_MELEE_SAVES', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'ROLL_DICE', 'CONFIRM_AND_RESOLVE_ATTACKS'];

export const fightExpert: Expert = {
  name: NAME,
  suggest(look) {
    const extra = extraMove(look, NAME);
    if (extra) return extra;
    const out: Option[] = [];
    const say = (a: Dict): Dict => { const { description: _d, ...rest } = a; return { ...rest, player: rest.player ?? look.seat }; };
    for (const t of CARRY_ON) {
      const a = look.offers.find((o) => o.type === t);
      if (a) return [step(look, NAME, 'carry on', [t === 'APPLY_MELEE_SAVES' ? { type: 'ALLOCATE_SAVES', payload: {}, player: look.seat } : say(a)])];
    }
    const prices = new Prices(look);
    for (const a of look.offers) {
      const id = String(a.unit_id ?? '');
      const b = look.world.bodies.get(id);
      switch (a.type) {
        case 'PILE_IN': if (b) out.push(...closer(look, b, 'PILE_IN')); break;
        case 'CONSOLIDATE': if (b) out.push(...closer(look, b, 'CONSOLIDATE'), ...toObjective(look, b)); break;
        case 'END_PILE_IN':
        case 'END_CONSOLIDATION':
        case 'END_FIGHT': out.push(step(look, NAME, String(a.type), [say(a)], look.world, -0.0004)); break;
        case 'SELECT_FIGHTER': if (b) out.push(step(look, NAME, `${b.name} fights`, [say(a)], look.world, urgency(look, prices, b))); break;
        case 'ASSIGN_ATTACKS_UI': if (b) return strike(look, b); break;
        case 'DECLINE_SWEEPING_ADVANCE':
        case 'DECLINE_ACROBATIC_ESCAPE': out.push(step(look, NAME, String(a.type), [say(a)])); break;
        default: break;
      }
    }
    return out;
  },
  answer(look, d) {
    if (d.kind === 'epic_challenge') return epic(look, d);
    if (d.kind === 'counter_offensive') return counter(look, d);
    return windowOptions(look, d, NAME, true);
  },
};

const facing = (look: Look, b: Body): Body[] => enemies(look).filter((e) => engaged(b, e));

/** Fighting first matters most for what we would lose by waiting: our damage, and theirs that it prevents. */
function urgency(look: Look, prices: Prices, b: Body): number {
  let top = 0;
  for (const e of facing(look, b)) {
    const dealt = brawl(b, e);
    const saved = e.flags.has_fought ? 0 : chanceToLose(dealt, e.wounds) * -prices.hit(b, brawl(e, b));
    // a unit about to be struck should strike before it dies
    const risk = e.flags.has_fought ? 0 : Math.min(1, brawl(e, b).mean / b.wounds) * 0.5;
    top = Math.max(top, prices.hit(e, dealt) * (1 + risk) + saved);
  }
  return 0.0001 + top;
}

// ── moving 3" ───────────────────────────────────────────────────────────

function moved(b: Body, at: Layout): { movements: Dict } {
  const movements: Dict = {};
  b.models.forEach((m, i) => {
    if (at.paths[i].length < 2) return;
    const key = m.unit === b.id ? String(m.index) : `${m.unit}:${m.index}`;
    movements[key] = { x: at.spots[i].x, y: at.spots[i].y };
  });
  return { movements };
}

/** Pile in (12.03), or an Ongoing / Engaging consolidation (12.08): towards the enemy. */
function closer(look: Look, b: Body, type: 'PILE_IN' | 'CONSOLIDATE'): Option[] {
  const now = facing(look, b);
  const range = type === 'PILE_IN' ? 5 : 3;
  const targets = now.length > 0 ? now : enemies(look).filter((e) => bodyGap(b, e) <= range * PX);
  const stay = step(look, NAME, `${b.name} stands`, [{ type, unit_id: b.id, movements: {}, player: look.seat }], look.world, 0.0001);
  if (targets.length === 0) return [stay];
  const out: Option[] = [stay];
  // an Engaging consolidation starts a fight: only when it is ours to win
  for (const set of look.wide > 1 && now.length === 0 && targets.length > 1 ? [targets, ...targets.map((t) => [t])] : [targets]) out.push(...closing(look, b, type, set, now.length === 0));
  return out;
}

function closing(look: Look, b: Body, type: 'PILE_IN' | 'CONSOLIDATE', targets: readonly Body[], free: boolean): Option[] {
  const out: Option[] = [];
  const seen = new Set<string>();
  // asked for more ideas: also round to either side, forwards and back
  for (let k = 0; k <= (look.wide > 1 ? 4 : 0); k++) {
    const at = look.place.closeIn(b, targets, 3, k === 0 ? undefined : { x: [1, -1, 0, 0][k - 1], y: [0, 0, 1, -1][k - 1] });
    if (!at || seen.has(JSON.stringify(at.spots))) continue;
    seen.add(JSON.stringify(at.spots));
    const there = placed(b, at.spots);
    if (!targets.every((t) => bodyGap(there, t) <= ENGAGED)) continue;
    const reach = (x: Body): number => targets.reduce((s, t) => s + x.models.filter((m) => t.models.some((e) => gap(m.base, e.base) <= ENGAGED)).length, 0);
    let gain = type === 'PILE_IN' ? 0.0005 + 0.002 * (reach(there) - reach(b)) : 0;
    if (type === 'CONSOLIDATE' && free) {
      const prices = new Prices(look);
      gain = Math.max(...targets.map((t) => prices.hit(t, brawl(b, t)) + prices.hit(b, brawl(t, b)) * 1.2));
    }
    out.push(step(look, NAME, `${b.name} ${type === 'PILE_IN' ? 'piles in' : 'consolidates'}`, [{ type, unit_id: b.id, ...moved(b, at), player: look.seat }], withBodies(look.world, [[b.id, there]]), gain));
  }
  return out;
}

/** 12.08 Objective consolidation. */
function toObjective(look: Look, b: Body): Option[] {
  if (facing(look, b).length > 0 || enemies(look).some((e) => bodyGap(b, e) <= 3 * PX)) return [];
  const { table } = look.world;
  const out: Option[] = [];
  for (const o of table.objectives) {
    const far = Math.min(...b.models.map((m) => table.toObjective(m.base, o)));
    if (far > 3 * PX) continue;
    const c = centre(b);
    const len = Math.hypot(o.at.x - c.x, o.at.y - c.y) || 1;
    for (const go of look.wide > 1 ? [2.8, 2, 1.4, 0.8] : [2.8, 2]) {
      const to = { x: c.x + ((o.at.x - c.x) / len) * Math.min(len, go * PX), y: c.y + ((o.at.y - c.y) / len) * Math.min(len, go * PX) };
      const at = look.place.shuffle(b, to, 3, (m, s) => table.toObjective({ ...m.base, x: s.x, y: s.y, rot: s.rot }, o) <= 0 || Math.hypot(s.x - o.at.x, s.y - o.at.y) < Math.hypot(m.base.x - o.at.x, m.base.y - o.at.y) - 1);
      if (!at) continue;
      out.push(step(look, NAME, `${b.name} consolidates to ${o.id}`, [{ type: 'CONSOLIDATE', unit_id: b.id, ...moved(b, at), chosen_mode: 'objective', chosen_objective: o.id, player: look.seat }], withBodies(look.world, [[b.id, placed(b, at.spots)]])));
      if (look.wide === 1) break;
    }
  }
  return out;
}

// ── striking ────────────────────────────────────────────────────────────

interface Blow { readonly unit: string; readonly weapon: Weapon; readonly models: string[]; readonly target: Body }

/** Which enemies a model is itself engaged with: it strikes only those (04.02 "Each target must be engaged with the model that has that weapon"). */
type Reach = (m: Body['models'][number], foes: readonly Body[]) => Body[];

/** The fighter's choices: whom to strike, and an overrun fighter's extra pile-in first (12.06). Skipping only when nobody can strike (12.01). */
function strike(look: Look, b: Body): Option[] {
  const { ctx, state } = look.rules;
  const units = state.units as Dict;
  const near = new Map<string, number[]>();
  // as the engine measures it where the unit stands now
  const now: Reach = (m, foes) => foes.filter((e) => {
    const key = `${m.unit}|${e.id}`;
    if (!near.has(key)) near.set(key, fightMeleeTargetsForComponent(ctx, state, m.unit, [e.id]).length > 0 ? modelsEngagedWithTarget(units[m.unit] as Dict, e.id, state as Dict) : []);
    return near.get(key)!.includes(m.index);
  });
  const out = strikes(look, b, look.world, now);
  if (look.offers.some((a) => a.type === 'PILE_IN')) {
    const after: Reach = (m, foes) => foes.filter((e) => e.models.some((x) => gap(m.base, x.base) <= ENGAGED));
    const worth = (o: Option): number => o.outcomes.reduce((sum, x) => sum + x.p * (look.judge.winChance(x.world, look.seat) + (x.bonus ?? 0)), 0);
    for (const o of closer(look, b, 'PILE_IN')) {
      if (Object.keys(o.actions[0].movements ?? {}).length === 0) continue;
      // worth what the best strike from there is worth
      const { world } = o.outcomes[0];
      const best = strikes(look, world.bodies.get(b.id)!, world, after).map((x) => ({ x, v: worth(x) })).sort((x, y) => y.v - x.v)[0];
      out.push(best ? { ...o, outcomes: best.x.outcomes } : o);
    }
  }
  if (out.some((o) => o.actions[0].type === 'ASSIGN_ATTACKS')) return out;
  const say = (a: Dict): Dict => ({ ...a, player: look.seat });
  const left = fightLegalStrikes(ctx, state, b.id);
  if (left.length > 0) out.push(step(look, NAME, `${b.name} strikes what it can`, [...left.map((a) => say({ type: 'ASSIGN_ATTACKS', ...a })), say({ type: 'CONFIRM_AND_RESOLVE_ATTACKS' })]));
  else out.push(step(look, NAME, `${b.name} strikes nobody`, [say({ type: 'SKIP_UNIT', unit_id: b.id })], look.world, -0.0005));
  return out;
}

/** For each choice of main enemy: every model strikes it if it can, else another enemy in reach (12.05). */
function strikes(look: Look, b: Body, world: World, reaches: Reach): Option[] {
  const prices = new Prices(look);
  const foes = enemies(look).filter((e) => engaged(b, e));
  const back = (e: Body): number => (e.flags.has_fought ? 0 : prices.hit(b, brawl(e, b)));
  const able = b.models.map((m) => ({ unit: m.unit, id: m.id, index: m.index, near: reaches(m, foes) })).filter((x) => x.near.length > 0);
  const out: Option[] = [];
  const plans = new Set<string>();
  // asked for more ideas: also with each model's second-best weapon, and with half the models on somebody else
  for (const main of foes) for (const style of look.wide > 1 ? ['best', 'other weapon', 'shared'] : ['best']) {
    const blows = new Map<string, Blow>();
    const dealt = new Map<Body, Damage>();
    for (const [nth, a] of able.entries()) {
      const target = a.near.includes(main) ? (style === 'shared' && nth % 2 === 1 ? a.near.find((e) => e !== main) ?? main : main) : a.near[0];
      const armed = b.stats.melee.filter((c) => c.unit === a.unit && c.models.includes(a.id));
      const per = (w: Weapon): Damage => damageOf(w, 1, asTarget(target), { charged: Boolean(b.flags.charged_this_turn) });
      const mainHand = armed.filter((c) => !c.weapon.extra).sort((x, y) => per(y.weapon).mean - per(x.weapon).mean).at(style === 'other weapon' ? 1 : 0) ?? armed.find((c) => !c.weapon.extra);
      for (const c of [...(mainHand ? [mainHand] : []), ...armed.filter((x) => x.weapon.extra)]) {
        const key = `${a.unit}|${c.weapon.id}|${target.id}`;
        const old = blows.get(key);
        if (old) old.models.push(a.id);
        else blows.set(key, { unit: a.unit, weapon: c.weapon, models: [a.id], target });
        dealt.set(target, addDamage(dealt.get(target) ?? NO_DAMAGE, per(c.weapon)));
      }
    }
    const plan = [...blows].map(([k, x]) => `${k}${x.models.join()}`).sort().join();
    if (blows.size === 0 || plans.has(plan)) continue;
    plans.add(plan);
    let outcomes = [{ p: 1, world, bonus: 0 }];
    for (const [e, dmg] of dealt) {
      outcomes = outcomes.flatMap((o) => outcomesOf(o.world, e, dmg).map((x) => ({ p: o.p * x.p, world: x.world, bonus: 0 })));
    }
    // enemies still to fight strike back if they live
    outcomes = outcomes.map((o) => ({ ...o, bonus: foes.reduce((s, e) => s + (o.world.bodies.has(e.id) ? back(e) : 0), 0) }));
    // the dice step knows models only by their place in the unit, and adds the [EXTRA ATTACKS] weapons it does not find under its own name for them
    const place = (unit: string, id: string): string => String(((look.rules.state.units as Record<string, { models: Array<{ id?: unknown }> }>)[unit]!.models).findIndex((m) => String(m.id) === id));
    const acts: Dict[] = [...blows.values()].map((x) => ({ type: 'ASSIGN_ATTACKS', unit_id: x.unit, target_id: x.target.id, weapon_id: generateWeaponId(x.weapon.id, 'Melee'), attacking_models: x.models.map((id) => place(x.unit, id)), player: look.seat }));
    acts.push({ type: 'CONFIRM_AND_RESOLVE_ATTACKS', player: look.seat });
    out.push({ by: NAME, label: `${b.name} strikes ${[...dealt.keys()].map((e) => e.name).join(' and ')}`, actions: acts, outcomes });
  }
  return out;
}

// ── stratagems ──────────────────────────────────────────────────────────

/** 15.04 Epic Challenge: worth it when it is likely to kill a character that matters. */
function epic(look: Look, d: Decision): Option[] {
  const prices = new Prices(look);
  const id = String(d.data.unit_id ?? '');
  const b = look.world.bodies.get(id) ?? [...look.world.bodies.values()].find((x) => x.parts.includes(id));
  const say = (type: string): Dict => ({ type, unit_id: id, player: d.actingPlayer });
  let gain = 0;
  if (b) for (const e of facing(look, b)) {
    const led = e.parts.length > 1 ? e.models.filter((m) => m.unit !== e.id) : [];
    if (led.length === 0) continue;
    const wounds = led.reduce((s, m) => s + m.wounds, 0);
    gain = Math.max(gain, chanceToLose(brawl(b, e), wounds) * prices.kill(e) * 0.4);
  }
  return [step(look, NAME, 'no Epic Challenge', [say('DECLINE_EPIC_CHALLENGE')]), step(look, NAME, 'Epic Challenge', [say('USE_EPIC_CHALLENGE')], look.world, gain - prices.command())];
}

/** 15.12 Counter-offensive: strike next, before a unit that would otherwise be cut down. */
function counter(look: Look, d: Decision): Option[] {
  const prices = new Prices(look);
  const out = [step(look, NAME, 'no Counter-offensive', [{ type: 'DECLINE_COUNTER_OFFENSIVE', player: d.actingPlayer }])];
  for (const u of (d.data.eligible_units ?? []) as (Dict | string)[]) {
    const id = typeof u === 'string' ? u : String(u.unit_id);
    const b = look.world.bodies.get(id);
    if (!b) continue;
    let gain = 0;
    for (const e of facing(look, b)) {
      if (e.flags.has_fought) continue;
      const lost = Math.min(1, brawl(e, b).mean / b.wounds);
      gain = Math.max(gain, prices.hit(e, brawl(b, e)) * lost + chanceToLose(brawl(b, e), e.wounds) * -prices.hit(b, brawl(e, b)));
    }
    out.push(step(look, NAME, `Counter-offensive: ${b.name}`, [{ type: 'USE_COUNTER_OFFENSIVE', unit_id: id, player: d.actingPlayer }], look.world, gain - 2 * prices.command()));
  }
  return out;
}

// ── the fight model's list (.llm/new-ai-plans/fight.md) ───────────────────
// Everything below is used only with a trained model and by its lessons: without weights today's expert above plays as before.

export type FightStep = 'PILE_IN' | 'OVERRUN' | 'CONSOLIDATE';
/** Legal moves drawn by chance instead of the fair grid. */
export interface Any { readonly count: number; readonly random: () => number }
export type FightIdea = Idea & { readonly plan: FightPlan };

/** Bases between ovals are measured up to 0.14" too long by the engine. */
const BLUR = 0.15 * PX;
const ANGLES = Array.from({ length: 24 }, (_, i) => (i * Math.PI) / 12);
const blurOf = (a: Base, b: Base): number => (a.round && b.round ? 0 : BLUR);
const inReach = (a: Base, b: Base): boolean => gap(a, b) <= ENGAGED - HAIR - blurOf(a, b);
const nearest = (b: Base, foes: readonly Base[]): number => Math.min(...foes.map((f) => gap(b, f)));

const keyOfModel = (b: Body, m: Model): string => (m.unit === b.id ? String(m.index) : `${m.unit}:${m.index}`);

/** Points round an enemy model where this model's base stands `off` px away. */
function around(m: Model, foe: Base, off: number): Spot[] {
  return ANGLES.map((a) => {
    const u = { x: Math.cos(a), y: Math.sin(a) };
    let far = foe.r + m.base.r + off;
    if (!foe.round || !m.base.round) {
      let lo = 0;
      for (let k = 0; k < 14; k++) {
        const mid = (lo + far) / 2;
        if (gap(moveBase(m.base, { x: foe.x + u.x * mid, y: foe.y + u.y * mid }), foe) < off) lo = mid; else far = mid;
      }
    }
    return { x: foe.x + u.x * far, y: foe.y + u.y * far, rot: m.base.rot };
  });
}

/** Points all round the model, up to `inches` away. */
function ring(m: Model, inches: number): Spot[] {
  return [1, 0.75, 0.5, 0.25].flatMap((k) => ANGLES.map((a) => ({ x: m.base.x + Math.cos(a) * k * (inches * PX - 0.8), y: m.base.y + Math.sin(a) * k * (inches * PX - 0.8), rot: m.base.rot })));
}
/** Straight towards a point. */
function ray(m: Model, to: Pt, inches: number): Spot[] {
  const len = Math.hypot(to.x - m.base.x, to.y - m.base.y) || 1;
  return [1, 0.75, 0.5, 0.25].map((k) => { const go = Math.min(len, k * (inches * PX - 0.8)); return { x: m.base.x + ((to.x - m.base.x) * go) / len, y: m.base.y + ((to.y - m.base.y) * go) / len, rot: m.base.rot }; });
}

/** How far the rules let this unit move here: 3", less or more where a rule says so. Asked of the engine with a move that is too long. */
function capOf(look: Look, b: Body, type: 'PILE_IN' | 'CONSOLIDATE'): number {
  const m = b.models[0]!;
  const movements = { [keyOfModel(b, m)]: { x: m.base.x + 5.9 * PX, y: m.base.y } };
  const run = look.rules.rehearse([{ type, unit_id: b.id, movements, player: look.seat }]);
  const cap = /exceeds (\d+)"/.exec(run.error ?? '');
  return cap ? Number(cap[1]) : run.ok || type === 'PILE_IN' ? 6 : 3;
}

/** Where each model of a move ends: `rank` says which of the places it may go to it likes best (lowest first). */
interface Way {
  /** Places to look at for one model. */
  readonly places: (m: Model) => readonly Spot[];
  /** May this model end here, other models aside? */
  readonly may: (m: Model, at: Base) => boolean;
  /** Among what it may, it has to take one of these if there is one (12.03 "engaged with it if possible"; 12.08 in range if it can). */
  readonly must: (at: Base) => boolean;
  readonly rank: (m: Model, at: Spot, b: Base) => number;
  /** This model stays where it is. */
  readonly stays: (m: Model) => boolean;
  /** No model may end engaged with an enemy. */
  readonly clear: boolean;
}

/** One layout for the unit, model by model in the order given; null: nobody moved, or the unit comes apart. */
function layOut(look: Look, g: Ground, b: Body, order: readonly number[], way: Way, known: Map<number, readonly Spot[]>, cap: number): Layout | null {
  const now: Base[] = b.models.map((m) => m.base);
  const spots: Spot[] = b.models.map((m) => ({ x: m.base.x, y: m.base.y, rot: m.base.rot }));
  const paths: Spot[][] = b.models.map(() => []);
  const everyone = new Set<string>();
  let moved = false;
  for (const i of order) {
    const m = b.models[i]!;
    if (way.stays(m)) continue;
    let places = known.get(i);
    if (!places) known.set(i, (places = way.places(m).filter((s) => Math.hypot(s.x - m.base.x, s.y - m.base.y) / PX <= cap - 0.02 && Math.hypot(s.x - m.base.x, s.y - m.base.y) > 2 && way.may(m, moveBase(m.base, s, s.rot)))));
    const ranked = places.map((s) => { const at = moveBase(m.base, s, s.rot); return { s, at, must: way.must(at) ? 0 : 1, c: way.rank(m, s, at) }; }).sort((x, y) => x.must - y.must || x.c - y.c);
    const rest = now.filter((_, k) => k !== i);
    const from = { x: m.base.x, y: m.base.y, rot: m.base.rot };
    for (const { s, at } of ranked) {
      if (!g.free(m, s, rest) || (way.clear && !g.clear(m, s, everyone))) continue;
      if (b.models.length > 1 && !coherent([...rest, at])) continue;
      if (!g.leg(m, from, s) || g.brushes(m, [from, s])) continue;
      spots[i] = s;
      paths[i] = [from, s];
      now[i] = at;
      moved = true;
      break;
    }
  }
  return moved ? { spots, paths } : null;
}

function movementsOf(b: Body, at: Layout): Record<string, Pt> {
  const out: Record<string, Pt> = {};
  b.models.forEach((m, i) => { if (at.paths[i]!.length > 1) out[keyOfModel(b, m)] = { x: at.spots[i]!.x, y: at.spots[i]!.y }; });
  return out;
}

function shuffled(n: number, random: () => number): number[] {
  const l = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [l[i], l[j]] = [l[j]!, l[i]!]; }
  return l;
}

const LEANS: readonly Pt[] = Array.from({ length: 8 }, (_, i) => ({ x: Math.cos((i * Math.PI) / 4), y: Math.sin((i * Math.PI) / 4) }));

/**
 * The legal moves of 3" (or what the unit's rules give) for one unit: piling in (12.03), the extra pile-in of an overrun fighter (12.06),
 * consolidating in each of the three ways (12.08), and always standing. Every one is checked by the engine. `any`: legal moves by chance,
 * each model drawing its own place, instead of the grid ("stands" is then not among them).
 */
export function fightIdeas(look: Look, b: Body, step_: FightStep, any?: Any): FightIdea[] {
  const type = step_ === 'CONSOLIDATE' ? 'CONSOLIDATE' : 'PILE_IN';
  const kind = step_ === 'PILE_IN' ? 'pile in' : step_ === 'OVERRUN' ? 'overrun' : 'consolidate';
  const verb = step_ === 'CONSOLIDATE' ? 'consolidates' : step_ === 'OVERRUN' ? 'piles in (overrun)' : 'piles in';
  const out: FightIdea[] = [];
  const seen = new Set<string>();
  const add = (at: Layout | null, more: Dict, objective?: string): boolean => {
    if (!at) return false;
    const movements = movementsOf(b, at);
    const key = Object.entries(movements).map(([k, p]) => `${k}:${Math.round(p.x / 8)},${Math.round(p.y / 8)}`).join(' ') + (objective ?? '');
    if (seen.has(key)) return false;
    seen.add(key);
    const action = { type, unit_id: b.id, movements, ...more, player: look.seat };
    if (!look.rules.rehearse([action]).ok) return false;
    const after = withBodies(look.world, [[b.id, placed(b, at.spots)]]);
    out.push({ plan: { kind, unit: b.id, to: movements, ...(objective ? { objective } : {}) }, option: step(look, NAME, `${b.name} ${verb}${objective ? ` to ${objective}` : ''}`, [action], after) });
    return true;
  };
  if (!any) out.push({ plan: { kind: 'stand', unit: b.id }, option: step(look, NAME, `${b.name} stands`, [{ type, unit_id: b.id, movements: {}, player: look.seat }]) });
  const g = new Ground(look.rules, look.world, b);
  const cap = capOf(look, b, type);
  if (cap <= 0) return out;
  const now = facing(look, b);
  const range = type === 'PILE_IN' ? 5 : 3;
  const foesNear = enemies(look).filter((e) => now.includes(e) || bodyGap(b, e) <= range * PX);
  const random = any?.random ?? (() => 0);
  const tries = any ? any.count * 4 : 0;

  // towards the enemy
  if (foesNear.length > 0) {
    // engaged: every enemy it is engaged with; else one of those in range, or all of them
    const sets: Body[][] = now.length > 0 ? [now] : foesNear.length > 1 ? [foesNear, ...foesNear.map((e) => [e])] : [foesNear];
    for (const targets of sets) {
      const foes = targets.flatMap((t) => t.models.map((m) => m.base));
      const allEnemies = enemies(look).filter((e) => bodyGap(b, e) <= (cap + 2) * PX);
      const pickable = allEnemies.flatMap((t) => t.models.map((m) => m.base));
      const known = new Map<number, readonly Spot[]>();
      const inContact = (m: Model): boolean => now.length > 0 && now.some((e) => e.models.some((x) => gap(m.base, x.base) <= 0.05 * PX + blurOf(m.base, x.base)));
      const to = (x: Base, t: Body): number => nearest(x, t.models.map((q) => q.base));
      const closer = (was: Base, at: Base): boolean => {
        const least = Math.min(...targets.map((t) => to(was, t)));
        return targets.some((t) => to(was, t) <= least + 0.005 * PX && to(at, t) < to(was, t) - 1 - blurOf(at, t.models[0]!.base));
      };
      const way = (rank: Way['rank'], stays: (m: Model) => boolean): Way => ({
        places: (m) => [
          ...pickable.filter((f) => gap(m.base, f) <= (cap + 2) * PX).flatMap((f) => [HAIR + 0.2, PX * 0.6, PX * 1.6].flatMap((off) => around(m, f, off))),
          ...foes.flatMap((f) => (gap(m.base, f) <= 8 * PX ? ray(m, f, cap) : [])),
          ...ring(m, cap),
          ...look.world.table.objectives.flatMap((o) => (look.world.table.toObjective(m.base, o) <= cap * PX ? ray(m, o.at, cap) : [])),
        ],
        // 12.03 / 12.08: closer to the target that was closest to this model (either of two as close); the engine only asks for
        // it to end nearer to some target than it was to any
        may: (m, at) => closer(m.base, at)
          && allEnemies.every((e) => !e.models.some((x) => gap(m.base, x.base) <= ENGAGED) || e.models.some((x) => inReach(at, x.base))),
        must: (at) => foes.some((f) => inReach(at, f)),
        rank, stays: (m) => inContact(m) || stays(m), clear: false,
      });
      const attempt = (w: Way, order: readonly number[]): boolean => add(layOut(look, g, b, order, w, known, cap), now.length === 0 && targets.length < foesNear.length ? { chosen_targets: targets.map((t) => t.id) } : {});
      const closest = b.models.map((m, i) => ({ i, d: nearest(m.base, foes) })).sort((x, y) => x.d - y.d).map((x) => x.i);
      if (any) {
        for (let k = 0; k < tries / sets.length && out.length < any.count; k++) {
          const dice = new Map<string, number>();
          const still = new Set(b.models.filter(() => random() < 0.15).map((m) => keyOfModel(b, m)));
          const roll = (s: Spot): number => { const key = `${s.x},${s.y}`; let v = dice.get(key); if (v === undefined) dice.set(key, (v = random())); return v; };
          attempt(way((_m, s) => roll(s), (m) => still.has(keyOfModel(b, m))), shuffled(b.models.length, random));
        }
        continue;
      }
      const far = (m: Model, s: Spot): number => Math.hypot(s.x - m.base.x, s.y - m.base.y);
      const ranks: Way['rank'][] = [
        (m, s) => far(m, s),
        (m, s, at) => nearest(at, foes) * 10 + far(m, s),
        ...LEANS.map((l): Way['rank'] => (m, s) => far(m, s) - 3 * ((s.x - m.base.x) * l.x + (s.y - m.base.y) * l.y)),
        // round the other side of the enemy, or on to another unit
        ...allEnemies.filter((e) => !targets.includes(e)).map((e): Way['rank'] => (m, s, at) => nearest(at, e.models.map((x) => x.base)) * 10 + far(m, s)),
        // towards an objective
        ...look.world.table.objectives.filter((o) => b.models.some((m) => look.world.table.toObjective(m.base, o) <= (cap + 1) * PX)).map((o): Way['rank'] => (m, s, at) => Math.max(0, look.world.table.toObjective(at, o)) * 10 + far(m, s)),
      ];
      const engagedNow = (m: Model): boolean => now.some((e) => e.models.some((x) => gap(m.base, x.base) <= ENGAGED));
      const cannot = (m: Model): boolean => nearest(m.base, foes) > ENGAGED + cap * PX;
      for (const rank of ranks) {
        // everyone comes; only those who can reach the fight; only those who are not in it yet
        for (const stays of [(): boolean => false, cannot, engagedNow]) attempt(way(rank, stays), closest);
      }
    }
  }

  // 12.08 Objective consolidation
  // 12.08 "Otherwise": only for a unit that is not engaged and has no enemy unit within 3" (the engine does not check this;
  // BLUR: our distance between oval bases can read a hair too long)
  if (step_ === 'CONSOLIDATE' && now.length === 0 && !enemies(look).some((e) => bodyGap(b, e) <= 3 * PX + BLUR)) {
    const { table } = look.world;
    for (const o of table.objectives) {
      if (!b.models.some((m) => table.toObjective(m.base, o) <= 3 * PX)) continue;
      const known = new Map<number, readonly Spot[]>();
      const way = (rank: Way['rank'], stays: (m: Model) => boolean = () => false): Way => ({
        places: (m) => [...ring(m, cap), ...ray(m, o.at, cap)],
        may: (m, at) => table.toObjective(at, o) <= 0 || Math.hypot(at.x - o.at.x, at.y - o.at.y) < Math.hypot(m.base.x - o.at.x, m.base.y - o.at.y) - 1,
        must: (at) => table.toObjective(at, o) <= 0,
        rank, stays, clear: true,
      });
      const more = { chosen_mode: 'objective', chosen_objective: o.id };
      const order = b.models.map((m, i) => ({ i, d: table.toObjective(m.base, o) })).sort((x, y) => x.d - y.d).map((x) => x.i);
      if (any) {
        for (let k = 0; k < any.count * 2 && out.length < any.count * 2; k++) {
          const dice = new Map<string, number>();
          const still = new Set(b.models.filter(() => random() < 0.15).map((m) => keyOfModel(b, m)));
          add(layOut(look, g, b, shuffled(b.models.length, random), way((_m, s) => { const key = `${s.x},${s.y}`; let v = dice.get(key); if (v === undefined) dice.set(key, (v = random())); return v; }, (m) => still.has(keyOfModel(b, m))), known, cap), more, o.id);
        }
        continue;
      }
      const far = (m: Model, s: Spot): number => Math.hypot(s.x - m.base.x, s.y - m.base.y);
      add(layOut(look, g, b, order, way((m, s) => far(m, s)), known, cap), more, o.id);
      add(layOut(look, g, b, order, way((m, s) => far(m, s), (m) => table.toObjective(m.base, o) <= 0), known, cap), more, o.id);
      add(layOut(look, g, b, order, way((_m, s) => Math.hypot(s.x - o.at.x, s.y - o.at.y)), known, cap), more, o.id);
      for (const l of LEANS) add(layOut(look, g, b, order, way((m, s) => far(m, s) - 3 * ((s.x - m.base.x) * l.x + (s.y - m.base.y) * l.y)), known, cap), more, o.id);
    }
  }
  if (!any) return out;
  return some(out, any.count, random);
}

function some<T>(list: readonly T[], n: number, random: () => number): T[] {
  const l = [...list];
  const out: T[] = [];
  while (out.length < n && l.length > 0) out.push(l.splice(Math.floor(random() * l.length), 1)[0]!);
  return out;
}

// ── striking, every way ─────────────────────────────────────────────────

/** Models that may do the same: same part of the unit, same weapons, same enemies in reach. */
interface Group { readonly unit: string; readonly ids: readonly string[]; readonly mains: readonly Weapon[]; readonly extra: readonly Weapon[]; readonly targets: readonly Body[] }
/** What some of them do: this many use this main weapon on this target. */
interface Part { readonly group: Group; readonly ids: readonly string[]; readonly weapon: Weapon | null; readonly target: Body }

/** The enemies each model is engaged with where its unit stands now, as the engine measures it. */
export function reachNow(look: Look): Reach {
  const { ctx, state } = look.rules;
  const units = state.units as Dict;
  const near = new Map<string, number[]>();
  return (m, foes) => foes.filter((e) => {
    const key = `${m.unit}|${e.id}`;
    if (!near.has(key)) near.set(key, fightMeleeTargetsForComponent(ctx, state, m.unit, [e.id]).length > 0 ? modelsEngagedWithTarget(units[m.unit] as Dict, e.id, state as Dict) : []);
    return near.get(key)!.includes(m.index);
  });
}
const reachThere: Reach = (m, foes) => foes.filter((e) => e.models.some((x) => gap(m.base, x.base) <= ENGAGED));

function groupsOf(b: Body, foes: readonly Body[], reaches: Reach): Group[] {
  const groups = new Map<string, Group & { ids: string[] }>();
  for (const m of b.models) {
    const targets = reaches(m, foes);
    if (targets.length === 0) continue;
    const armed = b.stats.melee.filter((c) => c.unit === m.unit && c.models.includes(m.id)).map((c) => c.weapon);
    if (armed.length === 0) continue;
    const mains = armed.filter((w) => !w.extra);
    const extra = armed.filter((w) => w.extra);
    const key = `${m.unit}|${armed.map((w) => w.id).join()}|${targets.map((t) => t.id).join()}`;
    const old = groups.get(key);
    if (old) old.ids.push(m.id);
    else groups.set(key, { unit: m.unit, ids: [m.id], mains, extra, targets });
  }
  return [...groups.values()];
}

/** One strike plan as the engine takes it, with what it may come to. */
function strikeOf(look: Look, b: Body, world: World, parts: readonly Part[]): FightIdea {
  const blows = new Map<string, { unit: string; weapon: Weapon; target: Body; models: string[] }>();
  for (const p of parts) for (const id of p.ids) for (const weapon of [...(p.weapon ? [p.weapon] : []), ...p.group.extra]) {
    const key = `${p.group.unit}|${weapon.id}|${p.target.id}`;
    const old = blows.get(key);
    if (old) old.models.push(id);
    else blows.set(key, { unit: p.group.unit, weapon, target: p.target, models: [id] });
  }
  // always in the same order: the dice hang on the last target named (same-dice.ts)
  const list = [...blows].sort(([x], [y]) => (x < y ? -1 : 1)).map(([, x]) => ({ ...x, models: x.models.sort() }));
  const dealt = new Map<Body, Damage>();
  for (const x of list) dealt.set(x.target, addDamage(dealt.get(x.target) ?? NO_DAMAGE, damageOf(x.weapon, x.models.length, asTarget(x.target), { charged: Boolean(b.flags.charged_this_turn) })));
  const struck = world.bodies.get(b.id)!;
  let outcomes = [{ p: 1, world: withBodies(world, [[b.id, { ...struck, flags: { ...struck.flags, has_fought: true } }]]) }];
  for (const [e, dmg] of dealt) outcomes = outcomes.flatMap((o) => outcomesOf(o.world, e, dmg).map((x) => ({ p: o.p * x.p, world: x.world })));
  const place = (unit: string, id: string): string => String(((look.rules.state.units as Record<string, { models: Array<{ id?: unknown }> }>)[unit]!.models).findIndex((m) => String(m.id) === id));
  const actions: Dict[] = list.map((x) => ({ type: 'ASSIGN_ATTACKS', unit_id: x.unit, target_id: x.target.id, weapon_id: generateWeaponId(x.weapon.id, 'Melee'), attacking_models: x.models.map((id) => place(x.unit, id)), player: look.seat }));
  actions.push({ type: 'CONFIRM_AND_RESOLVE_ATTACKS', player: look.seat });
  return {
    plan: { kind: 'strike', unit: b.id, blows: list.map((x) => ({ unit: x.unit, weapon: x.weapon.id, target: x.target.id, models: x.models })) },
    option: { by: NAME, label: `${b.name} strikes ${[...dealt.keys()].map((e) => e.name).join(' and ')}`, unit: b.id, actions, outcomes },
  };
}

/** Beyond this many the full product of every group's choices is not listed. */
const FULL = 24;

/**
 * Whom each model strikes, with which weapon (12.05, 04.01, 04.02): every combination of main weapon and target for models that may do the
 * same; where there are too many, everybody on one enemy, halves, one model elsewhere and a few by chance. Extra attacks always come along.
 * `any`: every model draws its weapon and target by itself. One weapon's attacks cannot be split (the engine has no action for it).
 */
export function strikeIdeas(look: Look, b: Body, world: World = look.world, reaches: Reach = reachNow(look), any?: Any): FightIdea[] {
  const foes = [...world.bodies.values()].filter((e) => e.owner !== b.owner && e.where === 'table' && engaged(b, e));
  const groups = groupsOf(b, foes, reaches);
  if (groups.length === 0) return [];
  const random = any?.random ?? seeded(b);
  const part = (group: Group, ids: readonly string[], c: { weapon: Weapon | null; target: Body }): Part => ({ group, ids, ...c });
  const choices = groups.map((g) => (g.mains.length > 0 ? g.mains : [null]).flatMap((weapon) => g.targets.map((target) => ({ weapon, target }))));
  const drawn = (): Part[] => groups.flatMap((g, i) => g.ids.map((id) => part(g, [id], choices[i]![Math.floor(random() * choices[i]!.length)]!)));
  const out: FightIdea[] = [];
  const seen = new Set<string>();
  const add = (parts: readonly Part[]): void => {
    const idea = strikeOf(look, b, world, parts);
    const key = JSON.stringify(idea.plan.blows);
    if (!seen.has(key)) { seen.add(key); out.push(idea); }
  };
  if (any) {
    for (let k = 0; k < any.count * 4 && out.length < any.count; k++) add(drawn());
    return out;
  }
  const whole = (pick: readonly number[]): Part[] => groups.map((g, i) => part(g, g.ids, choices[i]![pick[i]!]!));
  const total = choices.reduce((a, c) => a * c.length, 1);
  if (total <= FULL) {
    for (let n = 0; n < total; n++) {
      let rest = n;
      add(whole(choices.map((c) => { const k = rest % c.length; rest = (rest - k) / c.length; return k; })));
    }
  } else {
    // everybody on one enemy, each main weapon in turn
    const weapons = Math.max(...groups.map((g) => g.mains.length || 1));
    for (const main of foes) for (let w = 0; w < weapons; w++) {
      add(whole(choices.map((c, i) => {
        const mine = groups[i]!.mains;
        const k = c.findIndex((x) => x.target === (groups[i]!.targets.includes(main) ? main : groups[i]!.targets[0]) && x.weapon === (mine[Math.min(w, mine.length - 1)] ?? null));
        return Math.max(0, k);
      })));
    }
  }
  // splits inside a group: half of it, or one model, does something else
  const usual = whole(groups.map(() => 0));
  groups.forEach((g, i) => {
    if (g.ids.length < 2) return;
    for (const a of choices[i]!) for (const c of choices[i]!) {
      if (a === c || out.length >= 3 * FULL) continue;
      for (const n of new Set([1, Math.floor(g.ids.length / 2)])) add([...usual.filter((p) => p.group !== g), part(g, g.ids.slice(n), a), part(g, g.ids.slice(0, n), c)]);
    }
  });
  if (total > FULL) for (let k = 0; k < 8; k++) add(drawn());
  return out;
}

/** The same extra plans every time the same unit is asked about. */
function seeded(b: Body): () => number {
  let s = [...b.id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 2147483646, 7) + 1;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
}

// ── the other choices ───────────────────────────────────────────────────

/**
 * The extra pile-in of an overrun fighter (12.06), each worth what the best strike from there is worth to the judge (nothing added by hand).
 * Standing is not among them: striking without piling in is the same.
 */
export function overrunIdeas(look: Look, b: Body, any?: Any): FightIdea[] {
  const worth = (o: Option): number => o.outcomes.reduce((sum, x) => sum + x.p * look.judge.winChance(x.world, look.seat), 0);
  return fightIdeas(look, b, 'OVERRUN', any).filter((i) => i.plan.kind !== 'stand').map((i) => {
    const { world } = i.option.outcomes[0]!;
    const best = strikeIdeas(look, world.bodies.get(b.id)!, world, reachThere).map((x) => ({ x, v: worth(x.option) })).sort((x, y) => y.v - x.v)[0];
    return best ? { plan: i.plan, option: { ...i.option, outcomes: best.x.option.outcomes } } : i;
  });
}

/** Who fights next (12.04), and passing where the rules let the player. */
export function orderIdeas(look: Look): FightIdea[] {
  const out: FightIdea[] = [];
  for (const a of look.offers) {
    const { description: _d, ...rest } = a;
    const say = { ...rest, player: rest.player ?? look.seat };
    const b = look.world.bodies.get(String(a.unit_id ?? ''));
    if (a.type === 'SELECT_FIGHTER' && b) out.push({ plan: { kind: 'fight next', unit: b.id }, option: step(look, NAME, `${b.name} fights`, [say]) });
    if (a.type === 'END_FIGHT') out.push({ plan: { kind: 'end' }, option: step(look, NAME, String(a.type), [say]) });
  }
  return out;
}

/** Epic Challenge (15.03): asked for only where [PRECISION] can matter, an engaged enemy unit with CHARACTERs among other models. */
export function epicIdeas(look: Look, d: Decision): FightIdea[] {
  const id = String(d.data.unit_id ?? '');
  const b = look.world.bodies.get(id) ?? [...look.world.bodies.values()].find((x) => x.parts.includes(id));
  const say = (type: string): Dict => ({ type, unit_id: id, player: d.actingPlayer });
  const out: FightIdea[] = [{ plan: { kind: 'decline', unit: id }, option: step(look, NAME, 'no Epic Challenge', [say('DECLINE_EPIC_CHALLENGE')]) }];
  if (b && facing(look, b).some((e) => e.parts.length > 1 && e.models.some((m) => m.unit !== e.id) && e.models.some((m) => m.unit === e.id))) {
    const after = { ...look.world, cp: { ...look.world.cp, [look.seat]: look.world.cp[look.seat] - 1 } };
    out.push({ plan: { kind: 'epic challenge', unit: id }, option: step(look, NAME, 'Epic Challenge', [say('USE_EPIC_CHALLENGE')], after) });
  }
  return out;
}

/** Counteroffensive (15.12): not, or one of the units that may. */
export function counterIdeas(look: Look, d: Decision): FightIdea[] {
  const out: FightIdea[] = [{ plan: { kind: 'decline' }, option: step(look, NAME, 'no Counter-offensive', [{ type: 'DECLINE_COUNTER_OFFENSIVE', player: d.actingPlayer }]) }];
  const after = { ...look.world, cp: { ...look.world.cp, [look.seat]: look.world.cp[look.seat] - 2 } };
  for (const u of (d.data.eligible_units ?? []) as (Dict | string)[]) {
    const id = typeof u === 'string' ? u : String(u.unit_id);
    const b = look.world.bodies.get(id);
    if (b) out.push({ plan: { kind: 'counteroffensive', unit: id }, option: step(look, NAME, `Counter-offensive: ${b.name}`, [{ type: 'USE_COUNTER_OFFENSIVE', unit_id: id, player: d.actingPlayer }], after) });
  }
  return out;
}

/**
 * What the next decision of the phase is, and its list: one unit's strikes (with the overrun pile-in), one unit's move of 3", or who
 * fights next. null: nothing of the model's, today's expert goes on.
 */
export function fightDecision(look: Look): { readonly type: string; readonly unit: Body | null; readonly ideas: FightIdea[] } | null {
  if (extraMove(look, NAME) || CARRY_ON.some((t) => look.offers.some((a) => a.type === t))) return null;
  const strikeFor = look.offers.find((a) => a.type === 'ASSIGN_ATTACKS_UI');
  if (strikeFor) {
    const b = look.world.bodies.get(String(strikeFor.unit_id));
    if (!b) return null;
    const ideas = [...strikeIdeas(look, b), ...(look.offers.some((a) => a.type === 'PILE_IN') ? overrunIdeas(look, b) : [])];
    return ideas.some((i) => i.plan.kind === 'strike') ? { type: 'ASSIGN_ATTACKS', unit: b, ideas } : null;
  }
  for (const a of look.offers) {
    if (a.type !== 'PILE_IN' && a.type !== 'CONSOLIDATE') continue;
    const b = look.world.bodies.get(String(a.unit_id ?? ''));
    if (b) return { type: a.type, unit: b, ideas: fightIdeas(look, b, a.type) };
  }
  const ideas = orderIdeas(look);
  return ideas.some((i) => i.plan.kind === 'fight next') ? { type: 'SELECT_FIGHTER', unit: null, ideas } : null;
}

/** The fight phase with a trained model: it scores the whole list of the decision, the judge picks among its best few. */
export function createFightExpert({ model, keep = 3 }: { readonly model: ActModel; readonly keep?: number }): Expert {
  const choose = (look: Look, ideas: readonly FightIdea[]): Option[] => (ideas.length > 1 ? bestActs(look, model, ideas, keep) : ideas.map((i) => i.option));
  return {
    name: `${NAME} (${model.name})`,
    suggest(look) {
      const d = fightDecision(look);
      return d ? choose(look, d.ideas) : fightExpert.suggest(look);
    },
    answer(look, d) {
      if (d.kind === 'epic_challenge') return choose(look, epicIdeas(look, d));
      if (d.kind === 'counter_offensive') return choose(look, counterIdeas(look, d));
      return fightExpert.answer!(look, d);
    },
  };
}
