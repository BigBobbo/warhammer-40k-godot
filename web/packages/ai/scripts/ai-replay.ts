// AI-driven replay oracle CLI (AI4): plays each bundle's game with the TS AI
// driver from Godot's initial state and checks every recorded action + state
// hash (src/driver/replay-oracle.ts).
//   node scripts/ai-replay.ts [--json] [--verbose] [FILE|PATH ...]   (default: every committed bundle)
//   --snapshot=view|clone|check: the driver's snapshot mode (src/driver/snapshot.ts).
//   --write-check: AI decisions must not write the live state (LiveStateWrite names the path).
import { readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { applyTokenLoadoutStamping, engineContextFor, nodeLoadoutContext } from '@w40k/engine/replay';
import { aiDataFrom } from '../src/data.ts';
import type { SnapshotMode } from '../src/driver/snapshot.ts';
import { runAiReplay, type AiReplayReport } from '../src/driver/replay-oracle.ts';

const here = dirname(fileURLToPath(import.meta.url));
const REPLAY_DIR = join(here, '..', '..', 'engine', 'test', 'fixtures', 'replay');
const GEN = join(here, '..', '..', 'engine', 'src', 'data', 'generated');
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- generated JSON
const readJson = (p: string): any => JSON.parse(readFileSync(p, 'utf8'));

export function engineData(): { [k: string]: unknown } {
  return {
    stratagems: { faction: readJson(join(GEN, 'stratagems-faction.json')), core: readJson(join(GEN, 'stratagems-core.json')) },
    abilityTables: readJson(join(GEN, 'abilities-tables.json')),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- bundles are untyped JSON
export function loadBundle(path: string): any {
  return JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(path))));
}

export function bundlePaths(args: string[]): string[] {
  if (args.length > 0) return args.map((a) => (a.includes('/') ? a : join(REPLAY_DIR, a)));
  return readdirSync(REPLAY_DIR).filter((f) => f.endsWith('.json.gz')).sort().map((f) => join(REPLAY_DIR, f));
}

export function replayOne(path: string, verbose = false, snapshotMode?: SnapshotMode, writeCheck = false): AiReplayReport {
  const data = aiDataFrom(readJson(join(here, '..', 'src', 'data', 'generated', 'ai-data.json')));
  const abilityEffects = readJson(join(GEN, 'abilities-tables.json')).ABILITY_EFFECTS;
  const tables = engineData();
  return runAiReplay(loadBundle(path), basename(path), {
    data, abilityEffects, loadout: nodeLoadoutContext(),
    engineFor: (source) => engineContextFor(source, { data: tables as never }),
    snapshotMode,
    writeCheck,
    beforeSubmit: (s) => void applyTokenLoadoutStamping(s),
    log: verbose ? (m) => console.log(m) : undefined,
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const verbose = args.includes('--verbose');
  const snapArg = args.find((a) => a.startsWith('--snapshot='));
  const snapshotMode = snapArg === undefined ? undefined : (snapArg.slice('--snapshot='.length) as SnapshotMode);
  const files = bundlePaths(args.filter((a) => !a.startsWith('--')));
  const reports: AiReplayReport[] = [];
  for (const f of files) {
    const r = replayOne(f, verbose, snapshotMode, args.includes('--write-check'));
    reports.push(r);
    if (!json) {
      const s = r.stop;
      console.log(`${r.label}: ${r.matched}/${r.totalActions} recorded actions reproduced` + (s ? ` — stopped at #${s.index} (phase ${s.phase}) ${s.reason}: ${s.detail.slice(0, 300)}` : ' — COMPLETE') +
        (r.finalHashMatch === null ? '' : `, final hash ${r.finalHashMatch ? 'MATCH' : 'differs'}`) +
        (r.unverifiedPhaseCompleting ? ` (${r.unverifiedPhaseCompleting} phase-completing actions not checked: engine without unroutedActionTaken)` : ''));
    }
  }
  if (json) console.log(JSON.stringify(reports, null, 2));
}
