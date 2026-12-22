// The cf_g01 opening as a script of actions for a Room, and Godot's hashes to
// expect after each. The script is what the engine dispatches when it replays
// the recording (engine mode): every recorded action, plus the phase-ending
// actions Godot never records (END_COMMAND, END_MOVEMENT, ...) that the
// replayer infers. It is captured by wrapping the phase handlers' process().
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { PhaseRegistry } from '@w40k/engine/core';
import type { Action, EngineContext, PhaseHandler, State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, replay } from '@w40k/engine/replay';
import type { ReplayReport, ReplaySource } from '@w40k/engine/replay';
import { applyTokenLoadoutStamping } from '@w40k/engine/replay';

type Dict = { [key: string]: any };

// The 2.0.0 recording the opening script indexes (R1's exporter-2.1.0 re-recording adds the phase-completing actions).
export const BUNDLE_FILE = new URL('../../../engine/test/fixtures/replay-legacy-2.0/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz', import.meta.url);

export interface ScriptEntry {
  action: Dict;
  /** The recorded step it is (undefined: an inferred, unrecorded phase-ending action). */
  step?: number;
}

export interface Opening {
  source: ReplaySource;
  report: ReplayReport;
  script: ScriptEntry[];
}

/** Peer-local UI write both Godot peers make (TokenVisual loadout stamping, port-inventory N17). */
export const localEffect = (s: State): void => void applyTokenLoadoutStamping(s);

const strip = (a: Dict): Dict => {
  const { _replay_diffs: _d, ...rest } = a;
  return JSON.parse(JSON.stringify(rest));
};

function wrapped(ctx: EngineContext, log: Dict[]): EngineContext {
  const handlers: PhaseHandler[] = ctx.registry.phases().map((p) => {
    const h = ctx.registry.get(p)!;
    return { ...h, process: (c, s, a: Action, tx) => { log.push(strip(a as Dict)); return h.process(c, s, a, tx); } } as PhaseHandler;
  });
  ctx.registry = new PhaseRegistry(handlers);
  return ctx;
}

export function loadOpening(): Opening {
  const source = fromBundle(JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(fileURLToPath(BUNDLE_FILE))))), 'cf_g01');
  const log: Dict[] = [];
  const ctx = wrapped(engineContextFor(source), log);
  const report = replay(source, { mode: 'engine', ctx, beforeAction: localEffect });
  const steps = source.steps;
  const actionSteps = steps.map((s, i) => ({ s, i })).filter((x) => x.s.kind === 'action');
  // Match the dispatched actions to the recorded ones, in order (an inferred one matches none).
  const script: ScriptEntry[] = [];
  let r = 0;
  for (const a of log) {
    const rec = actionSteps[r];
    const recA = rec === undefined ? null : strip(rec.s.action as Dict);
    const isRec = recA !== null && Object.keys(recA).every((k) => JSON.stringify(a[k]) === JSON.stringify(recA[k]));
    script.push(isRec ? { action: recA!, step: rec.i } : { action: a });
    if (isRec) r++;
  }
  return { source, report, script };
}

export function freshContext(source: ReplaySource): EngineContext {
  return engineContextFor(source);
}
