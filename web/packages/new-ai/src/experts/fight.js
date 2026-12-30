import { eligibleMeleeModelIndices } from '@w40k/engine/rules/fight';
import { addDamage, chanceToLose, damageOf, NO_DAMAGE } from '../facts/attack.ts';
import { gap, PX } from '../facts/geometry.ts';
import { bodyGap, brawl, engaged, ENGAGED } from '../facts/threat.ts';
import { asTarget, centre, placed, withBodies } from '../facts/world.ts';
import { enemies, outcomesOf, Prices, step } from './shared.ts';
import { windowOptions } from './stratagems.ts';
const NAME = 'fight';
const CARRY_ON = ['ALLOCATE_SAVES', 'APPLY_MELEE_SAVES', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'ROLL_DICE', 'CONFIRM_AND_RESOLVE_ATTACKS'];
export const fightExpert = {
    name: NAME,
    suggest(look) {
        const out = [];
        const say = (a) => { const { description: _d, ...rest } = a; return { ...rest, player: rest.player ?? look.seat }; };
        for (const t of CARRY_ON) {
            const a = look.offers.find((o) => o.type === t);
            if (a)
                return [step(look, NAME, 'carry on', [t === 'APPLY_MELEE_SAVES' ? { type: 'ALLOCATE_SAVES', payload: {}, player: look.seat } : say(a)])];
        }
        const prices = new Prices(look);
        for (const a of look.offers) {
            const id = String(a.unit_id ?? '');
            const b = look.world.bodies.get(id);
            switch (a.type) {
                case 'PILE_IN':
                    if (b)
                        out.push(...closer(look, b, 'PILE_IN'));
                    break;
                case 'CONSOLIDATE':
                    if (b)
                        out.push(...closer(look, b, 'CONSOLIDATE'), ...toObjective(look, b));
                    break;
                case 'END_PILE_IN':
                case 'END_CONSOLIDATION':
                case 'END_FIGHT':
                    out.push(step(look, NAME, String(a.type), [say(a)], look.world, -0.0004));
                    break;
                case 'SELECT_FIGHTER':
                    if (b)
                        out.push(step(look, NAME, `${b.name} fights`, [say(a)], look.world, urgency(look, prices, b)));
                    break;
                case 'ASSIGN_ATTACKS_UI':
                    if (b)
                        return strike(look, b);
                    break;
                case 'DECLINE_SWEEPING_ADVANCE':
                case 'DECLINE_ACROBATIC_ESCAPE':
                    out.push(step(look, NAME, String(a.type), [say(a)]));
                    break;
                default: break;
            }
        }
        return out;
    },
    answer(look, d) {
        if (d.kind === 'epic_challenge')
            return epic(look, d);
        if (d.kind === 'counter_offensive')
            return counter(look, d);
        return windowOptions(look, d, NAME, true);
    },
};
const facing = (look, b) => enemies(look).filter((e) => engaged(b, e));
/** Fighting first matters most for what we would lose by waiting: our damage, and theirs that it prevents. */
function urgency(look, prices, b) {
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
function moved(b, at) {
    const movements = {};
    b.models.forEach((m, i) => {
        if (at.paths[i].length < 2)
            return;
        const key = m.unit === b.id ? String(m.index) : `${m.unit}:${m.index}`;
        movements[key] = { x: at.spots[i].x, y: at.spots[i].y };
    });
    return { movements };
}
/** Pile in (12.03), or an Ongoing / Engaging consolidation (12.08): towards the enemy. */
function closer(look, b, type) {
    const now = facing(look, b);
    const range = type === 'PILE_IN' ? 5 : 3;
    const targets = now.length > 0 ? now : enemies(look).filter((e) => bodyGap(b, e) <= range * PX);
    const stay = step(look, NAME, `${b.name} stands`, [{ type, unit_id: b.id, movements: {}, player: look.seat }], look.world, 0.0001);
    if (targets.length === 0)
        return [stay];
    const out = [stay];
    // an Engaging consolidation starts a fight: only when it is ours to win
    const at = look.place.closeIn(b, targets, 3);
    if (at) {
        const there = placed(b, at.spots);
        if (!targets.every((t) => bodyGap(there, t) <= ENGAGED))
            return out;
        const reach = (x) => targets.reduce((s, t) => s + x.models.filter((m) => t.models.some((e) => gap(m.base, e.base) <= ENGAGED)).length, 0);
        let gain = type === 'PILE_IN' ? 0.0005 + 0.002 * (reach(there) - reach(b)) : 0;
        if (type === 'CONSOLIDATE' && now.length === 0) {
            const prices = new Prices(look);
            gain = Math.max(...targets.map((t) => prices.hit(t, brawl(b, t)) + prices.hit(b, brawl(t, b)) * 1.2));
        }
        out.push(step(look, NAME, `${b.name} ${type === 'PILE_IN' ? 'piles in' : 'consolidates'}`, [{ type, unit_id: b.id, ...moved(b, at), player: look.seat }], withBodies(look.world, [[b.id, there]]), gain));
    }
    return out;
}
/** 12.08 Objective consolidation. */
function toObjective(look, b) {
    if (facing(look, b).length > 0 || enemies(look).some((e) => bodyGap(b, e) <= 3 * PX))
        return [];
    const { table } = look.world;
    const out = [];
    for (const o of table.objectives) {
        const far = Math.min(...b.models.map((m) => table.toObjective(m.base, o)));
        if (far > 3 * PX)
            continue;
        const c = centre(b);
        const len = Math.hypot(o.at.x - c.x, o.at.y - c.y) || 1;
        for (const go of [2.8, 2]) {
            const to = { x: c.x + ((o.at.x - c.x) / len) * Math.min(len, go * PX), y: c.y + ((o.at.y - c.y) / len) * Math.min(len, go * PX) };
            const at = look.place.shuffle(b, to, 3, (m, s) => table.toObjective({ ...m.base, x: s.x, y: s.y, rot: s.rot }, o) <= 0 || Math.hypot(s.x - o.at.x, s.y - o.at.y) < Math.hypot(m.base.x - o.at.x, m.base.y - o.at.y) - 1);
            if (!at)
                continue;
            out.push(step(look, NAME, `${b.name} consolidates to ${o.id}`, [{ type: 'CONSOLIDATE', unit_id: b.id, ...moved(b, at), chosen_mode: 'objective', chosen_objective: o.id, player: look.seat }], withBodies(look.world, [[b.id, placed(b, at.spots)]])));
            break;
        }
    }
    return out;
}
/** For each choice of main enemy: every model strikes it if it can, else another enemy in reach (12.05). */
function strike(look, b) {
    const prices = new Prices(look);
    const foes = facing(look, b);
    const back = (e) => (e.flags.has_fought ? 0 : prices.hit(b, brawl(e, b)));
    const skip = step(look, NAME, `${b.name} strikes nobody`, [{ type: 'SKIP_UNIT', unit_id: b.id, player: look.seat }], look.world, foes.reduce((s, e) => s + back(e), 0) - 0.0005);
    const units = look.rules.state.units;
    const able = b.parts.flatMap((p) => {
        const u = units[p];
        if (!(u.models ?? []).some((m) => m.alive !== false))
            return [];
        return eligibleMeleeModelIndices(u, look.rules.state).map((i) => ({ unit: p, id: String(u.models[i].id), model: b.models.find((m) => m.unit === p && m.index === i) })).filter((x) => x.model);
    });
    // the unit part as a whole must be engaged with its target; the engine sorts out who can reach
    const partFaces = (part, e) => b.models.some((m) => m.unit === part && e.models.some((x) => gap(m.base, x.base) <= ENGAGED));
    const out = [];
    for (const main of foes) {
        const blows = new Map();
        const dealt = new Map();
        for (const a of able) {
            const reach = foes.filter((e) => partFaces(a.unit, e));
            const mineNow = reach.filter((e) => e.models.some((x) => gap(a.model.base, x.base) <= ENGAGED));
            const target = reach.includes(main) && (mineNow.length === 0 || mineNow.includes(main)) ? main : mineNow[0];
            if (!target)
                continue;
            const armed = b.stats.melee.filter((c) => c.unit === a.unit && c.models.includes(a.id));
            const per = (w) => damageOf(w, 1, asTarget(target), { charged: Boolean(b.flags.charged_this_turn) });
            const mainHand = armed.filter((c) => !c.weapon.extra).sort((x, y) => per(y.weapon).mean - per(x.weapon).mean)[0];
            for (const c of [...(mainHand ? [mainHand] : []), ...armed.filter((x) => x.weapon.extra)]) {
                const key = `${a.unit}|${c.weapon.id}|${target.id}`;
                const old = blows.get(key);
                if (old)
                    old.models.push(a.id);
                else
                    blows.set(key, { unit: a.unit, weapon: c.weapon, models: [a.id], target });
                dealt.set(target, addDamage(dealt.get(target) ?? NO_DAMAGE, per(c.weapon)));
            }
        }
        if (blows.size === 0)
            continue;
        let outcomes = [{ p: 1, world: look.world, bonus: 0 }];
        for (const [e, dmg] of dealt) {
            outcomes = outcomes.flatMap((o) => outcomesOf(o.world, e, dmg).map((x) => ({ p: o.p * x.p, world: x.world, bonus: 0 })));
        }
        // enemies still to fight strike back if they live
        outcomes = outcomes.map((o) => ({ ...o, bonus: foes.reduce((s, e) => s + (o.world.bodies.has(e.id) ? back(e) : 0), 0) }));
        const acts = [...blows.values()].map((x) => ({ type: 'ASSIGN_ATTACKS', unit_id: x.unit, target_id: x.target.id, weapon_id: x.weapon.id, attacking_models: x.models, player: look.seat }));
        acts.push({ type: 'CONFIRM_AND_RESOLVE_ATTACKS', player: look.seat });
        out.push({ by: NAME, label: `${b.name} strikes ${[...dealt.keys()].map((e) => e.name).join(' and ')}`, actions: acts, outcomes });
    }
    // an overrun fighter may pile in first (12.06)
    if (out.length === 0 && look.offers.some((a) => a.type === 'PILE_IN'))
        return [...closer(look, b, 'PILE_IN').filter((o) => Object.keys(o.actions[0].movements ?? {}).length > 0), skip];
    return [...out, skip];
}
// ── stratagems ──────────────────────────────────────────────────────────
/** 15.04 Epic Challenge: worth it when it is likely to kill a character that matters. */
function epic(look, d) {
    const prices = new Prices(look);
    const id = String(d.data.unit_id ?? '');
    const b = look.world.bodies.get(id) ?? [...look.world.bodies.values()].find((x) => x.parts.includes(id));
    const say = (type) => ({ type, unit_id: id, player: d.actingPlayer });
    let gain = 0;
    if (b)
        for (const e of facing(look, b)) {
            const led = e.parts.length > 1 ? e.models.filter((m) => m.unit !== e.id) : [];
            if (led.length === 0)
                continue;
            const wounds = led.reduce((s, m) => s + m.wounds, 0);
            gain = Math.max(gain, chanceToLose(brawl(b, e), wounds) * prices.kill(e) * 0.4);
        }
    return [step(look, NAME, 'no Epic Challenge', [say('DECLINE_EPIC_CHALLENGE')]), step(look, NAME, 'Epic Challenge', [say('USE_EPIC_CHALLENGE')], look.world, gain - prices.command())];
}
/** 15.12 Counter-offensive: strike next, before a unit that would otherwise be cut down. */
function counter(look, d) {
    const prices = new Prices(look);
    const out = [step(look, NAME, 'no Counter-offensive', [{ type: 'DECLINE_COUNTER_OFFENSIVE', player: d.actingPlayer }])];
    for (const u of (d.data.eligible_units ?? [])) {
        const id = typeof u === 'string' ? u : String(u.unit_id);
        const b = look.world.bodies.get(id);
        if (!b)
            continue;
        let gain = 0;
        for (const e of facing(look, b)) {
            if (e.flags.has_fought)
                continue;
            const lost = Math.min(1, brawl(e, b).mean / b.wounds);
            gain = Math.max(gain, prices.hit(e, brawl(b, e)) * lost + chanceToLose(brawl(b, e), e.wounds) * -prices.hit(b, brawl(e, b)));
        }
        out.push(step(look, NAME, `Counter-offensive: ${b.name}`, [{ type: 'USE_COUNTER_OFFENSIVE', unit_id: id, player: d.actingPlayer }], look.world, gain - 2 * prices.command()));
    }
    return out;
}
