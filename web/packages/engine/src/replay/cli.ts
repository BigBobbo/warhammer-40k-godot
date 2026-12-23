#!/usr/bin/env node
// Replay recorded Godot games through the engine and print a progress line per file.
//
//   node web/packages/engine/src/replay/cli.ts [--mode=engine|recorded] [--json] [--max-actions=N] [--no-ui-effects]
//        [--assist-residuals=DIFF_GOLDENS] [--assist-recorded=PATH,...] [--segments=PHASE[,PHASE...]] [--assist-entry] FILE...
// --segments (engine mode): per-phase segment replay (segments.ts): every stretch
// Godot spent in PHASE, each from Godot's own state at its entry; one line per segment.
// --assist-entry (with --segments, diagnostics): when the phase a segment leaves has
// no handler, take its exit writes from Godot's entry transition (segments.ts
// assistUnportedEntry); the segment line says how many paths were taken.
// --assist-residuals (engine mode, diagnostics): apply the hidden writes Godot
// recorded in the diff goldens of the SAME game (codex hooks not ported yet) at
// their hash points, and print each one (assist.ts). Not a parity result.
// --assist-recorded=PATH,... (engine mode, bundle v2, diagnostics): at every hash
// point take those state paths from Godot's recording (e.g.
// mission_manager.objective_control_state while another item's port is missing)
// and print where they differed (assist.ts recordedPathAssist). Not a parity result.
//
// FILE: a replay bundle (v1 or v2) or a diff-goldens file, plain or .gz.
// engine mode (default) uses the engine's phase registry (the ported phases;
// a game stops at the first step that needs an unported one). It also
// reproduces Godot's UI writes into hashed state between actions
// (godot-ui-effects.ts: token loadout stamping); --no-ui-effects turns that off.
// recorded mode replays Godot's own writes inside the real core (needs recorded diffs).
// Exit code: 0 when every file was read (stops are results, not errors), 2 on a bad file.

import { existsSync, readFileSync } from 'node:fs';
import { basename, isAbsolute, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { parseGodotJson } from '../state/canonical.ts';
import { phaseName } from '../state/schema.ts';
import { engineContextFor } from './engine-context.ts';
import { toReplaySource } from './source.ts';
import { formatReport, replay } from './replayer.ts';
import type { ReplayReport } from './replayer.ts';
import { engineRegistry } from './registry.ts';
import { applyTokenLoadoutStamping, nodeTokenStamper } from './godot-ui-effects.ts';
import { recordedPathAssist, residualAssist } from './assist.ts';
import { formatSegment, parsePhase, replayPhaseSegments } from './segments.ts';
import type { SegmentReport } from './segments.ts';

export function readReplayFile(path: string): unknown {
  // `npm run -w` runs from the package dir; resolve relative paths against the caller's cwd (INIT_CWD) first.
  const init = process.env.INIT_CWD;
  if (init && !isAbsolute(path) && !existsSync(path) && existsSync(resolve(init, path))) path = resolve(init, path);
  let bytes: Buffer = readFileSync(path);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes);
  return parseGodotJson(bytes.toString('utf8'));
}

