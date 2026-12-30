// How fast is the new AI? (design section 8, step 3)
//   node scripts/speed.ts [board:first:seed ...]
//   node scripts/speed.ts --selfplay [board:first:seed ...]   whole games only, as training would play them
// Two readings that must agree:
//   1. whole games: the time of every step, split by phase, thinking against the rules engine;
//   2. imagined turns: the game as it stands at the start of a phase is copied and played on, by both
//      seats, to the end of that player's turn (src/imagine.ts, what one
//      "imagined turn" of the design costs); `imagined-followed` is the same with the checksums and change lists
//      a room makes for other players.
// Run it on an idle machine. One line of JSON per record on stdout, `kind` says what it is.
import { Phase } from '@w40k/engine/state';
import type { Room } from '@w40k/net';
import { createBrain, createJudge, createPlacement, imagineTurn, NewAiSeat, redact } from '../src/index.ts';
import type { BrainOptions, Host, Imagined, Seat } from '../src/index.ts';
import { newRoom } from '../test/support/game.ts';
import type { GameSetup } from '../test/support/game.ts';
import { roomHost } from '../test/support/play.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

/** Where the time went, in ms. `judge` and `place` are inside `think`. */
interface Clock { think: number; judge: number; place: number; engine: number; host: number; steps: number; actions: number; judged: number; placed: number }
const zero = (): Clock => ({ think: 0, judge: 0, place: 0, engine: 0, host: 0, steps: 0, actions: 0, judged: 0, placed: 0 });
const now = (): number => performance.now();
const say = (r: Dict): void => { console.log(JSON.stringify(r)); };
const round = (c: Clock): Dict => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, Math.round(v * 10) / 10]));

/** The parts of the AI with a stopwatch on them, for both seats of one game. */
class Stopwatch {
  clock = zero();
  private inside = false;

  /** The outermost part only: a placement that asks the judge does not count twice. */
  private timed<T>(part: 'judge' | 'place', count: 'judged' | 'placed', run: () => T): T {
    this.clock[count]++;
    if (this.inside) return run();
    this.inside = true;
    const t = now();
    try { return run(); } finally { this.clock[part] += now() - t; this.inside = false; }
  }

  parts(): Partial<BrainOptions> {
    const j = createJudge();
    return {
      judge: { name: j.name, winChance: (w, s, x) => this.timed('judge', 'judged', () => j.winChance(w, s, x)) },
      placement: (rules, world) => {
        const tool = createPlacement(rules, world) as unknown as Dict;
        return new Proxy(tool, { get: (o, k) => { const f = o[k as string]; return typeof f === 'function' ? (...a: unknown[]) => this.timed('place', 'placed', () => f.apply(o, a)) : f; } }) as never;
      },
    };
  }

  host(h: Host): Host {
    const inEngine = <T>(run: () => T): T => { const t = now(); this.clock.actions++; try { return run(); } finally { this.clock.engine += now() - t; } };
    return { ...h, send: (a) => inEngine(() => h.send(a)), answer: (q, a) => inEngine(() => h.answer(q, a)) };
  }
}

const turnOf = (r: Room): string => `${r.state.meta.battle_round}-${r.state.meta.active_player}`;

const PHASES: Readonly<Record<number, string>> = Object.fromEntries(Object.entries(Phase).filter(([, v]) => typeof v === 'number').map(([k, v]) => [v as number, k.toLowerCase()]));
const FROM = ['movement', 'shooting', 'charge', 'fight'];

function run(setup: GameSetup, warm: boolean): void {
  const room = newRoom(setup);
  room.start();
  const watch = new Stopwatch();
  const seats = ([1, 2] as const).map((seat: Seat) => {
    const brain = createBrain({ data: room.ctx.data as never, seat, seed: setup.seed * 10 + seat, ...watch.parts() });
    const next = brain.next.bind(brain);
    brain.next = (...a) => { const t = now(); watch.clock.steps++; try { return next(...a); } finally { watch.clock.think += now() - t; } };
    return { ai: new NewAiSeat(brain), host: watch.host(roomHost(room, seat)) };
  });
  const id = `${setup.board}:${setup.first}:${setup.seed}`;
  const t0 = now();
  let aside = 0; // time spent in imagined turns
  let phase = '';
  let turn = '';
  let turns = 0;
  const flush = (): void => { if (!warm && phase !== '' && watch.clock.actions > 0) say({ kind: 'phase', id, turn, phase, ...round(watch.clock) }); watch.clock = zero(); };
  for (let n = 0; n < 6000 && !room.state.meta.game_ended; n++) {
    const [p, t] = [PHASES[Number(room.state.meta.phase)] ?? String(room.state.meta.phase), turnOf(room)];
    if (p !== phase || t !== turn) {
      flush();
      if (t !== turn) turns++;
      [phase, turn] = [p, t];
      // every third turn, so that both seats and all rounds are seen
      if (FROM.includes(p) && turns % 3 === 0) {
        const s = now();
        const from = redact(room.state, Number(room.state.meta.active_player) as Seat);
        const how = (r: Imagined, ms: number, c: Clock): Dict => ({ from: p, ms, ended: r.ended, ...round({ ...c, think: ms - c.engine }) });
        for (const [dice, followed] of [[1, false], [2, false], [3, false], [1, true]] as const) {
          const w = new Stopwatch();
          const t1 = now();
          const r = imagineTurn(from, { data: room.ctx.data as never, dice: turns * 100 + dice, followed, questions: room.openDecisions(), brain: () => w.parts(), host: (h) => w.host(h) });
          if (!warm) say({ kind: followed ? 'imagined-followed' : 'imagined', id, turn, ...how(r, now() - t1, w.clock) });
        }
        aside += now() - s;
      }
      if (warm && turns > 4) return;
    }
    if (!seats.some((s) => s.ai.act(s.host))) break;
  }
  flush();
  say({ kind: 'game', id, ended: Boolean(room.state.meta.game_ended), seconds: (now() - t0 - aside) / 1000, bytes: JSON.stringify(room.state).length });
}

/** A game as training would play it: nobody follows, nothing is timed but the whole. */
function selfPlay(setup: GameSetup): void {
  const t0 = now();
  const room = newRoom(setup, true);
  room.start();
  const seats = ([1, 2] as const).map((seat: Seat) => ({ ai: new NewAiSeat(createBrain({ data: room.ctx.data as never, seat, seed: setup.seed * 10 + seat })), host: roomHost(room, seat) }));
  let actions = 0;
  while (!room.state.meta.game_ended && actions < 6000 && seats.some((s) => s.ai.act(s.host))) actions++;
  const s = room.state as Dict;
  say({ kind: 'selfplay', id: `${setup.board}:${setup.first}:${setup.seed}`, ended: Boolean(s.meta.game_ended), seconds: (now() - t0) / 1000, actions, vp: [s.players['1'].vp, s.players['2'].vp], mb: Math.round(process.memoryUsage().rss / 1e6) });
}

const whole = process.argv.includes('--selfplay');
const specs = process.argv.slice(2).filter((a) => !a.startsWith('--'));
if (specs.length === 0) specs.push('A:custodes:1');
const parse = (x: string): GameSetup => { const [board, first, seed] = x.split(':'); return { board, first, seed: Number(seed) } as GameSetup; };
if (whole) for (const s of specs) selfPlay(parse(s));
else {
  run(parse(specs[0]!.replace(/\d+$/, '99')), true); // a few turns first: the first minutes of a program run slower
  for (const s of specs) run(parse(s), false);
}
