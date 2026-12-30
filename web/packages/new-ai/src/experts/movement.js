import { dist, PX } from '../facts/geometry.ts';
import { bodyGap, engaged, ENGAGED } from '../facts/threat.ts';
import { centre, has, isAircraft, isBig, onTable, placed, shifted, withBodies } from '../facts/world.ts';
import { best, enemies, flag, followUp, groupPositions, marching, mine, Prices, step } from './shared.ts';
import { windowOptions } from './stratagems.ts';
const NAME = 'movement';
/** How many rough ideas per unit are kept for exact placement. */
const KEEP = 5;
export const movementExpert = {
    name: NAME,
    suggest(look) {
        const prices = new Prices(look);
        const foes = enemies(look);
        const started = Object.entries((look.rules.state.phase_state?.movement?.active_moves ?? {})).find(([id, m]) => !m.completed && !flag(look.world.bodies.get(id) ?? { flags: { moved: true } }, 'moved'));
        if (started)
            return finishMove(look, prices, foes, started[0], started[1]);
        const out = [];
        const seen = new Set();
        for (const a of look.offers) {
            const id = String(a.actor_unit_id ?? a.unit_id ?? '');
            const b = look.world.bodies.get(id);
            if (a.type === 'END_MOVEMENT') {
                out.push(step(look, NAME, 'end movement', [{ type: 'END_MOVEMENT', player: look.seat }], lateReserves(look), 0));
                continue;
            }
            // 09.07: a desperate escape can destroy the whole unit, and the game still waits for its move to end
            if (!b && a.type === 'CONFIRM_UNIT_MOVE')
                out.push(step(look, NAME, 'close the move of a destroyed unit', [{ type: a.type, actor_unit_id: id, player: look.seat }], look.world, 0));
            if (!b || seen.has(`${a.type}|${id}`))
                continue;
            seen.add(`${a.type}|${id}`);
            // the game lists some units that cannot move after all (just arrived, say)
            if (String(a.type).startsWith('BEGIN_') && look.rules.refusal(begin(look, a.type, id)) !== null)
                continue;
            switch (a.type) {
                case 'BEGIN_NORMAL_MOVE':
                    out.push(...moves(look, prices, foes, b, 'NORMAL', b.stats.move, begin(look, a.type, id)));
                    break;
                case 'BEGIN_ADVANCE':
                    out.push(...advance(look, prices, foes, b));
                    break;
                case 'BEGIN_FALL_BACK':
                    out.push(...moves(look, prices, foes, b, 'FALL_BACK', b.stats.move, begin(look, a.type, id)));
                    break;
                case 'PLACE_REINFORCEMENT':
                    out.push(...arrive(look, prices, foes, b));
                    break;
                case 'DISEMBARK_UNIT':
                    out.push(...disembark(look, prices, foes, b));
                    break;
                default: break;
            }
        }
        return out;
    },
    answer(look, d) {
        if (d.kind === 'rapid_ingress')
            return rapidIngress(look, d);
        return windowOptions(look, d, NAME);
    },
};
const begin = (look, type, id, payload = {}) => ({ type, actor_unit_id: id, payload, player: look.seat });
/** 20.03: whatever is still in reserve at the end of round 3 is destroyed. */
function lateReserves(look) {
    if (look.world.round < 3)
        return look.world;
    return withBodies(look.world, mine(look).filter((b) => b.where === 'reserves').map((b) => [b.id, null]));
}
// ── moving on the table ─────────────────────────────────────────────────
export function doing(look, b, kind) {
    const lets = (k) => flag(b, k);
    const can = !flag(b, 'cannot_charge');
    switch (kind) {
        case 'ADVANCE': return { guns: lets('effect_advance_and_shoot') ? 'all' : 'assault', charge: lets('effect_advance_and_charge') };
        case 'FALL_BACK': return { guns: lets('effect_fall_back_and_shoot') ? 'all' : 'none', charge: lets('effect_fall_back_and_charge') };
        default: return { guns: 'all', charge: can };
    }
}
const with1 = (look, b, at) => withBodies(look.world, [[b.id, at]]);
/** Win chance of the unit ending there, with what it can still do this turn. */
function worth(look, prices, foes, b, moved, can) {
    return look.judge.winChance(with1(look, b, moved), look.seat) + followUp(look, prices, moved, can, foes);
}
function flight(b) {
    // 21.03: FLY units may take to the skies: 2" less, over everything
    return has(b, 'FLY') ? [{}, { flying: true }] : [{}];
}
const reachFor = (inches, o) => (o.flying ? Math.max(0, inches - 2) : inches);
function moves(look, prices, foes, b, kind, inches, first, opts = flight(b)) {
    const can = doing(look, b, kind);
    const now = followUp(look, prices, b, doing(look, b, 'STAY'), foes);
    const stay = look.judge.winChance(look.world, look.seat) + now;
    const flags = kind === 'ADVANCE' ? { advanced: true, moved: true } : kind === 'FALL_BACK' ? { fell_back: true, moved: true } : { moved: true };
    const out = [];
    for (const o of opts) {
        const cap = reachFor(inches, o);
        if (cap <= 0)
            continue;
        const mode = kind === 'FALL_BACK' && !isBig(b) ? { ...o, through: escapes(look, b) } : o;
        const rough = look.place.moveSpots(b, cap, mode).map((s) => ({ s, v: worth(look, prices, foes, b, shifted(b, s.at, flags), can) }));
        for (const { s, v } of thin(rough, KEEP)) {
            if (kind !== 'FALL_BACK' && first && v <= stay + 1e-5)
                continue;
            const make = (at, actions) => step(look, NAME, `${kind.toLowerCase()} ${b.name}${o.flying ? ' (flying)' : ''}`, actions, with1(look, b, at), followUp(look, prices, at, can, foes) - now);
            out.push({ ...make(shifted(b, s.at, flags), []), finish: () => {
                    const at = look.place.move(b, s, cap, mode);
                    if (!at)
                        return null;
                    const acts = first ? [o.flying ? { ...first, payload: { ...first.payload, take_to_skies: true } } : first] : [];
                    const order = marching(b, at.spots);
                    if (!order)
                        return null;
                    for (const i of order) {
                        const m = b.models[i];
                        const p = at.spots[i];
                        const stays = dist(m.base, p) < 1 && Math.abs(p.rot - m.base.rot) < 1e-6;
                        // the engine moves a leader along with its unit unless it is told where to stand
                        if (stays && m.unit !== b.id)
                            acts.push(...stage(look, b, m.unit, m.id, [m.base], m.base.rot));
                        else if (!stays)
                            acts.push(...stage(look, b, m.unit, m.id, at.paths[i].slice(1), p.rot));
                    }
                    return make(placed(b, at.spots, flags), [...acts, { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: b.id, player: look.seat }]);
                } });
        }
    }
    return out;
}
/** The best few ideas that are not all the same place. */
function thin(list, count) {
    const out = [];
    for (const x of list.sort((a, b) => b.v - a.v)) {
        if (out.length >= count)
            break;
        if (out.every((o) => dist(o.s.at, x.s.at) > 1.2 * PX))
            out.push(x);
    }
    return out;
}
/** One model's move, corner by corner. */
function stage(look, b, unit, model, path, rot) {
    return path.map((p) => ({ type: 'STAGE_MODEL_MOVE', actor_unit_id: b.id, player: look.seat, payload: { model_id: model, model_source_unit_id: unit, dest: [p.x, p.y], rotation: rot } }));
}
/** 09.07: a unit falling back in a desperate escape may pass through the enemies it is engaged with. */
function escapes(look, b) {
    return new Set(b.shocked ? enemies(look).filter((e) => engaged(b, e)).map((e) => e.id) : []);
}
/** 09.05: the roll comes first; the place is chosen when it is known. */
function advance(look, prices, foes, b) {
    if (isAircraft(b))
        return [];
    const can = doing(look, b, 'ADVANCE');
    const flags = { advanced: true, moved: true };
    const now = followUp(look, prices, b, doing(look, b, 'STAY'), foes);
    const c = centre(b);
    const spots = look.place.moveSpots(b, b.stats.move + 6).map((s) => ({ s, d: s.route ? s.route.inches : dist(c, s.at) / PX, v: 0 }));
    if (spots.length === 0)
        return [];
    for (const x of spots)
        x.v = worth(look, prices, foes, b, shifted(b, x.s.at, flags), can);
    const outcomes = [];
    for (let r = 1; r <= 6; r++) {
        let top = null;
        for (const x of spots)
            if (x.d <= b.stats.move + r && (!top || x.v > top.v))
                top = x;
        if (!top)
            return [];
        const at = shifted(b, top.s.at, flags);
        outcomes.push({ p: 1 / 6, world: with1(look, b, at), bonus: followUp(look, prices, at, can, foes) - now - 0.0005 });
    }
    return [{ by: NAME, label: `advance ${b.name}`, actions: [begin(look, 'BEGIN_ADVANCE', b.id)], outcomes }];
}
/** A move already announced (an advance after its roll, or one a stratagem window interrupted). */
function finishMove(look, prices, foes, id, m) {
    const b = look.world.bodies.get(id);
    if (!b)
        return [];
    const kind = String(m.mode);
    const cap = Number(m.move_cap_inches ?? 0);
    const out = [];
    const staged = (m.staged_moves ?? []).length > 0;
    if (staged)
        out.push(step(look, NAME, 'start the move again', [{ type: 'RESET_UNIT_MOVE', actor_unit_id: id, player: look.seat }], look.world, 0.5));
    else
        out.push(...moves(look, prices, foes, b, kind, cap, null, [{ flying: Boolean(m.took_to_skies) }]));
    // 09.05: having advanced, the unit may still stay where it is
    if (kind !== 'FALL_BACK' && !staged) {
        const still = { ...b, flags: { ...b.flags, moved: true, advanced: kind === 'ADVANCE' } };
        out.push(step(look, NAME, `${b.name} stays`, [{ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: id, player: look.seat }], with1(look, b, still), followUp(look, prices, b, doing(look, b, kind), foes) - followUp(look, prices, b, doing(look, b, 'STAY'), foes)));
    }
    return out;
}
function arrivals(look, b) {
    const { table, round } = look.world;
    const away = 8 * PX + 4; // 20.04, 24.09: more than 8"
    const out = [];
    const u = look.rules.state.units[b.id];
    if (/deep strike/i.test(b.stats.abilities) || u.reserve_type === 'deep_strike')
        out.push({ type: 'deep_strike', rules: { away } });
    if (u.reserve_type !== 'deep_strike') {
        const foeZone = table.zones[b.owner === 1 ? 2 : 1];
        // 20.04: wholly within 6" of a battlefield edge; not in the enemy's deployment zone before round 3
        out.push({ type: 'strategic_reserves', rules: { away, test: (m, at) => {
                    const r = m.base.r;
                    const edge = Math.min(at.x, at.y, table.width - at.x, table.height - at.y);
                    return edge + r <= 6 * PX - 1 && (round >= 3 || !overlapsZone(at, r, foeZone));
                } } });
    }
    return out;
}
function overlapsZone(at, r, zone) {
    if (zone.length < 3)
        return false;
    let inside = false;
    let near = Infinity;
    for (let i = 0, j = zone.length - 1; i < zone.length; j = i++) {
        const p = zone[i];
        const q = zone[j];
        if (p.y > at.y !== q.y > at.y && at.x < ((q.x - p.x) * (at.y - p.y)) / (q.y - p.y) + p.x)
            inside = !inside;
        const l = (q.x - p.x) ** 2 + (q.y - p.y) ** 2 || 1;
        const t = Math.max(0, Math.min(1, ((at.x - p.x) * (q.x - p.x) + (at.y - p.y) * (q.y - p.y)) / l));
        near = Math.min(near, Math.hypot(at.x - p.x - t * (q.x - p.x), at.y - p.y - t * (q.y - p.y)));
    }
    return inside || near < r + 1;
}
function arrive(look, prices, foes, b, type = 'PLACE_REINFORCEMENT', mover = true) {
    const out = [];
    const can = mover ? { guns: 'all', charge: !isAircraft(b) } : { guns: 'none', charge: false };
    for (const way of arrivals(look, b)) {
        const spots = look.place.setupSpots(b, way.rules, 2.5);
        const at = (p) => placed(b, b.models.map((m) => ({ x: p.x, y: p.y, rot: m.base.rot })), { arrived: true });
        for (const p of best(spots, (s) => worth(look, prices, foes, b, at(s), can), KEEP)) {
            const make = (to, actions) => step(look, NAME, `${b.name} arrives (${way.type})`, actions, with1(look, b, to), followUp(look, prices, to, can, foes));
            out.push({ ...make(at(p), []), finish: () => {
                    const fit = look.place.setup(b, p, way.rules);
                    if (!fit)
                        return null;
                    const pos = groupPositions(look, b, fit);
                    const a = { type, unit_id: b.id, model_positions: pos[b.id].positions, model_rotations: pos[b.id].rotations, placement_type: way.type, player: look.seat };
                    const joined = b.parts.slice(1);
                    if (joined.length > 0) {
                        a.character_model_positions = Object.fromEntries(joined.map((j) => [j, pos[j].positions]));
                        a.character_model_rotations = Object.fromEntries(joined.map((j) => [j, pos[j].rotations]));
                    }
                    return make(placed(b, fit.spots, { arrived: true }), [a]);
                } });
        }
    }
    return out;
}
function rapidIngress(look, d) {
    const prices = new Prices(look);
    const foes = enemies(look);
    const waiting = String(look.rules.state.phase_state?.movement?._rapid_ingress_unit_id ?? '');
    const say = (type, more = {}) => ({ type, player: d.actingPlayer, ...more });
    if (waiting !== '') {
        const b = look.world.bodies.get(waiting);
        return [...(b ? arrive(look, prices, foes, b, 'PLACE_RAPID_INGRESS_REINFORCEMENT', false) : []), step(look, NAME, 'no room for Rapid Ingress', [say('DECLINE_RAPID_INGRESS')], look.world, -0.001)];
    }
    const out = [step(look, NAME, 'no Rapid Ingress', [say('DECLINE_RAPID_INGRESS')])];
    const ids = (d.data.eligible_units ?? []).map((u) => (typeof u === 'string' ? u : String(u.unit_id)));
    for (const id of ids) {
        const b = look.world.bodies.get(id);
        if (!b)
            continue;
        const top = arrive(look, prices, foes, b, 'PLACE_RAPID_INGRESS_REINFORCEMENT', false).find((o) => o.finish?.());
        if (top)
            out.push({ ...top, finish: undefined, label: `Rapid Ingress: ${b.name}`, actions: [say('USE_RAPID_INGRESS', { unit_id: id })], outcomes: top.outcomes.map((o) => ({ ...o, bonus: (o.bonus ?? 0) - prices.command() })) });
    }
    return out;
}
// ── getting out of a transport (18.04) ──────────────────────────────────
function disembark(look, prices, foes, b) {
    const carrier = b.inside ? look.world.bodies.get(b.inside) : undefined;
    if (!carrier || !onTable(carrier))
        return [];
    const drove = flag(carrier, 'moved') || flag(carrier, 'moved_this_phase');
    const range = (drove || !engaged3(look, carrier) ? 3 : 6) * PX;
    const hull = carrier.models[0].base;
    const rules = { away: ENGAGED + 2, test: (m, at) => Math.max(0, bodyGap({ ...b, models: [{ ...m, base: { ...m.base, x: at.x, y: at.y, rot: at.rot } }] }, carrier)) + 2 * m.base.r <= range - 2 && dist(at, hull) > 0 };
    const spots = look.place.setupSpots(b, rules, 1.5);
    const can = { guns: 'all', charge: !drove };
    const spread = (p) => placed(b, b.models.map((m) => ({ x: p.x, y: p.y, rot: m.base.rot })), { disembarked: true });
    // stepping out before the transport moves leaves the unit's own move to come
    const later = (p) => {
        let top = worth(look, prices, foes, b, spread(p), can);
        if (!drove)
            for (let a = 0; a < 8; a++) {
                const q = { x: p.x + Math.cos((a * Math.PI) / 4) * b.stats.move * PX, y: p.y + Math.sin((a * Math.PI) / 4) * b.stats.move * PX };
                if (q.x < PX || q.y < PX || q.x > look.world.table.width - PX || q.y > look.world.table.height - PX)
                    continue;
                top = Math.max(top, worth(look, prices, foes, b, spread(q), can));
            }
        return top;
    };
    const values = new Map(spots.map((s) => [s, later(s)]));
    return best(spots, (s) => values.get(s), KEEP).map((p) => {
        const make = (to, actions) => {
            const world = with1(look, b, to);
            return step(look, NAME, `${b.name} gets out`, actions, world, values.get(p) - look.judge.winChance(world, look.seat));
        };
        return { ...make(spread(p), []), finish: () => {
                const fit = look.place.setup(b, p, rules);
                if (!fit)
                    return null;
                const own = fit.spots.filter((_s, i) => b.models[i].unit === b.id).map((s) => ({ x: s.x, y: s.y }));
                const others = Object.fromEntries(b.parts.slice(1).map((part) => [part, fit.spots.filter((_s, i) => b.models[i].unit === part).map((s) => ({ x: s.x, y: s.y }))]));
                return make(placed(b, fit.spots, { disembarked: true }), [
                    { type: 'DISEMBARK_UNIT', actor_unit_id: b.id, player: look.seat },
                    { type: 'CONFIRM_DISEMBARK', actor_unit_id: b.id, player: look.seat, payload: { positions: own, ...(b.parts.length > 1 ? { group_positions: others } : {}) } },
                ]);
            } };
    });
}
const engaged3 = (look, c) => enemies(look).some((e) => bodyGap(e, c) <= 5 * PX);
