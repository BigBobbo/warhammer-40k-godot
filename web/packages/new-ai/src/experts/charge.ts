// The charge expert. Before the roll: which unit charges (11.02). After it: which enemies, where every
// model ends, or no move at all (11.03–11.04). The fight that follows is judged together with the move.
import type { Decision } from '@w40k/net';
import { chanceToLose } from '../facts/attack.ts';
import { gap, PX } from '../facts/geometry.ts';
import type { Pt } from '../facts/geometry.ts';
import { twoD6 } from '../facts/dice.ts';
import { bodyGap, brawl, ENGAGED } from '../facts/threat.ts';
import { centre, hurt, isAircraft, placed, shifted, withBodies } from '../facts/world.ts';
import type { Body } from '../facts/world.ts';
import type { Dict } from '../position.ts';
import { enemies, flag, Prices, step } from './shared.ts';
import { windowOptions } from './stratagems.ts';
import type { Expert, Look, Option, Outcome } from './types.ts';

const NAME = 'charge';

export const chargeExpert: Expert = {
  name: NAME,
  suggest(look) {
    const out: Option[] = [];
    const declared = new Map<string, string[]>();
    for (const a of look.offers) {
      const id = String(a.actor_unit_id ?? '');
      const b = look.world.bodies.get(id);
      switch (a.type) {
        case 'DECLARE_CHARGE': declared.set(id, [...(declared.get(id) ?? []), ...((a.payload?.target_unit_ids ?? []) as unknown[]).map(String)]); break;
        case 'CHARGE_ROLL': return [step(look, NAME, 'roll the charge', [{ type: 'CHARGE_ROLL', actor_unit_id: id, player: look.seat }])];
        case 'APPLY_CHARGE_MOVE': if (b) return [...land(look, b, ((a.selectable_targets as unknown[])?.length ? a.selectable_targets : a.target_ids) as string[], Number(a.rolled_distance), 'APPLY_CHARGE_MOVE'), step(look, NAME, `${b.name} does not charge`, [{ type: 'SKIP_CHARGE', actor_unit_id: id, player: look.seat }], look.world, -0.0003)]; break;
        case 'COMPLETE_UNIT_CHARGE': return [step(look, NAME, 'charge done', [{ type: a.type, actor_unit_id: id, player: look.seat }])];
        case 'END_CHARGE': out.push(step(look, NAME, 'end charges', [{ type: 'END_CHARGE', player: look.seat }])); break;
        default: break;
      }
    }
    for (const [id, targets] of declared) {
      const b = look.world.bodies.get(id);
      if (b && !isAircraft(b)) out.push(...declare(look, b, targets));
    }
    return out;
  },
  answer(look, d) {
    switch (d.kind) {
      case 'command_reroll': return reroll(look, d);
      case 'heroic_intervention': return heroic(look, d);
      case 'tank_shock': return shock(look, d);
      default: return windowOptions(look, d, NAME);
    }
  },
};

/** Where the unit would stand after reaching `d`, roughly: middle to middle, stopping at the edge. */
function beside(b: Body, d: Body): Pt {
  const a = centre(b);
  const t = centre(d);
  const go = Math.max(0, bodyGap(b, d) - 4);
  const len = Math.hypot(t.x - a.x, t.y - a.y) || 1;
  return { x: a.x + ((t.x - a.x) * go) / len, y: a.y + ((t.y - a.y) * go) / len };
}

/** The fight after the charge: the charger strikes first (12.04), whoever is left strikes back. */
function fought(look: Look, b: Body, at: Body, targets: readonly Body[]): Outcome[] {
  let main = targets[0];
  let top = -1;
  for (const d of targets) { const v = (Math.min(1, brawl(b, d).mean / d.wounds)) * d.stats.points; if (v > top) { top = v; main = d; } }
  const dealt = brawl(b, main);
  const dead = chanceToLose(dealt, main.wounds);
  const others = targets.filter((t) => t !== main).reduce((s, t) => s + brawl(t, b).mean, 0);
  const hit = (dmg: number): Body | null => hurt(at, Math.min(dmg, at.wounds));
  const out: Outcome[] = [];
  if (dead > 0.005) out.push({ p: dead, world: withBodies(look.world, [[b.id, hit(others)], [main.id, null]]) });
  if (dead < 0.995) {
    const left = hurt(main, Math.min(dealt.mean, main.wounds * 0.8));
    out.push({ p: 1 - dead, world: withBodies(look.world, [[b.id, hit(others + (left ? brawl(left, b).mean : 0))], [main.id, left]]) });
  }
  return out;
}

