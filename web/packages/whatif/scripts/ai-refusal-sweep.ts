// AI-vs-AI refusal / stall sweep (the what-if simulator depends on the AI never stalling): full play-outs of a calc
// live-table root with the AI4 driver on both seats, counting every engine refusal of an AI action, every accepted
// AI action whose type the engine did not list (off-list), and every game that does not reach game end (stuck /
// max actions / error). Each finding is dumped with the state it happened on, like Y1's human-game runner.
//
//   node scripts/ai-refusal-sweep.ts [--root orks-vs-custodes] [--seeds 1-50] [--profile fixed|faithful]
//                                    [--swap] [--out /tmp/ai-refusal-sweep] [--dumps-per-kind 3] [--ceilings-out <json>]
//
// --ceilings-out merges this run's per-kind counts into the regression net's ceilings file
// (test/fixtures/ai-sweep-ceilings.json, key `<profile>[-swap]`, `<root>/<profile>[-swap]` for a root other than
// orks-vs-custodes; the test runs every key, seeds 1-10).
//
// --swap flips the table's side → player mapping (the other seat order).
// Output: one line per game, then the findings grouped by (phase, action type, first error), with dump paths.
// The core is scripts/ai-sweep-core.ts (also the regression net test/ai-refusal-sweep.test.ts).

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { countKinds, kindOf, runAiSweep } from './ai-sweep-core.ts';
import type { Finding } from './ai-sweep-core.ts';

const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const root = arg('root', 'orks-vs-custodes');
const seedArg = arg('seeds', '1-50');
const seeds = seedArg.includes('-') ? ((a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i))(...(seedArg.split('-').map(Number) as [number, number])) : seedArg.split(',').map(Number);
const profile = arg('profile', 'fixed') as 'fixed' | 'faithful';
const swap = process.argv.includes('--swap');
const out = arg('out', '/tmp/ai-refusal-sweep');

const res = await runAiSweep({ root, seeds, profile, swap, out, dumpsPerKind: Number(arg('dumps-per-kind', '3')), log: (l) => process.stdout.write(l + '\n') });
const stalls = res.games.filter((g) => g.stop !== 'game_end');
process.stdout.write(`\n${root} profile=${profile}${swap ? ' swap' : ''}: ${res.games.length} games, ${res.games.length - stalls.length} to game end, ${stalls.length} stall(s), ${res.refusals.length} refusal(s) in ${new Set(res.refusals.map((r) => r.seed)).size} game(s), ${res.offList.length} off-list\n`);
for (const s of stalls) process.stdout.write(`  STALL seed ${s.seed}: ${s.stop} at ${s.at} — ${s.error ?? ''}\n`);
for (const [label, fs] of [['refused', res.refusals], ['off-list', res.offList]] as Array<[string, Finding[]]>) {
  const kinds = new Map<string, Finding[]>();
  for (const r of fs) kinds.set(kindOf(r), [...(kinds.get(kindOf(r)) ?? []), r]);
  for (const [k, rs] of [...kinds].sort((a, b) => b[1].length - a[1].length)) {
    process.stdout.write(`  ${label} ${rs.length}× ${k}\n     seeds ${[...new Set(rs.map((r) => r.seed))].join(',')}; e.g. ${rs[0].unit} P${rs[0].player} R${rs[0].round}: ${rs[0].error.slice(0, 200)}\n     dumps: ${rs.filter((r) => r.dump).map((r) => r.dump).join(' ')}\n`);
  }
}
writeFileSync(join(out, `${root}-${profile}${swap ? '-swap' : ''}-summary.json`), JSON.stringify(res, null, 1));

const ceilOut = arg('ceilings-out', '');
if (ceilOut !== '') {
  const cur = existsSync(ceilOut) ? JSON.parse(readFileSync(ceilOut, 'utf8')) : {};
  // key `<profile>[-swap]` for the default root (orks-vs-custodes), `<root>/<profile>[-swap]` for another root
  const ckey = `${root === 'orks-vs-custodes' ? '' : `${root}/`}${profile}${swap ? '-swap' : ''}`;
  cur[ckey] = { root, seeds: seedArg, stalls: stalls.length, refused: countKinds(res.refusals), offList: countKinds(res.offList) };
  writeFileSync(ceilOut, JSON.stringify(cur, null, 1) + '\n');
  process.stdout.write(`ceilings written: ${ceilOut}\n`);
}