function main(argv: string[]): number {
  let mode: 'engine' | 'recorded' = 'engine';
  let json = false;
  let maxActions = 0;
  let uiEffects = true;
  let assistFile = '';
  let assistPaths: string[] = [];
  let assistEntry = false;
  let segmentPhases: number[] = [];
  let entryFrom: 'complete' | 'after' = 'complete';
  let entryDraws = 0;
  const files: string[] = [];
  for (const a of argv) {
    if (a.startsWith('--mode=')) mode = a.slice(7) as 'engine' | 'recorded';
    else if (a === '--json') json = true;
    else if (a === '--no-ui-effects') uiEffects = false;
    else if (a.startsWith('--assist-residuals=')) assistFile = a.slice('--assist-residuals='.length);
    else if (a.startsWith('--assist-recorded=')) assistPaths = a.slice('--assist-recorded='.length).split(',').filter((p) => p !== '');
    else if (a.startsWith('--max-actions=')) maxActions = Number(a.slice(14));
    else if (a.startsWith('--segment-entry=')) entryFrom = a.slice('--segment-entry='.length) === 'after' ? 'after' : 'complete';
    else if (a.startsWith('--entry-draws=')) entryDraws = Number(a.slice('--entry-draws='.length));
    else if (a === '--assist-entry') assistEntry = true;
    else if (a.startsWith('--segments=')) {
      try {
        segmentPhases = segmentPhases.concat(a.slice('--segments='.length).split(',').filter((x) => x !== '').map(parsePhase));
      } catch (e) {
        process.stderr.write(`${(e as Error).message}\n`);
        return 2;
      }
    }
    else if (a === '--help' || a === '-h') {
      process.stdout.write('usage: node src/replay/cli.ts [--mode=engine|recorded] [--json] [--max-actions=N] [--no-ui-effects] [--assist-residuals=DIFF_GOLDENS] [--assist-recorded=PATH,...] [--segments=PHASE[,PHASE...]] [--segment-entry=complete|after] [--entry-draws=N] [--assist-entry] FILE...\n');
      return 0;
    } else files.push(a);
  }
  if (mode !== 'engine' && mode !== 'recorded') {
    process.stderr.write(`unknown mode ${mode}\n`);
    return 2;
  }
  if (segmentPhases.length > 0) return segmentsMain(files, segmentPhases, json, uiEffects, assistEntry, entryFrom, entryDraws);
  const reports: ReplayReport[] = [];
  let code = 0;
  for (const f of files) {
    try {
      const source = toReplaySource(readReplayFile(f) as { [key: string]: unknown }, basename(f));
      const ctx = mode === 'engine' ? engineContextFor(source) : undefined;
      const stamper = uiEffects ? nodeTokenStamper() : null;
      const beforeAction = stamper ? (s: { [k: string]: any }) => void stamper.beforeAction(s) : undefined;
      const uiEffectsAtHashPoint = stamper ? (s: { [k: string]: any }, st: { batches?: any[] }) => void stamper.atHashPoint(s, st) : undefined;
      const assist = assistFile !== '' && mode === 'engine' ? residualAssist(source, toReplaySource(readReplayFile(assistFile) as { [key: string]: unknown }, basename(assistFile))) : null;
      const pathAssist = assistPaths.length > 0 && mode === 'engine' ? recordedPathAssist(source, assistPaths) : null;
      const atHashPoint =
        assist || pathAssist
          ? (s: { [k: string]: any }, st: Parameters<NonNullable<typeof assist>['apply']>[1]) => {
              assist?.apply(s, st);
              pathAssist?.apply(s, st);
            }
          : undefined;
      const r = replay(source, { mode, ctx, maxActions, beforeAction, uiEffectsAtHashPoint, atHashPoint });
      if (pathAssist && !json) {
        for (const e of pathAssist.log) {
          const where = e.kind === 'action' ? `action ${e.actionIndex}` : `phase step ${e.step} (enter ${e.phase})`;
          process.stdout.write(`  assist: ${where}: took Godot's recorded ${e.paths.join(', ')}\n`);
        }
      }
      if (assist && !json) {
        for (const e of assist.log) {
          const where = e.kind === 'action' ? `action ${e.actionIndex}` : `phase step ${e.step} (enter ${e.phase})`;
          process.stdout.write(`  assist: ${where}: ${e.ops.length} recorded hidden write(s): ${e.ops.map((o) => o.segs.join('.')).join(', ')}\n`);
        }
      }
      reports.push(r);
      if (!json) process.stdout.write(formatReport(r) + '\n');
    } catch (e) {
      process.stderr.write(`${f}: ${(e as Error).message}\n`);
      code = 2;
    }
  }
  if (json) process.stdout.write(JSON.stringify(reports, null, 2) + '\n');
  else if (reports.length > 1) {
    const done = reports.filter((r) => r.status === 'complete').length;
    process.stdout.write(`${reports.length} files: ${done} complete, ${reports.length - done} stopped\n`);
  }
  return code;
}

function segmentsMain(files: string[], phases: number[], json: boolean, uiEffects: boolean, assistUnportedEntry = false, entryFrom: 'complete' | 'after' = 'complete', entryDraws = 0): number {
  const all: SegmentReport[] = [];
  let code = 0;
  for (const f of files) {
    try {
      const source = toReplaySource(readReplayFile(f) as { [key: string]: unknown }, basename(f));
      const beforeAction = uiEffects ? (s: { [k: string]: any }) => void applyTokenLoadoutStamping(s) : undefined;
      const byPhase = replayPhaseSegments(source, phases, { beforeAction, assistUnportedEntry, entryFrom, entryDraws });
      for (const p of phases) {
        const rs = byPhase.get(p) ?? [];
        all.push(...rs);
        if (json) continue;
        for (const r of rs) process.stdout.write(formatSegment(r) + '\n');
        const exact = rs.filter((r) => r.status === 'exact').length;
        const toExit = rs.filter((r) => r.status === 'exact_to_exit').length;
        process.stdout.write(`${source.label} ${phaseName(p)}: ${exact}/${rs.length} segments exact${toExit ? `, ${toExit} exact up to an unported next phase` : ''}\n`);
      }
    } catch (e) {
      process.stderr.write(`${f}: ${(e as Error).message}\n`);
      code = 2;
    }
  }
  if (json) process.stdout.write(JSON.stringify(all, null, 2) + '\n');
  return code;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(main(process.argv.slice(2)));
