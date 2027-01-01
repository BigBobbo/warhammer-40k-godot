// The fight expert: pile in, who fights next, whom each model strikes, and consolidating. It weighs what
// the enemy will do in reply (units still to fight, 12.04).
import type { Decision } from '@w40k/net';
import { generateWeaponId } from '@w40k/engine/data';
import { fightLegalStrikes, fightMeleeTargetsForComponent } from '@w40k/engine/phases/fight';
import { modelsEngagedWithTarget } from '@w40k/engine/rules/fight';
import { addDamage, chanceToLose, damageOf, NO_DAMAGE } from '../facts/attack.ts';
import type { Damage, Weapon } from '../facts/attack.ts';
import { gap, PX } from '../facts/geometry.ts';
import { bodyGap, brawl, engaged, ENGAGED } from '../facts/threat.ts';
import { asTarget, centre, placed, withBodies } from '../facts/world.ts';
import type { Body, World } from '../facts/world.ts';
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
