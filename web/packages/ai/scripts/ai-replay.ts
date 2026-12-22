// AI-driven replay oracle CLI (AI4): plays each bundle's game with the TS AI
// driver from Godot's initial state and checks every recorded action + state
// hash (src/driver/replay-oracle.ts).
//   node scripts/ai-replay.ts [--json] [--verbose] [--missions] [FILE|PATH ...]   (default: every committed bundle)
//   --snapshot=view|clone|check: the driver's snapshot mode (src/driver/snapshot.ts).
//   --write-check: AI decisions must not write the live state (LiveStateWrite names the path).
//   --missions: recorded-missions stand-in for 2.10's primary half (see replayOne).
import { readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { applyTokenLoadoutStamping, engineContextFor, nodeLoadoutContext } from '@w40k/engine/replay';
import type { EngineContext, State } from '@w40k/engine/core';
import type { ReplaySource, ReplayStep } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { aiDataFrom } from '../src/data.ts';
import type { Dict } from '../src/gd.ts';
import { registerAvailableActions } from '../src/driver/available.ts';
import type { SnapshotMode } from '../src/driver/snapshot.ts';
import { movementAvailableActions } from '../test/support/movement-oracle.ts';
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

/**
 * missions: wire the engine's DIAGNOSTIC recorded-missions stand-in for item 2.10's
 * MissionManager 11e primary half (engine/test/support/recorded-missions.ts; the
 * secondary half is Y1's real port) until Y1's primary half is wired. The stand-in
 * copies Godot's recorded mission-manager state at the hash point being worked towards,
 * and answers when-drawn secondary interactions with Godot's recorded AI choice.
 * Also (diagnostic) MOVEMENT's available actions from AI3's test shim over engine
 * query APIs (test/support/movement-oracle.ts movementAvailableActions) until Y3's
 * MovementPhase.get_available_actions lands; registered for this run only.
 */
// Diagnostic stand-in, test support of the engine package (not shipped, not in this
// package's tsconfig program): loaded lazily, only with --missions.
const STAND_IN = pathToFileURL(join(here, '..', '..', 'engine', 'test', 'support', 'recorded-missions.ts')).href;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- engine test-support module, untyped here
let standIn: any = null;
export async function loadRecordedMissions(): Promise<void> {
  standIn ??= await import(STAND_IN);
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- see STAND_IN
function recordedMissionsFn(): (source: ReplaySource) => any {
  if (standIn === null) throw new Error('call loadRecordedMissions() before replayOne(..., missions = true)');
  return standIn.recordedMissions;
}

export function replayOne(path: string, verbose = false, missions = false, snapshotMode?: SnapshotMode, writeCheck = false): AiReplayReport {
  const data = aiDataFrom(readJson(join(here, '..', 'src', 'data', 'generated', 'ai-data.json')));
  const abilityEffects = readJson(join(GEN, 'abilities-tables.json')).ABILITY_EFFECTS;
  const tables = engineData();
  let onActionMatched: ((s: State, i: number) => void) | undefined;
  // The phase handler's own availableActions (Y3) wins; AI3's test shim only stands in without it.
  if (missions) {
    registerAvailableActions(Phase.MOVEMENT, (engine, state) => {
      const h = engine.registry.get(Phase.MOVEMENT) as { availableActions?: (c: EngineContext, s: State) => Dict[] } | undefined;
      return typeof h?.availableActions === 'function' ? h.availableActions(engine, state) : movementAvailableActions(engine, state);
    });
  }
  try {
    return replayWith();
  } finally {
    if (missions) registerAvailableActions(Phase.MOVEMENT, null);
  }
  function replayWith(): AiReplayReport {
  return runAiReplay(loadBundle(path), basename(path), {
    data, abilityEffects, loadout: nodeLoadoutContext(),
    engineFor: (source) => {
      if (!missions) return engineContextFor(source, { data: tables as never });
      const rm = recordedMissionsFn()(source);
      const ro = rm.replayOptions();
      const ctx = ro.ctx as EngineContext;
      Object.assign(ctx.data, tables);
      const stepOf = new Map<number, ReplayStep>();
      for (const st of source.steps) if (st.actionIndex !== undefined) stepOf.set(st.actionIndex, st);
      onActionMatched = (s, i) => {
        const st = stepOf.get(i);
        if (st !== undefined) ro.atHashPoint?.(s, st);
      };
      return ctx;
    },
    onActionMatched: (s, i) => onActionMatched?.(s, i),
    snapshotMode,
    writeCheck,
    beforeSubmit: (s) => void applyTokenLoadoutStamping(s),
    log: verbose ? (m) => console.log(m) : undefined,
  });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const verbose = args.includes('--verbose');
  const missions = args.includes('--missions');
  const snapArg = args.find((a) => a.startsWith('--snapshot='));
  const snapshotMode = snapArg === undefined ? undefined : (snapArg.slice('--snapshot='.length) as SnapshotMode);
  if (missions) await loadRecordedMissions();
  const files = bundlePaths(args.filter((a) => !a.startsWith('--')));
  const reports: AiReplayReport[] = [];
  for (const f of files) {
    const r = replayOne(f, verbose, missions, snapshotMode, args.includes('--write-check'));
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
