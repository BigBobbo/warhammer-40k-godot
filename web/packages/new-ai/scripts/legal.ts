// Practice games played again under the referee: were they legal? A replay takes seconds where a new game takes a minute.
//   node scripts/legal.ts <games.jsonl.xz or p*.json.gz ...> [--part=i/n] [--dig=<folder>]     one line of JSON per game
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { Dict } from '../src/position.ts';
import { newRoom } from '../test/support/game.ts';
import { Referee } from '../test/support/referee.ts';
import { fromLine } from './practice.ts';

const files = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const option = (name: string): string | undefined => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const [part, parts] = (option('part') ?? '0/1').split('/').map(Number);
const dig = option('dig');
let i = 0;
for (const f of files) {
  const text = f.endsWith('.xz') ? execFileSync('xz', ['-dc', f], { maxBuffer: 1 << 30 }).toString() : gunzipSync(readFileSync(f)).toString();
  for (const l of text.split('\n')) {
    if (l === '' || i++ % parts !== part) continue;
    const seed = Number(JSON.parse(l).seed);
    try {
      const g = fromLine(l);
      const room = newRoom(g.setup, true);
      room.start();
      const state = (): Dict => room.state as Dict;
      const referee = new Referee(state());
      let old = '';
      for (const [seat, q, a] of g.actions) {
        if (dig) old = JSON.stringify(state());
        const said = (q ? room.decide(seat, String(q.id), a) : room.submit(seat, a)) as { ok: boolean };
        if (!said.ok) continue;
        const n = referee.breaches.length;
        referee.saw(a as Dict, state());
        if (dig && referee.breaches.length > n) writeFileSync(`${dig}/${seed}-${referee.breaches.length}.json`, `{"what":${JSON.stringify(referee.breaches.slice(n))},"action":${JSON.stringify(a)},"before":${old},"after":${JSON.stringify(state())}}`);
      }
      const { breaches } = referee;
      console.log(JSON.stringify({ seed, board: g.setup.board, factions: g.factions, ended: g.ended, vp: g.vp, breaches: breaches.slice(0, 8), n: breaches.length }));
    } catch (e) { console.log(JSON.stringify({ seed, threw: String((e as Error).message).slice(0, 200) })); }
  }
}
