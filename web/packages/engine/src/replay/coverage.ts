#!/usr/bin/env node
// Engine-mode coverage report: the Phase 2 progress meter.
//
//   npm run replay:coverage [-- [--json] [--assist-recorded=PATH,...] FILE...]
//
// Replays recorded Godot games through the engine's REAL phase registry
// (engine mode: no recorded writes) and prints one row per game: how many
// actions the engine reached with every hash matching, out of how many, and
// why it stopped. With no FILE it runs the committed corpus:
// test/fixtures/replay/*.json.gz (the bundle-v2 batch) and
// test/fixtures/replay-bundle-asym-1001.json.gz.
// --assist-recorded (diagnostics, not parity): take those state paths from
// Godot's recording at every hash point (assist.ts recordedPathAssist), to see
// how far a game gets once another item's known gap is set aside.
// Exit code: 0 when every file was read (stops are results, not errors), 2 on a bad file.

import { readdirSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readReplayFile } from './cli.ts';
import { replay } from './replayer.ts';
import type { ReplayReport } from './replayer.ts';
import { engineContextFor } from './engine-context.ts';
import { applyTokenLoadoutStamping } from './godot-ui-effects.ts';
import { toReplaySource } from './source.ts';
import { recordedPathAssist } from './assist.ts';

const FIXTURES = new URL('../../test/fixtures/', import.meta.url);

/** The committed corpus: the batch bundles (sorted), then asym-1001. */
export function defaultCoverageFiles(): string[] {
  const dir = new URL('replay/', FIXTURES);
  const batch = readdirSync(dir)
    .filter((f) => f.endsWith('.json.gz'))
    .sort()
    .map((f) => fileURLToPath(new URL(f, dir)));
  return [...batch, fileURLToPath(new URL('replay-bundle-asym-1001.json.gz', FIXTURES))];
}

/** Engine-mode replay of one file, with the same context and defaults as the CLI
 * (test-seed RNG from the bundle; Godot's UI writes into hashed state reproduced,
 * see godot-ui-effects.ts). */
export function coverageOf(path: string, assistPaths: readonly string[] = []): ReplayReport {
  const source = toReplaySource(readReplayFile(path) as { [key: string]: unknown }, basename(path).replace(/\.json(\.gz)?$/, ''));
  const ctx = engineContextFor(source);
  const assist = assistPaths.length > 0 ? recordedPathAssist(source, assistPaths) : null;
  return replay(source, {
    mode: 'engine',
    ctx,
    beforeAction: (s: { [k: string]: any }) => void applyTokenLoadoutStamping(s),
    atHashPoint: assist ? (s, st) => assist.apply(s, st) : undefined,
  });
}

function stopText(r: ReplayReport): string {
  const s = r.stop;
  if (s === null) return 'COMPLETE';
  return `${s.reason} at #${s.index} ${s.actionType ?? '-'} in ${s.phaseName}${s.reason === 'hash_mismatch' ? ` (${s.detail})` : ''}`;
}

/** The table: bundle | reached/total | % | phase changes | stop. */
export function formatCoverageTable(reports: ReplayReport[]): string {
  const rows = reports.map((r) => [r.label, `${r.actionsReplayed}/${r.totalActions}`, `${((100 * r.actionsReplayed) / Math.max(1, r.totalActions)).toFixed(1)}%`, String(r.phaseChangesMatched), stopText(r)]);
  const reached = reports.reduce((n, r) => n + r.actionsReplayed, 0);
  const total = reports.reduce((n, r) => n + r.totalActions, 0);
  const done = reports.filter((r) => r.stop === null).length;
  const head = ['bundle', 'reached', '%', 'phase chg', 'stop'];
  const foot = [`TOTAL (${reports.length} games, ${done} complete)`, `${reached}/${total}`, `${((100 * reached) / Math.max(1, total)).toFixed(1)}%`, '', ''];
  const all = [head, ...rows, foot];
  const width = head.map((_, c) => Math.max(...all.map((row) => row[c].length)));
  const line = (row: string[]): string => row.map((cell, c) => (c === 1 || c === 2 || c === 3 ? cell.padStart(width[c]) : cell.padEnd(width[c]))).join('  ').trimEnd();
  const rule = width.map((w) => '-'.repeat(w)).join('  ');
  return [line(head), rule, ...rows.map(line), rule, line(foot)].join('\n');
}

function main(argv: string[]): number {
  let json = false;
  let assistPaths: string[] = [];
  const files: string[] = [];
  for (const a of argv) {
    if (a === '--json') json = true;
    else if (a.startsWith('--assist-recorded=')) assistPaths = a.slice('--assist-recorded='.length).split(',').filter((p) => p !== '');
    else if (a === '--help' || a === '-h') {
      process.stdout.write('usage: npm run replay:coverage [-- [--json] [--assist-recorded=PATH,...] FILE...]   (default: the committed replay corpus)\n');
      return 0;
    } else files.push(a);
  }
  const reports: ReplayReport[] = [];
  let code = 0;
  for (const f of files.length > 0 ? files : defaultCoverageFiles()) {
    try {
      reports.push(coverageOf(f, assistPaths));
    } catch (e) {
      process.stderr.write(`${f}: ${(e as Error).message}\n`);
      code = 2;
    }
  }
  process.stdout.write((json ? JSON.stringify(reports.map(({ actionTypes: _types, ...r }) => r), null, 2) : formatCoverageTable(reports)) + '\n');
  return code;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(main(process.argv.slice(2)));
