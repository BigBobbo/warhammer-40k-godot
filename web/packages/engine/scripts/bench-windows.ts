// Window-machinery workload timing (perf work on src/engine/windows + src/stratagems/offers):
// segment replay (assisted entry, as replay:coverage --assist-entry) of every recorded game
// for every ported battle phase, in-process, timed, plus a digest of every segment report
// so an optimisation can be proven not to change a single outcome.
//   node scripts/bench-windows.ts [--repeat N] [--save FILE] [--check FILE]
// Profile: node --cpu-prof --cpu-prof-dir=DIR scripts/bench-windows.ts
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { formatSegment, replayPhaseSegments, toReplaySource } from '../src/replay/index.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { readReplayFile } from '../src/replay/cli.ts';
import { Phase } from '../src/state/schema.ts';

const arg = (n: string, d: string): string => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : d;
};
const repeat = Number(arg('repeat', '1'));
const save = arg('save', '');
const check = arg('check', '');
const DIRS = ['replay', 'replay-astartes'].map((d) => fileURLToPath(new URL(`../test/fixtures/${d}/`, import.meta.url)));
const files = DIRS.flatMap((d) => readdirSync(d).filter((f) => f.endsWith('.json.gz')).sort().map((f) => d + f));
const phases = [Phase.COMMAND, Phase.MOVEMENT, Phase.SHOOTING, Phase.CHARGE, Phase.FIGHT, Phase.SCORING];
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- bundles are untyped JSON
const sources = files.map((f) => toReplaySource(readReplayFile(f) as any, f.split('/').pop()!));
const beforeAction = (s: { [k: string]: unknown }): void => void applyTokenLoadoutStamping(s);

let lines: string[] = [];
const times: number[] = [];
for (let r = 0; r < repeat; r++) {
  lines = [];
  const t0 = performance.now();
  for (const source of sources) {
    const byPhase = replayPhaseSegments(source, phases, { beforeAction, assistUnportedEntry: true });
    for (const p of phases) for (const rep of byPhase.get(p) ?? []) lines.push(formatSegment(rep));
  }
  times.push((performance.now() - t0) / 1000);
}
const digest = createHash('sha256').update(lines.join('\n')).digest('hex');
const exact = lines.filter((l) => l.includes('EXACT')).length;
times.sort((a, b) => a - b);
process.stdout.write(`${sources.length} games, ${lines.length} segments (${exact} exact): ${times.map((t) => t.toFixed(2)).join(' / ')} s (min ${times[0].toFixed(2)}); digest ${digest.slice(0, 16)}\n`);
if (save !== '') writeFileSync(save, lines.join('\n') + '\n');
if (check !== '') {
  const want = readFileSync(check, 'utf8');
  if (want !== lines.join('\n') + '\n') {
    process.stdout.write(`DIFFERS from ${check}\n`);
    process.exitCode = 1;
  } else process.stdout.write(`identical to ${check}\n`);
}
