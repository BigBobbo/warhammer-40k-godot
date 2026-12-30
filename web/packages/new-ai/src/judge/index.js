// The judge: how likely is this seat to win from a given picture of the battle? (design section 4)
// Hand-written and simple on purpose; a learned judge can replace it (createBrain takes any Judge).
// The estimate is a victory point margin: points already scored, points the objectives and cards are
// expected to bring, and what each side has left to fight with. A draw counts as half a win (A5).
import { chanceToLose } from '../facts/attack.ts';
import { PX, dist } from '../facts/geometry.ts';
import { nextTurn } from '../facts/threat.ts';
import { centre, isAircraft, side } from '../facts/world.ts';
import { other } from '../position.ts';
import { cardValue } from './cards.ts';
export const WEIGHTS = { material: 1.9, later: 0.55, fade: 0.86, command: 0.6, sharp: 5 };
const LAST = 5;
const reachCache = new WeakMap();
/** For each objective, how much of the unit's weight it can bring there soon (1: there now). */
export function reachOf(b, w) {
    const src = b.where === 'embarked' && b.inside ? (w.bodies.get(b.inside) ?? b) : b;
    if (src.where === 'reserves')
        return w.table.objectives.map(() => (isAircraft(b) ? 0 : 0.14));
    if (src.where !== 'table')
        return w.table.objectives.map(() => 0);
    const hit = src === b ? reachCache.get(b) : undefined;
    if (hit)
        return hit;
    let raw = w.table.objectives.map((o) => {
        let g = Infinity;
        for (const m of src.models)
            g = Math.min(g, w.table.toObjective(m.base, o));
        if (g <= 0)
            return src === b ? 1 : 0.6;
        const turns = g / PX / Math.max(4, b.stats.move);
        return turns <= 1 ? 0.62 - 0.22 * turns : turns <= 2 ? 0.4 - 0.2 * (turns - 1) : turns <= 3.5 ? 0.12 : 0.04;
    });
    // a unit can only be in one place: standing on one objective makes it a weak claim on the others
    if (raw.some((r) => r === 1))
        raw = raw.map((r) => (r === 1 ? 1 : r * 0.3));
    else {
        const sum = raw.reduce((a, r) => a + r, 0);
        if (sum > 1)
            raw = raw.map((r) => r / sum);
    }
    if (src === b)
        reachCache.set(b, raw);
    return raw;
}
/** Share of each unit expected to be lost to the other side's next full turn. */
function losses(attackers, defenders, table) {
    const left = new Map();
    for (const d of defenders)
        if (d.where === 'table')
            left.set(d, d.wounds);
    const strikers = attackers.filter((a) => a.where === 'table').map((a) => {
        let best = 0;
        const on = [...left.keys()].map((d) => {
            const s = nextTurn(a, d, table);
            const dmg = s.shoot.mean + s.melee.mean;
            const worth = (Math.min(dmg, d.wounds) / d.wounds) * d.stats.points;
            if (worth > best)
                best = worth;
            return { d, dmg };
        });
        return { best, on };
    }).sort((x, y) => y.best - x.best);
    for (const s of strikers) {
        let pick = null;
        let dealt = 0;
        let top = 0;
        for (const { d, dmg } of s.on) {
            const have = left.get(d);
            if (dmg <= 0 || have <= 0)
                continue;
            const hit = Math.min(have, dmg);
            const worth = (hit / d.stats.startWounds) * d.stats.points * (dmg >= have ? 1.35 : 1);
            if (worth > top) {
                top = worth;
                pick = d;
                dealt = hit;
            }
        }
        if (pick)
            left.set(pick, left.get(pick) - dealt * 0.85);
    }
    const out = new Map();
    for (const [d, l] of left)
        out.set(d, 1 - Math.max(0, l) / d.wounds);
    return out;
}
/** Points a unit is worth as it stands: hurt units are worth less, but keep acting until they die. */
const worth = (b) => b.stats.points * (0.35 + 0.65 * Math.min(1, b.wounds / Math.max(1, b.stats.startWounds)));
/** Objective control right now (14.01–14.02): 0 nobody. */
export function controller(w, o) {
    const oc = { 1: 0, 2: 0 };
    for (const b of w.bodies.values())
        if (b.where === 'table' && !b.shocked)
            for (const m of b.models)
                if (w.table.toObjective(m.base, o) <= 0)
                    oc[b.owner] += m.oc;
    return oc[1] > oc[2] ? 1 : oc[2] > oc[1] ? 2 : 0;
}
/** How many more turns of its own `seat` will have, counting the current one. */
function turnsLeft(w, seat) {
    const done = w.turn !== seat && seat === w.first ? 1 : 0;
    return Math.max(0, LAST - w.round + 1 - done);
}
/** Chance of holding at least `min` of the objectives, each held with its own chance. */
function atLeast(p, min) {
    let ways = [1];
    for (const q of p)
        ways = Array.from({ length: ways.length + 1 }, (_x, k) => (ways[k] ?? 0) * (1 - q) + (k > 0 ? ways[k - 1] * q : 0));
    return ways.slice(min).reduce((s, x) => s + x, 0);
}
/** Chance that a count expected to be about `c` lies between `min` and `max`. */
function between(c, min, max) {
    const low = Math.floor(c);
    return (low >= min && low <= max ? 1 - (c - low) : 0) + (low + 1 >= min && low + 1 <= max ? c - low : 0);
}
/** How often a unit in place takes the card's action and completes it, rather than shooting or being driven off. */
const ACTS = 0.6;
function seatPoints(w, seat, hold, now, enemyLoss, killChance, k) {
    const mine = w.turn === seat;
    const turns = turnsLeft(w, seat);
    let vp = 0;
    const count = (rule, p) => w.table.objectives.reduce((s, o, i) => s + (rule.exclude_home && o.home !== 0 ? 0 : p[i]), 0);
    for (const rule of w.primary[seat]) {
        const from = Number(rule.rounds?.[0] ?? 1);
        // the turns in which this rule can still pay
        const ahead = [];
        for (let i = 0; i < turns; i++) {
            const round = LAST - turns + 1 + i;
            if (round >= from)
                ahead.push(i);
        }
        const fade = (i) => k.fade ** i;
        switch (rule.type) {
            case 'per_objective': {
                // paid at the end of the Command phase, and at the end of the turn in round 5
                const share = count(rule, hold);
                const real = count(rule, now.map((c) => (c === seat ? 1 : 0)));
                for (const i of ahead) {
                    if (mine && i === 0) {
                        if (w.round >= LAST)
                            vp += Number(rule.vp_per) * real;
                        continue;
                    }
                    vp += Math.min(15, Number(rule.vp_per) * share) * fade(i);
                }
                break;
            }
            case 'hold_central': {
                // "one or more central objectives" pays once, however many the board has
                const centrals = w.table.objectives.flatMap((o, i) => (o.central ? [i] : []));
                const any = 1 - centrals.reduce((none, i) => none * (1 - hold[i]), 1);
                if (rule.when === 'eog')
                    vp += Number(rule.vp) * any * k.fade ** Math.max(0, LAST - w.round);
                else
                    for (const j of ahead)
                        vp += Number(rule.vp) * (mine && j === 0 ? (centrals.some((i) => now[i] === seat) ? 1 : 0) : any * fade(j));
                break;
            }
            case 'hold_new': {
                const fresh = w.table.objectives.filter((o, i) => !(rule.exclude_home && o.home) && now[i] === seat && !w.heldAtStart[seat].includes(o.id)).length;
                for (const j of ahead)
                    vp += Number(rule.vp) * (mine && j === 0 ? Math.min(1, fresh) : 0.45 * fade(j));
                break;
            }
            case 'destroyed_min':
                for (const j of ahead)
                    vp += Number(rule.vp) * (mine && j === 0 && w.kills[seat] >= Number(rule.min ?? 1) ? 1 : killChance * fade(j));
                break;
            case 'hold_min': {
                const counted = (p) => p.filter((_x, i) => !(rule.exclude_home && w.table.objectives[i].home !== 0));
                const later = atLeast(counted(hold), Number(rule.min ?? 1));
                const real = counted(now.map((c) => (c === seat ? 1 : 0))).reduce((s, x) => s + x, 0) >= Number(rule.min ?? 1) ? 1 : 0;
                for (const j of ahead) {
                    if (mine && j === 0) {
                        if (w.round >= LAST || rule.when !== 'command')
                            vp += Number(rule.vp) * real;
                        continue;
                    }
                    vp += Number(rule.vp) * later * fade(j);
                }
                break;
            }
            // the cards' actions (16.01): this turn's are priced by the shooting expert, when a unit can start one
            case 'asset_secured': {
                const away = atLeast(hold.filter((_x, i) => w.table.objectives[i].home === 0), 1);
                for (const j of ahead)
                    if (!(mine && j === 0))
                        vp += Number(rule.vp) * ACTS * away * fade(j);
                break;
            }
            case 'sabotage_per_unit':
                for (const j of ahead)
                    if (!(mine && j === 0))
                        vp += Math.min(15, (Number(rule.vp_per) + 1) * ACTS * count({ exclude_home: true }, hold)) * fade(j);
                break;
            case 'intel_completed': {
                const marks = (w.progress[seat].intel_tokens ?? []);
                let left = w.table.objectives.reduce((s, o, i) => s + (o.home !== 0 || marks.includes(o.id) ? 0 : hold[i]), 0) * ACTS;
                for (const j of ahead)
                    if (!(mine && j === 0)) {
                        vp += Math.min(15, Number(rule.vp_per) * left) * fade(j);
                        left *= 1 - ACTS;
                    }
                break;
            }
            case 'surveilled':
            case 'vanguard_completed':
                for (const j of ahead)
                    if (!(mine && j === 0))
                        vp += Number(rule.vp) * (rule.type === 'surveilled' ? ACTS : ACTS / 2) * fade(j);
                break;
            case 'destroyed_started_on_objective':
                for (const j of ahead)
                    if (!(mine && j === 0))
                        vp += Number(rule.vp) * killChance * fade(j) * 0.8;
                break;
            case 'destroyed_from_objective':
                break; // the same points as destroyed_started_on_objective, one or the other
            case 'triangulated_count':
            case 'consecrated_count': {
                const marks = (w.progress[seat][rule.type === 'triangulated_count' ? 'triangulated' : 'consecrated'] ?? []);
                const open = atLeast(hold.filter((_x, i) => w.table.objectives[i].home === 0 && !marks.includes(w.table.objectives[i].id)), 1);
                const more = rule.type === 'triangulated_count' ? ACTS * open : killChance * ACTS;
                ahead.forEach((j) => { vp += Number(rule.vp) * between(marks.length + more * (mine ? j : j + 1), Number(rule.count_min ?? 1), Number(rule.count_max ?? 9)) * fade(j); });
                break;
            }
            case 'consecrated_enemy_home': {
                const i = w.table.objectives.findIndex((o) => o.home === other(seat));
                const done = i >= 0 && (w.progress[seat].consecrated ?? []).includes(w.table.objectives[i].id);
                vp += Number(rule.vp) * (done ? 1 : i >= 0 ? hold[i] * killChance * k.fade ** Math.max(0, LAST - w.round) : 0);
                break;
            }
            case 'decoyed_score':
            case 'decoyed_total_eog': {
                const marks = (w.progress[seat].decoyed ?? []);
                const open = w.table.objectives.reduce((s, o, i) => s + (o.home === seat || marks.includes(o.id) ? 0 : hold[i]), 0) * ACTS;
                const at = (j) => marks.length * 0.85 ** j + Math.min(open * (mine ? j : j + 1), 4 - Math.min(4, marks.length));
                if (rule.type === 'decoyed_total_eog')
                    vp += Number(rule.vp) * between(at(Math.max(0, turns - 1)), Number(rule.min ?? 4), 9);
                else
                    for (const j of ahead)
                        vp += Math.min(15, (Number(rule.vp_per) + 1) * at(j)) * fade(j);
                break;
            }
            case 'central_operation_markers': {
                const centrals = w.table.objectives.flatMap((o, i) => (o.central ? [i] : []));
                const later = 1 - centrals.reduce((none, i) => none * (1 - hold[i]), 1);
                const markers = Number(w.progress[seat].operation_markers ?? 0);
                for (const j of ahead)
                    vp += (Number(rule.vp) + Number(rule.vp_per_marker ?? 1) * (markers + ACTS * later * (mine ? j : j + 1))) * (mine && j === 0 ? (centrals.some((i) => now[i] === seat) ? 1 : 0) : later) * fade(j);
                break;
            }
            case 'sensor_sweep_vp': {
                const central = 1 - w.table.objectives.reduce((none, o, i) => none * (o.central ? 1 - hold[i] : 1), 1);
                for (const j of ahead)
                    if (!(mine && j === 0) && w.markers.length - j > 1)
                        vp += Number(rule.vp) * ACTS * central * fade(j);
                break;
            }
            case 'relic_final_marker': {
                // the last marker: nobody knows yet where, but the side that holds more of the table is more likely to stand there
                const share = count({ exclude_home: false }, hold) / Math.max(1, w.table.objectives.length);
                if (rule.when === 'eog')
                    vp += Number(rule.vp) * share * (w.markers.length - 1 < turns * 2 ? 0.6 : 0.2);
                else
                    for (const j of ahead)
                        if (w.markers.length - 1 <= j * 2)
                            vp += Number(rule.vp) * share * 0.6 * fade(j);
                break;
            }
            case 'trapped_score': {
                // 5VP for an objective's area, once each
                let left = Math.max(0, count({ exclude_home: true }, hold) - (w.progress[seat].trapped ?? []).length * 0.7) * ACTS;
                for (const j of ahead)
                    if (!(mine && j === 0)) {
                        vp += Math.min(15, (Number(rule.vp_per) + Number(rule.objective_bonus ?? 3)) * left) * fade(j);
                        left *= 1 - ACTS;
                    }
                break;
            }
            case 'destroyed_in_terrain_area': {
                const trapped = rule.trapped_only ? Math.min(0.8, (w.progress[seat].trapped ?? []).length * 0.2) : 0.7;
                for (const j of ahead)
                    if (!(mine && j === 0))
                        vp += Number(rule.vp) * killChance * trapped * fade(j);
                break;
            }
            case 'condemned_left':
                for (const j of ahead)
                    vp += Number(rule.vp) * killChance * 0.8 * fade(j);
                break;
            case 'destroyed_per_unit':
                for (const j of ahead)
                    vp += Number(rule.vp_per) * (mine && j === 0 ? w.kills[seat] : killChance * 1.3 * fade(j));
                break;
            case 'hold_central_plus_expansion': {
                const any = (f, p) => 1 - w.table.objectives.reduce((none, o, i) => none * (f(o) ? 1 - p[i] : 1), 1);
                const both = (p) => any((o) => o.central, p) * any((o) => o.noMansLand && !o.central, p);
                const real = both(now.map((c) => (c === seat ? 1 : 0)));
                for (const j of ahead)
                    vp += Number(rule.vp) * (mine && j === 0 ? real : both(hold) * fade(j));
                break;
            }
            default:
                for (const j of ahead)
                    vp += 2 * count({ exclude_home: false }, hold) * fade(j) * 0.4;
        }
    }
    if (mine)
        for (const c of w.cards[seat])
            vp += cardValue(c, w, seat, now);
    void enemyLoss;
    return vp;
}
export function createJudge(weights = WEIGHTS) {
    const margin = (w, me) => {
        const foe = other(me);
        const us = side(w, me);
        const them = side(w, foe);
        const ours = losses(them, us, w.table);
        const theirs = losses(us, them, w.table);
        // the side that acts next hurts the other before it can answer
        const next = w.turn === me ? foe : me;
        const kUs = next === foe ? 1 : weights.later;
        const kThem = next === me ? 1 : weights.later;
        const lossOf = (b) => {
            const src = b.where === 'embarked' && b.inside ? w.bodies.get(b.inside) : b;
            const l = (src ? (b.owner === me ? ours.get(src) : theirs.get(src)) : 0) ?? 0;
            return l * (b.owner === me ? kUs : kThem) * (src === b ? 1 : 0.35);
        };
        const now = w.table.objectives.map((o) => controller(w, o));
        const weight = { [me]: w.table.objectives.map(() => 0), [foe]: w.table.objectives.map(() => 0) };
        for (const b of w.bodies.values()) {
            if (b.oc <= 0)
                continue;
            const stay = 1 - lossOf(b);
            const r = reachOf(b, w);
            for (let i = 0; i < r.length; i++)
                weight[b.owner][i] += b.oc * r[i] * stay;
        }
        const hold = (s) => w.table.objectives.map((_o, i) => { const a = weight[s][i] ** 2; const b = weight[other(s)][i] ** 2; return a / (a + b + 0.8); });
        const killChance = (att, loss) => {
            let miss = 1;
            for (const b of w.bodies.values())
                if (b.owner !== att) {
                    const l = loss.get(b) ?? 0;
                    if (l > 0.3)
                        miss *= 1 - chanceToLose({ mean: l * b.wounds, variance: b.wounds * l + 1 }, b.wounds);
                }
            return 1 - miss;
        };
        const total = (s) => {
            const units = s === me ? us : them;
            const living = units.reduce((a, b) => a + worth(b) * (1 - lossOf(b) * 0.9) * (b.where === 'reserves' && w.round >= 3 ? 0.6 : 1), 0);
            const time = (LAST - w.round + (w.turn === s ? 1 : 0.6)) / LAST;
            return w.vp[s] + seatPoints(w, s, hold(s), now, 0, killChance(s, s === me ? theirs : ours), weights)
                + (living / 100) * weights.material * (0.12 + 0.88 * time) + w.cp[s] * weights.command * Math.min(1, time * 2);
        };
        return total(me) - total(foe) + spread(us, w) * 0.02;
    };
    return {
        name: 'hand-written',
        winChance(w, me, extra = 0) {
            const left = Math.max(0, LAST - w.round) + 0.5;
            return 1 / (1 + Math.exp(-(margin(w, me) + extra) / (weights.sharp + 2.4 * Math.sqrt(left * 4))));
        },
    };
}
/** A tiny nudge towards the middle of the board, so units with nothing better to do still take part. */
function spread(us, w) {
    const mid = { x: w.table.width / 2, y: w.table.height / 2 };
    let s = 0;
    for (const b of us)
        if (b.where === 'table' && !isAircraft(b))
            s -= dist(centre(b), mid) / (10 * PX);
    return s;
}
