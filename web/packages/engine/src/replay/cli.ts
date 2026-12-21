#!/usr/bin/env node
// Replay recorded Godot games through the engine and print a progress line per file.
//
//   node web/packages/engine/src/replay/cli.ts [--mode=engine|recorded] [--json] [--max-actions=N] FILE...
//
// FILE: a replay bundle (v1, or v2 when it lands) or a diff-goldens file, plain or .gz.
// engine mode (default) uses the engine's phase registry: today no phase is
// ported, so every game stops at its first action, by design. recorded mode
// replays Godot's own writes inside the real core (needs recorded diffs).
// Exit code: 0 when every file was read (stops are results, not errors), 2 on a bad file.

import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { basename } from 'node:path';
import { parseGodotJson } from '../state/canonical.ts';
import { createContext, seatsFromState } from '../core/registry.ts';
import { toReplaySource } from './source.ts';
import { formatReport, replay } from './replayer.ts';
import type { ReplayReport } from './replayer.ts';
import { engineRegistry } from './registry.ts';

export function readReplayFile(path: string): unknown {
  let bytes: Buffer = readFileSync(path);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes);
  return parseGodotJson(bytes.toString('utf8'));
}

function main(argv: string[]): number {
  let mode: 'engine' | 'recorded' = 'engine';
  let json = false;
  let maxActions = 0;
  const files: string[] = [];
  for (const a of argv) {
    if (a.startsWith('--mode=')) mode = a.slice(7) as 'engine' | 'recorded';
    else if (a === '--json') json = true;
    else if (a.startsWith('--max-actions=')) maxActions = Number(a.slice(14));
    else if (a === '--help' || a === '-h') {
      process.stdout.write('usage: node src/replay/cli.ts [--mode=engine|recorded] [--json] [--max-actions=N] FILE...\n');
      return 0;
    } else files.push(a);
  }
  if (mode !== 'engine' && mode !== 'recorded') {
    process.stderr.write(`unknown mode ${mode}\n`);
    return 2;
  }
  const reports: ReplayReport[] = [];
  let code = 0;
  for (const f of files) {
    try {
      const source = toReplaySource(readReplayFile(f) as { [key: string]: unknown }, basename(f));
      const ctx = mode === 'engine' ? createContext({ registry: engineRegistry(), seats: seatsFromState(source.initialState) }) : undefined;
      const r = replay(source, { mode, ctx, maxActions });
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

if (import.meta.url === `file://${process.argv[1]}`) process.exit(main(process.argv.slice(2)));
