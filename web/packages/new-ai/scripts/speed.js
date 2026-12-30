// How fast is the new AI? (design section 8, step 3)
//   node scripts/speed.ts [board:first:seed ...]
// Two readings that must agree:
//   1. whole games: the time of every step, split by phase, thinking against the rules engine;
//   2. imagined turns: the game as it stands at the start of a phase is copied and played on, by both
//      seats, to the end of that player's turn (what one "imagined turn" of the design costs today).
// Run it on an idle machine. One line of JSON per record on stdout, `kind` says what it is.
import { createEngineContext } from '@w40k/engine/engine-context';
import { Phase } from '@w40k/engine/state';
import { SeedSource } from '@w40k/engine/rng';
import { Room } from '@w40k/net';
import { createBrain, createJudge, createPlacement, NewAiSeat } from '../src/index.ts';
import { newRoom } from '../test/support/game.ts';
import { roomHost } from '../test/support/play.ts';
const zero = () => ({ think: 0, judge: 0, place: 0, engine: 0, host: 0, steps: 0, actions: 0, judged: 0, placed: 0 });
const now = () => performance.now();
const say = (r) => { console.log(JSON.stringify(r)); };
const round = (c) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, Math.round(v * 10) / 10]));
/** Both seats at a room, with a clock that can be swapped while they play. */
class Players {
    clock = zero();
    seats;
    constructor(room, seed) {
        // the clock of the innermost part only: a placement that asks the judge does not count twice
        let inside = false;
        const timed = (part, count, run) => {
            this.clock[count]++;
            if (inside)
                return run();
            inside = true;
            const t = now();
            try {
                return run();
            }
            finally {
                this.clock[part] += now() - t;
                inside = false;
            }
        };
        const j = createJudge();
        const judge = { name: j.name, winChance: (w, s, x) => timed('judge', 'judged', () => j.winChance(w, s, x)) };
        const placement = (rules, world) => {
            const tool = createPlacement(rules, world);
            return new Proxy(tool, { get: (o, k) => { const f = o[k]; return typeof f === 'function' ? (...a) => timed('place', 'placed', () => f.apply(o, a)) : f; } });
        };
        this.seats = [1, 2].map((seat) => {
            const brain = createBrain({ data: room.ctx.data, seat, seed: seed * 10 + seat, judge, placement });
            const next = brain.next.bind(brain);
            brain.next = (...a) => { const t = now(); this.clock.steps++; try {
                return next(...a);
            }
            finally {
                this.clock.think += now() - t;
            } };
            const h = roomHost(room, seat);
            const inEngine = (run) => { const t = now(); this.clock.actions++; try {
                return run();
            }
            finally {
                this.clock.engine += now() - t;
            } };
            return { ai: new NewAiSeat(brain), host: { ...h, send: (a) => inEngine(() => h.send(a)), answer: (q, a) => inEngine(() => h.answer(q, a)) } };
        });
    }
    /** One action by whoever has one. */
    act() {
        const t = now();
        const c = this.clock;
        const busy = c.think + c.engine;
        const did = this.seats.some((s) => s.ai.act(s.host));
        c.host += now() - t - (c.think + c.engine - busy);
        return did;
    }
}
const turnOf = (r) => `${r.state.meta.battle_round}-${r.state.meta.active_player}`;
/** Plays the turn on from here, on a copy, to its end. */
function imagine(live, dice) {
    const t0 = now();
    const state = structuredClone(live.state);
    const t1 = now();
    const ctx = createEngineContext(live.ctx.data, { initialState: state }, { seeds: new SeedSource({ testModeSeed: BigInt(dice), counter: 0 }), seats: { isAi: () => false, networked: false } });
    const room = Room.create({ room: 'imagined', ctx, state, tokens: { '1': '1', '2': '2' }, rngSeeds: 'none', shareRng: true, keepResults: 1, roomState: { decisions: live.openDecisions() } });
    const players = new Players(room, dice);
    const t2 = now();
    const turn = turnOf(room);
    let n = 0;
    while (turnOf(room) === turn && !room.state.meta.game_ended && n++ < 800)
        if (!players.act())
            break;
    return { copy: t1 - t0, room: t2 - t1, total: now() - t0, clock: players.clock, ended: turnOf(room) !== turn || Boolean(room.state.meta.game_ended) };
}
const PHASES = Object.fromEntries(Object.entries(Phase).filter(([, v]) => typeof v === 'number').map(([k, v]) => [v, k.toLowerCase()]));
const FROM = ['movement', 'shooting', 'charge', 'fight'];
function run(setup, warm) {
    const room = newRoom(setup);
    room.start();
    const players = new Players(room, setup.seed);
    const id = `${setup.board}:${setup.first}:${setup.seed}`;
    const t0 = now();
    let aside = 0; // time spent in imagined turns
    let phase = '';
    let turn = '';
    let turns = 0;
    const flush = () => { if (!warm && phase !== '' && players.clock.actions > 0)
        say({ kind: 'phase', id, turn, phase, ...round(players.clock) }); players.clock = zero(); };
    for (let n = 0; n < 6000 && !room.state.meta.game_ended; n++) {
        const [p, t] = [PHASES[Number(room.state.meta.phase)] ?? String(room.state.meta.phase), turnOf(room)];
        if (p !== phase || t !== turn) {
            flush();
            if (t !== turn)
                turns++;
            [phase, turn] = [p, t];
            // every third turn, so that both seats and all rounds are seen
            if (FROM.includes(p) && turns % 3 === 0) {
                const s = now();
                for (const dice of [1, 2]) {
                    const r = imagine(room, turns * 100 + dice);
                    if (!warm)
                        say({ kind: 'imagined', id, turn, from: p, copy: r.copy, room: r.room, total: r.total, ended: r.ended, ...round(r.clock) });
                }
                aside += now() - s;
            }
            if (warm && turns > 4)
                return;
        }
        if (!players.act())
            break;
    }
    flush();
    say({ kind: 'game', id, ended: Boolean(room.state.meta.game_ended), seconds: (now() - t0 - aside) / 1000, bytes: JSON.stringify(room.state).length });
}
const specs = process.argv.slice(2);
if (specs.length === 0)
    specs.push('A:custodes:1');
const parse = (x) => { const [board, first, seed] = x.split(':'); return { board, first, seed: Number(seed) }; };
run(parse(specs[0].replace(/\d+$/, '99')), true); // a few turns first: the first minutes of a program run slower
for (const s of specs)
    run(parse(s), false);