const value = (look: Look, outs: readonly Outcome[]): number => outs.reduce((s, o) => s + o.p * (look.judge.winChance(o.world, look.seat) + (o.bonus ?? 0)), 0);

function declare(look: Look, b: Body, ids: readonly string[]): Option[] {
  const now = look.judge.winChance(look.world, look.seat);
  const ways = ids.map((id) => look.world.bodies.get(id)).filter((d): d is Body => d !== undefined).map((d) => {
    const at = shifted(b, beside(b, d), { charged_this_turn: true });
    return { d, need: Math.max(2, Math.ceil(bodyGap(b, d) / PX - 1)), gain: value(look, fought(look, b, at, [d])) - now };
  }).filter((w) => w.gain > 0 || look.wide > 1);
  if (ways.length === 0) return [];
  let total = 0;
  for (let r = 2; r <= 12; r++) {
    const p = twoD6(r) - twoD6(r + 1);
    total += p * Math.max(0, ...ways.filter((w) => w.need <= r).map((w) => w.gain));
  }
  // walls and other models get in the way now and then
  return [step(look, NAME, `${b.name} declares a charge`, [{ type: 'DECLARE_CHARGE', actor_unit_id: b.id, payload: { target_unit_ids: [...ids] }, player: look.seat }], look.world, total * 0.9 - 0.0002)];
}

/** Every way to end the charge move, for one enemy or two at once. */
function land(look: Look, b: Body, ids: readonly string[], inches: number, type: string): Option[] {
  const near = ids.map((id) => look.world.bodies.get(id)).filter((d): d is Body => d !== undefined && bodyGap(b, d) <= (inches * PX) + ENGAGED);
  const sets: Body[][] = near.map((d) => [d]);
  for (let i = 0; i < near.length; i++) for (let j = i + 1; j < near.length; j++) if (bodyGap(near[i], near[j]) < 8 * PX) sets.push([near[i], near[j]]);
  if (look.wide > 1) for (let i = 0; i < near.length; i++) for (let j = i + 1; j < near.length; j++) for (let k = j + 1; k < near.length; k++) sets.push([near[i], near[j], near[k]]);
  const out: Option[] = [];
  for (const set of sets) {
    for (const way of look.place.charge(b, set, inches, look.wide > 1 ? 2 * look.wide : 0)) {
      const at = placed(b, way.spots, { charged_this_turn: true });
      const per: Dict = {};
      b.models.forEach((m, i) => { if (way.paths[i].length > 1) per[m.unit === b.id ? m.id : `${m.unit}:${m.id}`] = way.paths[i].map((p) => [p.x, p.y]); });
      if (Object.keys(per).length === 0) continue;
      // a leader that stays is named too, or the game takes it along with its unit
      b.models.forEach((m, i) => { if (m.unit !== b.id && way.paths[i].length < 2) per[`${m.unit}:${m.id}`] = [[m.base.x, m.base.y], [m.base.x, m.base.y]]; });
      const payload: Dict = { per_model_paths: per };
      if (type === 'APPLY_CHARGE_MOVE') {
        // 19.01 an Attached unit is one unit, but the engine names its characters one by one: name those we end engaged with
        payload.target_unit_ids = set.flatMap((d) => d.parts.filter((p) => ids.includes(p) && d.models.some((x) => x.unit === p && at.models.some((m) => gap(m.base, x.base) <= ENGAGED))));
      }
      out.push({ by: NAME, label: `${b.name} charges ${set.map((d) => d.name).join(' and ')}`, actions: [{ type, actor_unit_id: b.id, player: b.owner, payload }], outcomes: fought(look, b, at, set) });
    }
  }
  return out;
}

