// Bench: every MOVEMENT segment of the replay corpus through the engine
// (validate + process of each recorded action, hash-checked). Prints the time
// and a fingerprint of the segment results (a perf change must not alter it).
//   node scripts/bench-movement-segments.ts [--dump FILE]
import { readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { readReplayFile } from '../src/replay/cli.ts';
import { toReplaySource } from '../src/replay/source.ts';
import { replaySegments, formatSegment } from '../src/replay/segments.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { Phase } from '../src/state/schema.ts';

const i = process.argv.indexOf('--dump');
const dump = i >= 0 ? process.argv[i + 1] : '';
const DIR = fileURLToPath(new URL('../test/fixtures/replay/', import.meta.url));
const sources = readdirSync(DIR).filter((x) => x.endsWith('.json.gz')).sort()
  .map((f) => toReplaySource(readReplayFile(join(DIR, f)) as { [k: string]: unknown }, basename(f)))
  .filter((s) => s.hasRecordedDiffs);
const lines: string[] = [];
const t0 = performance.now();
for (const s of sources) for (const r of replaySegments(s, Phase.MOVEMENT, { beforeAction: (st) => void applyTokenLoadoutStamping(st) })) lines.push(formatSegment(r));
const ms = performance.now() - t0;
const fp = createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 16);
console.log(`${lines.length} MOVEMENT segments, ${lines.filter((l) => / EXACT/.test(l)).length} exact, ${ms.toFixed(0)} ms, fingerprint ${fp}`);
if (dump) writeFileSync(dump, lines.join('\n') + '\n');
