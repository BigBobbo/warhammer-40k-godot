// Diagnostic: per-phase segment replay of the Ork codex games (bundles with an
// Ork army) through the engine, with the recorded-missions stand-in.
//   node test/support/ork-segment-survey.ts [PHASE,...] [FILE...]
import { readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Phase } from '../../src/state/schema.ts';
import { formatSegment, fromBundle, replaySegments } from '../../src/replay/index.ts';
import { readReplayFile } from '../../src/replay/cli.ts';
import { applyTokenLoadoutStamping } from '../../src/replay/godot-ui-effects.ts';
import { recordedMissions } from './recorded-missions.ts';

type Obj = { [key: string]: any };
const UI = { beforeAction: (s: Obj) => void applyTokenLoadoutStamping(s) };
const args = process.argv.slice(2);
const phases = (args[0] ?? 'COMMAND,MOVEMENT,CHARGE').split(',');
let files = args.slice(1);
if (files.length === 0) {
  for (const d of ['replay/', 'replay-extra/']) {
    const dir = new URL(`../fixtures/${d}`, import.meta.url);
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) if (/^g\d+_(ovo|ovc|cvo)_.*\.json\.gz$/.test(f)) files.push(fileURLToPath(new URL(f, dir)));
  }
}
const verbose = process.env.VERBOSE === '1';
for (const ph of phases) {
  const phase = (Phase as Obj)[ph];
  for (const file of files.sort()) {
    const name = file.split('/').pop()!.replace('.json.gz', '');
    const source = fromBundle(readReplayFile(file) as Obj, name);
    const rm = recordedMissions(source);
    let reps: Obj[] = [];
    try {
      reps = replaySegments(source, phase, { ...rm.options(UI), assistUnportedEntry: process.env.ASSIST === '1' }) as Obj[];
    } catch (e) {
      console.log(`${ph}\t${name}\tTHROW ${String((e as Error).message).slice(0, 200)}`);
      continue;
    }
    const counts: Obj = {};
    for (const r of reps) counts[r.status] = (counts[r.status] ?? 0) + 1;
    console.log(`${ph}\t${name}\t${reps.length} segs\t${JSON.stringify(counts)}`);
    for (const r of reps) if (r.status !== 'exact' && r.status !== 'exact_to_exit') console.log(verbose ? formatSegment(r as never) : `   ${String(formatSegment(r as never)).split('\n').slice(0, 3).join(' | ').slice(0, 400)}`);
  }
}