/** 15.02 Command Re-roll of a charge roll that reaches nobody worth reaching. */
function reroll(look: Look, d: Decision): Option[] {
  const prices = new Prices(look);
  const say = (type: string): Dict => ({ type, actor_unit_id: String(d.data.unit_id), player: d.actingPlayer });
  const keep = step(look, NAME, 'keep the roll', [say('DECLINE_COMMAND_REROLL')]);
  const b = look.world.bodies.get(String(d.data.unit_id));
  const ctx = (d.data.roll_context ?? {}) as Dict;
  const rolled = Number(ctx.total ?? ctx.roll_total ?? ctx.distance ?? NaN);
  if (!b || !Number.isFinite(rolled)) return [keep];
  const ways = enemies(look).filter((e) => bodyGap(b, e) <= 12 * PX).map((e) => ({ need: Math.ceil(bodyGap(b, e) / PX - 1), gain: value(look, fought(look, b, shifted(b, beside(b, e)), [e])) - prices.now }));
  const got = Math.max(0, ...ways.filter((w) => w.need <= rolled).map((w) => w.gain));
  let again = 0;
  for (let r = 2; r <= 12; r++) again += (twoD6(r) - twoD6(r + 1)) * Math.max(0, ...ways.filter((w) => w.need <= r).map((w) => w.gain));
  return [keep, step(look, NAME, 'Command Re-roll the charge', [say('USE_COMMAND_REROLL')], look.world, again * 0.9 - got - prices.command())];
}

/** 15.11 Heroic Intervention: a unit of ours charges in the enemy's Charge phase. */
function heroic(look: Look, d: Decision): Option[] {
  const prices = new Prices(look);
  const say = (type: string, more: Dict = {}): Dict => ({ type, player: d.actingPlayer, ...more });
  const l = ((look.rules.state.phase_state as Dict)?.charge ?? {}) as Dict;
  const pend = (l.heroic_intervention_pending_charge ?? {}) as Dict;
  const active = String(l.heroic_intervention_unit_id ?? '');
  if (active !== '' && pend.distance !== undefined) {
    const b = look.world.bodies.get(active);
    const giveUp = step(look, NAME, 'the intervention falls short', [say('ABORT_HEROIC_INTERVENTION_MOVE', { actor_unit_id: active })], look.world, -0.0003);
    return b ? [...land(look, b, ((pend.targets ?? []) as unknown[]).map(String), Number(pend.distance), 'APPLY_HEROIC_INTERVENTION_MOVE'), giveUp] : [giveUp];
  }
  const out = [step(look, NAME, 'no Heroic Intervention', [say('DECLINE_HEROIC_INTERVENTION')])];
  for (const u of (d.data.eligible_units ?? []) as (Dict | string)[]) {
    const id = typeof u === 'string' ? u : String(u.unit_id);
    const b = look.world.bodies.get(id);
    if (!b) continue;
    // "Leap to Defend": only a unit that charged this turn may be the target, and the game takes the nearest
    const e = enemies(look).filter((x) => flag(x, 'charged_this_turn')).sort((x, y) => bodyGap(b, x) - bodyGap(b, y))[0];
    const g = e ? bodyGap(b, e) / PX : 99;
    if (!e || isAircraft(e) || g > 7 || g <= 2) continue;
    const gain = value(look, fought(look, b, shifted(b, beside(b, e)), [e])) - prices.now;
    out.push(step(look, NAME, `Heroic Intervention: ${b.name}`, [say('USE_HEROIC_INTERVENTION', { unit_id: id, mode: 'leap_to_defend' })], look.world, gain * twoD6(g - 1) * 0.85 - prices.command()));
  }
  return out;
}

/** 15.10 Tank Shock: about one mortal wound for every three dice. */
function shock(look: Look, d: Decision): Option[] {
  const prices = new Prices(look);
  const id = String(d.data.vehicle_unit_id ?? '');
  const b = look.world.bodies.get(id);
  const say = (type: string, more: Dict = {}): Dict => ({ type, actor_unit_id: id, player: d.actingPlayer, ...more });
  const out = [step(look, NAME, 'no Tank Shock', [say('DECLINE_TANK_SHOCK')])];
  const mean = b ? Math.min(6, b.stats.toughness / 3) : 2;
  for (const t of (d.data.eligible_targets ?? []) as (Dict | string)[]) {
    const tid = typeof t === 'string' ? t : String(t.unit_id ?? t.id);
    const e = look.world.bodies.get(tid);
    if (e) out.push(step(look, NAME, `Tank Shock into ${e.name}`, [say('USE_TANK_SHOCK', { payload: { target_unit_id: tid }, target_unit_id: tid })], look.world, prices.hit(e, { mean, variance: mean }) - prices.command()));
  }
  return out;
}
