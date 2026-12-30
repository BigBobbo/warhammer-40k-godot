// Practice games for the experts (design section 7, training loop 3): in every game each kind of option (src/leanings.ts
// keyOf) is made a little more or a little less attractive, at random, for each seat. training/tune.py then works out which
// changes win points: every game tries all of them at once, so a few thousand quick games are enough.
//   node scripts/tune.ts <out file.jsonl> <first seed> <games> --judge=<weights.json, or a judge as in match.ts> [--lean=<leanings.json>] [--step=0.03] [--hunt] [--stop=<file>]
// `--hunt`: the trap finder. Only one army plays with changes (it swaps every six games), the other is the AI as it is: what wins now is what beats that AI.
// `--lean`: what is known already; the changes come on top of it. One line per game; every tenth also lists the kinds of option it met.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createBrain, createLeaning, NewAiSeat } from '../src/index.ts';
import type { Lean, Leanings, Seat } from '../src/index.ts';
import { newRoom } from '../test/support/game.ts';
import type { ArmyId } from '../test/support/game.ts';
import { roomHost } from '../test/support/play.ts';
import { judgeOf } from './match.ts';

/** Up or down for this kind of option in this game (training/tune.py gives the same answer). */
export function upOrDown(seed: number, key: string): 1 | -1 {
  let h = 0x811c9dc5;
  for (const ch of `${seed}|${key}`) h = Math.imul(h ^ ch.codePointAt(0)!, 0x01000193);
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return h & 1 ? 1 : -1;
}

if (import.meta.main) {
  const [out = '', from = '1', games = '1'] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const opt = (name: string): string | undefined => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const judge = judgeOf(opt('judge')?.endsWith('.json') && !opt('judge')!.includes(':') ? `learned:${opt('judge')}` : opt('judge') ?? 'hand');
  const known: Lean = createLeaning(opt('lean') ? (JSON.parse(readFileSync(opt('lean')!, 'utf8')) as Leanings) : { games: 0, add: {}, bonus: {} });
  const step = Number(opt('step') ?? 0.03);
  for (let seed = Number(from); seed < Number(from) + Number(games); seed++) {
    if (opt('stop') && existsSync(opt('stop')!)) break;
    const t0 = performance.now();
    const board = (['A', 'B', 'C'] as const)[seed % 3]!;
    const first: ArmyId = Math.floor(seed / 3) % 2 === 0 ? 'custodes' : 'orks';
    const met = new Set<string>();
    const hunter: ArmyId | null = !process.argv.includes('--hunt') ? null : Math.floor(seed / 6) % 2 === 0 ? 'custodes' : 'orks';
    const free = (k: string): 0 | 1 => (hunter === null || k.startsWith(hunter) ? 1 : 0);
    const lean: Lean = {
      add: (k) => { met.add(k); return known.add(k) + free(k) * step * upOrDown(seed, k); },
      bonus: (k) => { met.add(`${k}|bonus`); return known.bonus(k) + free(k) * 0.25 * upOrDown(seed, `${k}|bonus`); },
    };
    try {
      const room = newRoom({ board, first, seed }, true);
      room.start();
      const seats = ([1, 2] as const).map((seat: Seat) => ({ ai: new NewAiSeat(createBrain({ data: room.ctx.data as never, seat, seed: seed * 10 + seat, judge, lean })), host: roomHost(room, seat) }));
      let n = 0;
      while (!room.state.meta.game_ended && n < 6000 && seats.some((s) => s.ai.act(s.host))) n++;
      const p = room.state.players as Record<string, { vp?: number }>;
      const c = first === 'custodes' ? 1 : 2;
      appendFileSync(out, `${JSON.stringify({ seed, board, first, step, ...(hunter ? { hunter } : {}), ended: Boolean(room.state.meta.game_ended), vp: [Number(p[String(c)]!.vp ?? 0), Number(p[String(3 - c)]!.vp ?? 0)], ...(seed % 10 === 0 ? { met: [...met].sort() } : {}), seconds: Math.round((performance.now() - t0) / 1000) })}\n`);
    } catch (e) { console.log(`${seed} THREW ${String((e as Error).stack).slice(0, 400)}`); }
  }
}
