// How well judges call practice games they were not trained on (the trainer's exam: one game in seven, by its seed): the average
// surprise at who won (log loss; 0.693 is knowing nothing), every game counting once. Replays the games, so in the code they were played with.
//   node scripts/score.ts <judge,judge,...> <moments per game> [--part=i/n] [--all] <games.jsonl.xz ...>      judges as in scripts/match.ts
// One line of JSON per game; summed up with --sum <those files>.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { tableOf } from '../src/facts/table.ts';
import { readWorld } from '../src/facts/world.ts';
import type { World } from '../src/facts/world.ts';
import { redact } from '../src/position.ts';
import type { Dict } from '../src/position.ts';
import { dice } from '../test/support/roster.ts';
import { judgeOf } from './match.ts';
import { fromLine } from './practice.ts';
import { replay } from './selfplay.ts';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
if (process.argv.includes('--sum')) {
  const games = args.flatMap((f) => readFileSync(f, 'utf8').split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l) as { loss: Record<string, number>; rounds: Record<string, Record<string, number>> }));
  const mean = (v: number[]): number => v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);
  const names = Object.keys(games[0]?.loss ?? {});
  for (const j of names) {
    const d = games.map((g) => g.loss[names[0]!]! - g.loss[j]!);
    const se = Math.sqrt(mean(d.map((x) => (x - mean(d)) ** 2)) / d.length);
    console.log(`${j.replace(/[^:]*\//g, '')}: ${mean(games.map((g) => g.loss[j]!)).toFixed(4)} over ${games.length} games; better than the first by ${mean(d).toFixed(4)} ± ${(1.96 * se).toFixed(4)}; by round ${[1, 2, 3, 4, 5].map((q) => mean(games.flatMap((g) => g.rounds[q]?.[j] ?? [])).toFixed(3)).join(' ')}`);
  }
} else {
  const [judges = '', each = '20', ...files] = args;
  const [part, parts] = (process.argv.find((a) => a.startsWith('--part='))?.slice(7) ?? '0/1').split('/').map(Number) as [number, number];
  const all = process.argv.includes('--all');
  let n = 0;
  for (const f of files) {
    const text = f.endsWith('.xz') ? execFileSync('xz', ['-dc', f], { maxBuffer: 1 << 30 }).toString() : gunzipSync(readFileSync(f)).toString();
    for (const l of text.split('\n')) {
      if (l === '') continue;
      const { seed, ended, vp } = JSON.parse(l) as { seed: number; ended: boolean; vp: [number, number] };
      if (!ended || (!all && Number((BigInt(seed) * 2654435761n) % 4294967296n) % 7 !== 0) || n++ % parts !== part) continue;
      const g = fromLine(l);
      const r = dice(seed + 11);
      const at = new Map([...g.moments].sort(() => r() - 0.5).slice(0, Number(each)).map((m) => [m[0], m[1]]));
      const won = vp[0] === vp[1] ? 0.5 : vp[0] > vp[1] ? 1 : 0;
      const seen: { round: number; loss: Record<string, number> }[] = [];
      let world: World | undefined;
      replay(g as never, (room, step) => {
        if (!at.has(step)) return;
        const s = redact(room.state, 1);
        world = readWorld(room.ctx, s, tableOf(s.board as Dict), world, true);
        seen.push({ round: at.get(step)!, loss: Object.fromEntries(judges.split(',').map((j) => { const p = Math.min(0.999, Math.max(0.001, judgeOf(j).winChance(world!, 1))); return [j, -(won * Math.log(p) + (1 - won) * Math.log(1 - p))]; })) });
      });
      const mean = (list: typeof seen): Record<string, number> => Object.fromEntries(judges.split(',').map((j) => [j, list.reduce((a, x) => a + x.loss[j]!, 0) / list.length]));
      console.log(JSON.stringify({ seed, factions: g.factions, loss: mean(seen), rounds: Object.fromEntries([1, 2, 3, 4, 5].map((q) => [q, seen.filter((x) => x.round === q)] as const).filter(([, v]) => v.length > 0).map(([q, v]) => [q, mean(v)])) }));
    }
  }
}
