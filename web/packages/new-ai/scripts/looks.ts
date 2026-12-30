// What a first impression should have said (design section 7, training loop 3): plays the new AI against itself, and at
// some decisions thinks hard about several options, writing down the picture right after each option and what the
// turn came to in the end. training/looks.py teaches the judge to see it at once.
//   node scripts/looks.ts <out folder> <first seed> <games> --judge=<weights.json> [--end=<weights.json>] [--share=0.12] [--steps=6] [--dice=6] [--turns=1] [--stop=<file>]
// `--judge` plays and makes the first impression (the hand-written one plays inside the imagined turns: faster), `--end` scores the end of the imagined turns (default: the same).
// One file per game, laid out as scripts/pack.ts does it: header length, header, then the numbers column by column.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { createBrain, createJudge, createThinker, NewAiSeat } from '../src/index.ts';
import type { Judge, Seat } from '../src/index.ts';
import { custodesSeat, featureNames, features } from '../src/judge/features.ts';
import { createLearnedJudge } from '../src/judge/learned.ts';
import { newRoom } from '../test/support/game.ts';
import { roomHost } from '../test/support/play.ts';
import { worthALook } from '../src/think.ts';
import { settingOf } from './selfplay.ts';

interface Look { readonly custodes: boolean; readonly phase: number; readonly round: number; readonly question: boolean; readonly options: { /** Chance, what the picture does not show, and the row of the picture. */ o: [number, number, number][]; /** One value for each throw of the dice. */ v: number[]; label: string }[] }

const [out = '', from = '1', games = '1'] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const opt = (name: string, or = ''): string => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? or;
const load = (file: string): Judge => (file ? createLearnedJudge(JSON.parse(readFileSync(file, 'utf8')) as never) : createJudge());
const judge = load(opt('judge'));
const end = opt('end') ? (opt('end') === 'hand' ? createJudge() : load(opt('end'))) : judge;
const share = Number(opt('share', '0.12'));
mkdirSync(out, { recursive: true });

for (let seed = Number(from); seed < Number(from) + Number(games); seed++) {
  if (opt('stop') && existsSync(opt('stop'))) break;
  const file = `${out}/k${String(seed).padStart(6, '0')}.look.gz`;
  if (existsSync(file)) continue;
  const t0 = performance.now();
  const { setup, noise } = settingOf(seed);
  const room = newRoom(setup, true);
  room.start();
  const rows: Float32Array[] = [];
  const looks: Look[] = [];
  let s = seed * 48271;
  const random = (): number => (s = (s * 48271) % 2147483647) / 2147483647;
  const seats = ([1, 2] as const).map((seat: Seat) => {
    let seen: readonly (readonly number[])[] = [];
    const think = createThinker({ data: room.ctx.data as never, judge: end, dice: Number(opt('dice', '6')), turns: Number(opt('turns', '1')), seed: seed * 10 + seat, inside: { judge: createJudge() }, onLook: (_l, v) => { seen = v; } });
    return {
      ai: new NewAiSeat(createBrain({
        data: room.ctx.data as never, seat, seed: seed * 10 + seat, judge, noise: noise[seat - 1],
        think: {
          steps: Number(opt('steps', '6')), within: 0.12,
          choose: (c) => {
            const phase = Number(c.state.meta.phase);
            if (!worthALook(c) || random() > share) return 0;
            const pick = think(c);
            looks.push({
              custodes: custodesSeat(c.steps[0]!.outcomes![0]!.world) === seat, phase, round: Number(c.state.meta.battle_round), question: c.question !== null,
              options: c.steps.map((step, i) => ({ label: step.label, v: seen[i]!.map((x) => Math.round(x * 1e4) / 1e4), o: step.outcomes!.map((x) => { rows.push(features(x.world)!); return [x.p, x.bonus ?? 0, rows.length - 1]; }) })),
            });
            return pick;
          },
        },
      })),
      host: roomHost(room, seat),
    };
  });
  try { for (let n = 0; !room.state.meta.game_ended && n < 6000 && seats.some((x) => x.ai.act(x.host)); n++); } catch (e) { console.log(`${seed} THREW ${String((e as Error).stack).slice(0, 400)}`); continue; }
  if (looks.length === 0) continue;
  const names = featureNames();
  const data = new Int16Array(rows.length * names.length);
  rows.forEach((x, r) => { for (let c = 0; c < names.length; c++) data[c * rows.length + r] = Math.round(Math.max(-32, Math.min(32, x[c]!)) * 1000); });
  const head = Buffer.from(JSON.stringify({ seed, names, rows: rows.length, looks }));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(head.length);
  writeFileSync(`${file}.part`, gzipSync(Buffer.concat([size, head, Buffer.from(data.buffer)]), { level: 9 }));
  renameSync(`${file}.part`, file);
  console.log(`${seed} ${looks.length} looks, ${rows.length} pictures, ${((performance.now() - t0) / 1000).toFixed(0)}s`);
}
