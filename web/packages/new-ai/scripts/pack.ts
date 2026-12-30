// Packs recorded games (scripts/selfplay.ts) into one small file for training/train.py: about 4 KB a game.
//   node scripts/pack.ts <games folder> <out file.pack.gz> [--again]
// Only games not packed before (listed in <games folder>/packed.txt); --again reads every picture afresh by playing the
// games once more, for when the list of numbers has changed. The actions are left out.
// Layout: length of the header (uint32), the header (JSON), then every number of every moment as int16 thousandths,
// one number after the other.
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { featureNames, features } from '../src/judge/features.ts';
import type { World } from '../src/facts/world.ts';
import { lookAt, readGame, replay } from './selfplay.ts';

const [folder = '', out = ''] = process.argv.slice(2);
const again = process.argv.includes('--again');
const list = `${folder}/packed.txt`;
const done = new Set(!again && existsSync(list) ? readFileSync(list, 'utf8').split('\n') : []);
const files = readdirSync(folder).filter((f) => /^g\d+\.json\.gz$/.test(f) && !done.has(f)).sort();
const games: unknown[] = [];
const rows: Float32Array[] = [];
let names: string[] = [];
for (const f of files) {
  const g = readGame(`${folder}/${f}`);
  if (!g.ended) continue;
  const { actions: _a, moments, ...rest } = g;
  if (again || names.length === 0) {
    // the names of the numbers come with a picture
    const at = new Set(moments.map((m) => m.step));
    const fresh: Float32Array[] = [];
    let world: World | undefined;
    replay(g, (room, i) => { if (at.has(i)) { world = lookAt(room, world); fresh.push(features(world)!); } });
    names = [...featureNames()];
    if (again) rows.push(...fresh);
  }
  if (!again) for (const m of moments) rows.push(new Float32Array(new Uint8Array(Buffer.from(m.x, 'base64')).buffer));
  games.push({ ...rest, moments: moments.map((m) => [m.step, m.round, m.phase, m.turn, m.lead]) });
}
if (games.length > 0) {
  const n = names.length;
  const data = new Int16Array(rows.length * n);
  rows.forEach((x, r) => { if (x.length !== n) throw new Error(`a picture of ${x.length} numbers, expected ${n}`); for (let c = 0; c < n; c++) data[c * rows.length + r] = Math.round(Math.max(-32, Math.min(32, x[c]!)) * 1000); });
  const head = Buffer.from(JSON.stringify({ names, rows: rows.length, games }));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(head.length);
  writeFileSync(out, gzipSync(Buffer.concat([size, head, Buffer.from(data.buffer)]), { level: 9 }));
  appendFileSync(list, files.map((f) => `${f}\n`).join(''));
}
console.log(`packed ${games.length} games, ${rows.length} moments`);
