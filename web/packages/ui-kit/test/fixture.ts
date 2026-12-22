// cf_g01 states for the ui-kit tests and the demo: the recording's own states
// (initial state + every step's recorded diffs, as Godot had them), each with
// the game log so far, and the engine context the panels query.

import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { applyStateChanges, applyStrictOps, cloneValue } from '@w40k/engine/core';
import type { EngineContext } from '@w40k/engine/core';
import { engineContextFor, fromBundle } from '@w40k/engine/replay';
import type { ReplaySource, ReplayStep } from '@w40k/engine/replay';
import { parseGodotJson } from '@w40k/engine/state';
import { logEntryFromRecorded } from '../src/log.ts';
import type { LogEntry, State } from '../src/model.ts';

// The 2.0.0 recording the ui-kit's step-indexed checks and snapshots were made from (R1's 2.1.0 re-recording adds the phase-completing actions).
export const CF_G01 = fileURLToPath(new URL('../../engine/test/fixtures/replay-legacy-2.0/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz', import.meta.url));

export interface RecordedPoint {
  step: number;
  stepInfo: ReplayStep;
  state: State;
  log: LogEntry[];
}

let cache: { source: ReplaySource; points: RecordedPoint[] } | null = null;

export function loadSource(path = CF_G01): ReplaySource {
  let bytes: Buffer = readFileSync(path);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes);
  return fromBundle(parseGodotJson(bytes.toString('utf8')) as never, 'cf_g01');
}

/** Every step's recorded state (cloned), with the log of recorded actions up to it. */
export function recordedPoints(): { source: ReplaySource; points: RecordedPoint[] } {
  if (cache !== null) return cache;
  const source = loadSource();
  const state = cloneValue(source.initialState) as State;
  const log: LogEntry[] = [];
  const points: RecordedPoint[] = [];
  source.steps.forEach((s, i) => {
    const before = cloneValue(state) as State;
    for (const b of s.batches ?? []) applyStateChanges(state as never, b.changes);
    if (s.residual && s.residual.length > 0) applyStrictOps(state as never, s.residual);
    if (s.kind === 'action' && s.action) log.push(logEntryFromRecorded(before, { index: s.actionIndex ?? i, battle_round: s.battleRound, phase: s.phase, active_player: s.activePlayer, action: s.action }));
    points.push({ step: i, stepInfo: s, state: cloneValue(state) as State, log: log.slice() });
  });
  cache = { source, points };
  return cache;
}

export function contextFor(source: ReplaySource): EngineContext {
  return engineContextFor(source);
}
