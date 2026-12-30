import { previewEnv } from '@w40k/engine/preview/shooting';
import { getEligibleShooterModels, getEligibleTargets, validateBlastTargeting } from '@w40k/engine/targeting';
import { addDamage, damageOf, NO_DAMAGE } from '../facts/attack.ts';
import { PX } from '../facts/geometry.ts';
import { bestVolley, bodyGap, ENGAGED, hidden } from '../facts/threat.ts';
import { asTarget, isBig, onTable } from '../facts/world.ts';
import { enemies, flag, outcomesOf, Prices, step } from './shared.ts';
import { windowOptions } from './stratagems.ts';
const NAME = 'shooting';
/** Actions that only move an attack along; whoever may send them does so at once. */
const CARRY_ON = ['ALLOCATE_SAVES', 'APPLY_SAVES', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'CONTINUE_SEQUENCE', 'COMPLETE_SHOOTING_FOR_UNIT', 'RESOLVE_SHOOTING', 'CONFIRM_TARGETS'];
export const shootingExpert = {
    name: NAME,
    suggest(look) {
        for (const t of CARRY_ON) {
            const a = look.offers.find((o) => o.type === t);
            if (a)
                return [step(look, NAME, 'carry on', [t === 'APPLY_SAVES' ? { type: 'ALLOCATE_SAVES', payload: {}, player: look.seat } : clean(a, look.seat)])];
        }
        const prices = new Prices(look);
        const out = [];
        for (const a of look.offers) {
            const id = String(a.actor_unit_id ?? a.grenade_unit_id ?? '');
            const b = look.world.bodies.get(id);
            if (a.type === 'SELECT_SHOOTER' && b)
                out.push(...shots(look, prices, b));
            else if ((a.type === 'PERFORM_SECONDARY_ACTION' || a.type === 'START_ACTION') && b)
                out.push(action(look, prices, b, a));
            else if (a.type === 'END_SHOOTING')
                out.push(step(look, NAME, 'end shooting', [{ type: 'END_SHOOTING', player: look.seat }]));
        }
        return out;
    },
    answer(look, d) {
        return d.kind === 'fire_overwatch' ? overwatch(look, d) : windowOptions(look, d, NAME);
    },
};
function clean(a, player) {
    const { description: _d, ...rest } = a;
    return { ...rest, player: rest.player ?? player };
}
/** Every gun the unit may fire, at every unit it may fire it at, as the engine allows. */
function aims(look, b) {
    const { rules } = look;
    const deps = previewEnv(rules.ctx, rules.state).targeting;
    const targets = getEligibleTargets(b.id, rules.state, deps);
    const byId = new Map();
    for (const c of b.stats.ranged)
        byId.set(c.weapon.id, c.weapon);
    const running = flag(b, 'advanced') && !flag(b, 'effect_advance_and_shoot'); // 09.06: [ASSAULT] weapons only
    const out = [];
    for (const [tid, t] of Object.entries(targets)) {
        const d = look.world.bodies.get(tid);
        if (!d || !onTable(d))
            continue;
        const cover = hidden(d, look.world.table);
        for (const wid of (t.weapons_in_range ?? [])) {
            const weapon = byId.get(wid);
            if (!weapon || (running && !weapon.assault) || !validateBlastTargeting(b.id, tid, wid, rules.state, deps).valid)
                continue;
            // 10.06, 24.05: no [BLAST] at a unit any of ours is locked with, this one included
            if (weapon.blast > 0 && [...look.world.bodies.values()].some((f) => f.owner === b.owner && onTable(f) && bodyGap(f, d) <= ENGAGED))
                continue;
            const models = getEligibleShooterModels(b.id, wid, tid, rules.state, deps).eligible.map(String);
            if (models.length === 0)
                continue;
            const damage = damageOf(weapon, models.length, asTarget(d), { cover, half: bodyGap(b, d) / PX <= weapon.range / 2, stationary: !b.flags.moved });
            out.push({ weapon, models, damage, target: d });
        }
    }
    return out;
}
function shots(look, prices, b) {
    const all = aims(look, b);
    if (all.length === 0)
        return [];
    const targets = [...new Set(all.map((a) => a.target))];
    const seen = new Set();
    const out = [];
    // aim everything at each target in turn; guns that cannot reach it take their own best target
    for (const main of targets) {
        for (const split of [false, true]) {
            const plan = choose(prices, all, main, split, b);
            if (plan.length === 0)
                continue;
            const key = plan.map((a) => `${a.weapon.id}>${a.target.id}`).sort().join();
            if (seen.has(key))
                continue;
            seen.add(key);
            out.push(fire(look, b, plan));
        }
    }
    return out;
}
/** One target per gun. With `split`, a gun only joins in while the target is still likely to live. */
function choose(prices, all, main, split, b) {
    const guns = new Map();
    for (const a of all)
        guns.set(a.weapon.gun, [...(guns.get(a.weapon.gun) ?? []), a]);
    const dealt = new Map();
    const plan = [];
    const gain = (a) => { const had = dealt.get(a.target) ?? NO_DAMAGE; return prices.hit(a.target, addDamage(had, a.damage)) - prices.hit(a.target, had); };
    const order = [...guns.values()].sort((x, y) => Math.max(...y.map((a) => a.damage.mean)) - Math.max(...x.map((a) => a.damage.mean)));
    for (const options of order) {
        const at = options.filter((a) => a.target === main);
        const pool = at.length > 0 && !split ? at : options;
        let top = null;
        let high = 0;
        for (const a of pool) {
            const g = gain(a) * (a.target === main ? 1.02 : 1);
            if (g > high) {
                high = g;
                top = a;
            }
        }
        if (!top)
            continue;
        plan.push(top);
        dealt.set(top.target, addDamage(dealt.get(top.target) ?? NO_DAMAGE, top.damage));
    }
    if (!plan.some((a) => a.target === main))
        return [];
    if (isBig(b))
        return plan;
    // 24.07: a model fires its [CLOSE-QUARTERS] weapons or its other guns, never both
    const cq = plan.filter((a) => a.weapon.closeQuarters);
    const rest = plan.filter((a) => !a.weapon.closeQuarters);
    if (cq.length === 0 || rest.length === 0)
        return plan;
    const sum = (l) => l.reduce((s, a) => s + prices.hit(a.target, a.damage), 0);
    const [keep, other] = sum(cq) > sum(rest) ? [cq, rest] : [rest, cq];
    const busy = new Set(keep.flatMap((a) => a.models));
    return [...keep, ...other.map((a) => ({ ...a, models: a.models.filter((m) => !busy.has(m)) })).filter((a) => a.models.length > 0)];
}
function fire(look, b, plan) {
    const dealt = new Map();
    for (const a of plan)
        dealt.set(a.target, addDamage(dealt.get(a.target) ?? NO_DAMAGE, a.damage));
    const shot = { ...b, flags: { ...b.flags, has_shot: true } };
    // the biggest target decides the split outcomes, the others are taken as expected
    const hits = [...dealt].sort((x, y) => y[1].mean / y[0].wounds - x[1].mean / x[0].wounds);
    let outcomes = [{ p: 1, world: look.world }];
    for (const [d, dmg] of hits.slice(0, 2))
        outcomes = outcomes.flatMap((o) => outcomesOf(o.world, d, dmg).map((x) => ({ p: o.p * x.p, world: x.world })));
    outcomes = outcomes.map((o) => ({ p: o.p, world: { ...o.world, bodies: new Map(o.world.bodies).set(b.id, shot) } }));
    const assignments = plan.map((a) => ({ weapon_id: a.weapon.id, target_unit_id: a.target.id, model_ids: [...a.models] }));
    return { by: NAME, label: `${b.name} shoots ${hits.map(([d]) => d.name).join(' and ')}`, actions: [{ type: 'SHOOT', actor_unit_id: b.id, player: look.seat, payload: { assignments } }], outcomes };
}
/** An action (11.07): points instead of shooting. The points count when it completes at the end of the turn. */
function action(look, prices, b, a) {
    // an action that would not complete as the table stands (on_track false) needs the turn to go right first
    // a marker that stays on the table goes on paying in the turns to come
    const later = Number(a.payload?.vp_later ?? 0) * 0.7 * Math.max(0, 5 - look.world.round);
    const vp = (Number(a.payload?.vp_value ?? 2) + later) * (a.payload?.on_track === false ? 0.15 : 0.9);
    const paid = look.judge.winChance(look.world, look.seat, vp) - prices.now;
    return step(look, NAME, `${b.name}: ${String(a.payload?.action_name ?? a.type)}`, [clean(a, look.seat)], look.world, paid);
}
// ── Fire Overwatch (15.08): one unit, only sixes hit ────────────────────
function overwatch(look, d) {
    const prices = new Prices(look);
    const out = [step(look, NAME, 'no Fire Overwatch', [{ type: 'DECLINE_FIRE_OVERWATCH', player: d.actingPlayer }])];
    const targetId = String(d.data.enemy_unit_id ?? '');
    const ids = (d.data.eligible_units ?? []).map((u) => (typeof u === 'string' ? u : String(u.unit_id)));
    for (const id of ids) {
        const b = look.world.bodies.get(id);
        if (!b)
            continue;
        for (const e of targetId ? [look.world.bodies.get(targetId)] : enemies(look)) {
            if (!e || !onTable(e))
                continue;
            const g = bodyGap(b, e) / PX;
            if (g > 24)
                continue;
            const dmg = bestVolley(b, e, g, { sixes: true }).reduce((s, x) => addDamage(s, x.damage), NO_DAMAGE);
            if (dmg.mean <= 0.2)
                continue;
            out.push({ by: NAME, label: `Fire Overwatch: ${b.name}`, actions: [{ type: 'USE_FIRE_OVERWATCH', actor_unit_id: id, unit_id: id, enemy_unit_id: e.id, player: d.actingPlayer, payload: { shooter_unit_id: id, enemy_unit_id: e.id } }], outcomes: outcomesOf(look.world, e, dmg).map((o) => ({ ...o, bonus: -prices.command() })) });
        }
    }
    return out;
}
