import { Phase } from '@w40k/engine/state';
import { timeoutAnswer } from '@w40k/net';
import { FIRST_TEAM } from './experts/index.ts';
import { readWorld } from './facts/world.ts';
import { Table } from './facts/table.ts';
import { createJudge } from './judge/index.ts';
import { createPlacement } from './placement/index.ts';
import { redact } from './position.ts';
import { Rules } from './rules.ts';
/** How many rough ideas may be worked out exactly before settling. */
const TRIES = 14;
const PHASE_EXPERT = {
    [Phase.COMMAND]: 'command', [Phase.SCORING]: 'command', [Phase.MOVEMENT]: 'movement', [Phase.SHOOTING]: 'shooting', [Phase.CHARGE]: 'charge', [Phase.FIGHT]: 'fight',
};
/** Questions that belong to one expert whatever the phase (design section 5: reactions). */
const KIND_EXPERT = {
    rapid_ingress: 'movement', fire_overwatch: 'shooting', heroic_intervention: 'charge', tank_shock: 'charge', epic_challenge: 'fight', counter_offensive: 'fight',
    secondary_interaction: 'command', card_action: 'command', coherency_removal: 'command', end_turn_redeploy: 'command',
};
export class Brain {
    seat;
    o;
    team;
    judge;
    place;
    random;
    rules = null;
    table = null;
    world = null;
    constructor(o) {
        this.o = o;
        this.seat = o.seat;
        this.team = { ...FIRST_TEAM, ...o.experts };
        this.judge = o.judge ?? createJudge();
        this.place = o.placement ?? createPlacement;
        this.random = dice(o.seed ?? 1);
    }
    /** The next step for this seat, or null when it has nothing to do. `decision`: a question the game asked it; `avoid`: actions (as JSON) the game has just refused. */
    next(live, decision = null, avoid = new Set()) {
        const state = redact(live, this.seat);
        this.rules ??= new Rules(this.o.data, state, this.o.settings, this.o.gameAi);
        this.rules.state = state;
        this.table ??= new Table(state.board);
        this.world = readWorld(this.rules.ctx, state, this.table, this.world ?? undefined);
        const offers = this.offers();
        const look = { seat: this.seat, world: this.world, rules: this.rules, judge: this.judge, place: this.place(this.rules, this.world), offers, random: this.random };
        const phase = this.team[PHASE_EXPERT[this.world.phase] ?? 'setup'];
        // some questions only announce that it is this seat's go: they are answered by an ordinary step
        const options = decision && (decision.responses.length > 0 || KIND_EXPERT[decision.kind]) ? ((this.team[KIND_EXPERT[decision.kind] ?? (PHASE_EXPERT[this.world.phase] ?? 'setup')].answer?.(look, decision)) ?? []) : phase.suggest(look);
        return this.pick(options, avoid) ?? this.fallback(decision, offers);
    }
    offers() {
        const { ctx, state } = this.rules;
        const h = ctx.registry.get(Number(state.meta.phase));
        return (h?.availableActions?.(ctx, state) ?? []).filter((a) => a.player === undefined || a.player === null || Number(a.player) === this.seat);
    }
    chance(o) {
        let s = 0;
        for (const x of o.outcomes)
            s += x.p * (this.judge.winChance(x.world, this.seat) + (x.bonus ?? 0));
        return s;
    }
    /** The best option that works out exactly and that the rules accept. */
    pick(options, avoid) {
        const ranked = options.map((o) => ({ o, v: this.chance(o) })).sort((a, b) => b.v - a.v);
        let top = null;
        let tries = 0;
        for (const { o, v } of ranked) {
            if (top && (v <= top.v || tries >= TRIES))
                break;
            const exact = o.finish ? o.finish() : o;
            if (o.finish)
                tries++;
            if (!exact || exact.actions.length === 0 || avoid.has(JSON.stringify(exact.actions[0])))
                continue;
            const worth = o.finish ? this.chance(exact) : v;
            if (top && worth <= top.v)
                continue;
            const run = this.rules.rehearse(exact.actions);
            if (!run.ok) {
                this.o.onRefused?.(exact, `${String(exact.actions[run.failed ?? 0]?.type)}: ${run.error}`);
                continue;
            }
            top = { o: exact, v: worth, actions: exact.actions.slice(0, run.played) };
        }
        return top && { actions: top.actions, by: top.o.by, label: top.o.label, chance: top.v, fallback: false };
    }
    /** The default answer, when no expert has one: decline, or move the phase along. */
    fallback(d, offers) {
        const wrap = (a) => ({ actions: [a], by: 'fallback', label: String(a.type), chance: 0, fallback: true });
        if (d && d.responses.length > 0) {
            const a = timeoutAnswer(d, this.rules.state);
            if (a) {
                const { auto_timeout: _t, ...rest } = a;
                return wrap(rest);
            }
        }
        const tidy = (a) => { const { description: _d, ...rest } = a; return { ...rest, player: rest.player ?? this.seat }; };
        const rank = (a) => (/^(DECLINE|SKIP)/.test(a.type) ? 0 : /^END_/.test(a.type) ? 1 : 2);
        for (const a of [...offers].sort((x, y) => rank(x) - rank(y)).map(tidy))
            if (this.rules.rehearse([a]).ok)
                return wrap(a);
        return null;
    }
}
export const createBrain = (o) => new Brain(o);
/** A small seeded generator (mulberry32) for the AI's own choices. */
function dice(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
