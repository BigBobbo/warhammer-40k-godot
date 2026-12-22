// Movement AI agreement report against the recorded Godot games.
//   node packages/ai/scripts/movement-oracle.ts [--cf] [--verbose] [--first=N] [FILE...]
// --cf: codex-free bundles only. Prints per game and total agreement at the
// type / dests / full levels and the most common first-failure reasons.
import { readdirSync } from 'node:fs';
import { REPLAY_DIR } from '../test/support/setup-oracle.ts';
import { agreement, runMovementOracle, type MoveCheck } from '../test/support/movement-oracle.ts';

const args = process.argv.slice(2);
const verbose = args.includes('--verbose');
const firstN = Number((args.find((a) => a.startsWith('--first=')) ?? '--first=0').slice(8));
let files = args.filter((a) => !a.startsWith('--'));
if (files.length === 0) files = readdirSync(REPLAY_DIR).filter((f) => f.endsWith('.json.gz')).sort();
if (args.includes('--cf')) files = files.filter((f) => f.startsWith('cf_'));

const all: MoveCheck[] = [];
const reasons = new Map<string, number>();
const pct = (n: number, d: number) => (d === 0 ? '-' : `${((100 * n) / d).toFixed(1)}%`);
for (const f of files) {
  const r = runMovementOracle(f, undefined, { recordedAssignments: args.includes('--recorded-assignments') });
  const a = agreement(r.checks);
  all.push(...r.checks);
  console.log(`${f}: ${a.decisions} decisions, errors ${a.errors}, type ${pct(a.type, a.decisions)}, dests ${pct(a.dests, a.decisions)}, full ${pct(a.full, a.decisions)}, staging ${pct(a.staging, a.staged)} of ${a.staged}${r.stopped ? ` STOPPED: ${r.stopped}` : ''}`);
  let shown = 0;
  for (const c of r.checks) {
    if (c.stagingOk === false) {
      const sk = ('STAGING ' + c.stagingDetail).replace(/[-\d.]+/g, '#').slice(0, 140);
      reasons.set(sk, (reasons.get(sk) ?? 0) + 1);
      if (verbose || shown < firstN) console.log(`  #${c.index} STAGING ${c.unit}: ${c.stagingDetail.slice(0, 500)}`);
    }
    if (c.fullOk) continue;
    const key = (c.error ?? c.detail).replace(/[-\d.]+/g, '#').slice(0, 140);
    reasons.set(key, (reasons.get(key) ?? 0) + 1);
    if (verbose || shown < firstN) {
      console.log(`  #${c.index} R${c.round} P${c.player} ${c.type} ${c.unit}: ${c.detail.slice(0, 700)}`);
      shown++;
    }
  }
}
const t = agreement(all);
console.log(`TOTAL ${files.length} games: ${t.decisions} decisions, errors ${t.errors}, type ${pct(t.type, t.decisions)}, dests ${pct(t.dests, t.decisions)}, full ${pct(t.full, t.decisions)}, staging ${pct(t.staging, t.staged)} of ${t.staged}`);
console.log('Top reasons:');
for (const [k, n] of [...reasons].sort((x, y) => y[1] - x[1]).slice(0, 15)) console.log(`  ${n}× ${k}`);
