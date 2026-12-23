// The cf_g01 opening as a script of actions for a Room, and Godot's hashes to
// expect after each. The script is what the engine dispatches when it replays
// the recording (engine mode): every recorded action, plus the phase-ending
// actions Godot never records (END_COMMAND, END_MOVEMENT, ...) that the
// replayer infers. It is captured by wrapping the phase handlers' process().
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { PhaseRegistry } from '@w40k/engine/core';
import { SeedSource } from '@w40k/engine/rng';
import type { Action, EngineContext, PhaseHandler, State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, replay } from '@w40k/engine/replay';
import type { ReplayReport, ReplaySource } from '@w40k/engine/replay';
import { applyTokenLoadoutStamping } from '@w40k/engine/replay';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
type Dict = { [key: string]: any };

// The 2.0.0 recording the opening script indexes (R1's exporter-2.1.0 re-recording adds the phase-completing actions).
export const BUNDLE_FILE = new URL('../../../engine/test/fixtures/replay-legacy-2.0/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz', import.meta.url);

export interface ScriptEntry {
  action: Dict;
  /** The recorded step it is (undefined: an inferred, unrecorded phase-ending action). */
  step?: number;
  /** meta.battle_round when the engine processed it. */
  round: number;
}

export interface Opening {
  source: ReplaySource;
  report: ReplayReport;
  /** Battle round 1 as the engine replays it (or less, when the replay stops inside it). */
  script: ScriptEntry[];
  /** The script's last action makes the engine enter a phase it has no handler for (no Godot hash point to check after it). */
  lastEntersUnportedPhase: boolean;
}

/** The opening is battle round 1: stable while later rounds' rules are being ported. */
export const OPENING_ROUNDS = 1;

/** Peer-local UI write both Godot peers make (TokenVisual loadout stamping, port-inventory N17). */
export const localEffect = (s: State): void => void applyTokenLoadoutStamping(s);

const strip = (a: Dict): Dict => {
  const { _replay_diffs: _d, ...rest } = a;
  return JSON.parse(JSON.stringify(rest));
};

function wrapped(ctx: EngineContext, log: Array<{ action: Dict; round: number }>): EngineContext {
  const handlers: PhaseHandler[] = ctx.registry.phases().map((p) => {
    const h = ctx.registry.get(p)!;
    return { ...h, process: (c, s, a: Action, tx) => { log.push({ action: strip(a as Dict), round: Number(s.meta?.battle_round ?? 1) }); return h.process(c, s, a, tx); } } as PhaseHandler;
  });
  ctx.registry = new PhaseRegistry(handlers);
  return ctx;
}

/** The opening of a recorded game (default: cf_g01, BUNDLE_FILE). */
export function loadOpening(file: URL = BUNDLE_FILE, name = 'cf_g01'): Opening {
  const source = fromBundle(JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(fileURLToPath(file))))), name);
  const log: Array<{ action: Dict; round: number }> = [];
  const ctx = wrapped(engineContextFor(source), log);
  const report = replay(source, { mode: 'engine', ctx, beforeAction: localEffect });
  const steps = source.steps;
  const actionSteps = steps.map((s, i) => ({ s, i })).filter((x) => x.s.kind === 'action');
  // Match the dispatched actions to the recorded ones, in order (an inferred one matches none).
  const script: ScriptEntry[] = [];
  let r = 0;
  for (const { action: a, round } of log) {
    const rec = actionSteps[r];
    const recA = rec === undefined ? null : strip(rec.s.action as Dict);
    const isRec = recA !== null && Object.keys(recA).every((k) => JSON.stringify(a[k]) === JSON.stringify(recA[k]));
    script.push(isRec ? { action: recA!, step: rec.i, round } : { action: a, round });
    if (isRec) r++;
  }
  // A replay that stopped INSIDE an action (unported rule, refusal) logged that action: drop it.
  const stoppedInAction = report.stop !== null && report.stop !== undefined && report.stop.reason !== 'no_handler';
  if (stoppedInAction && script.length > 0) script.pop();
  const inRounds = script.filter((e) => e.round <= OPENING_ROUNDS);
  const capped = inRounds.length < script.length;
  return { source, report, script: inRounds, lastEntersUnportedPhase: !capped && report.stop?.reason === 'no_handler' };
}

export function freshContext(source: ReplaySource, seeds?: SeedSource): EngineContext {
  return seeds === undefined ? engineContextFor(source) : engineContextFor(source, { seeds });
}

/**
 * Godot's recording position after a room result, to compare the room's hash with
 * steps[at].hashAfter. A recorded action is its own step; the phases it entered are the
 * phase steps after it — except a phase-completing action (exporter 2.1.0
 * records_phase_completions), which is recorded AFTER the phase steps it caused, with
 * their hash. An unrecorded (2.0.0-inferred) action or START_GAME only moves by the
 * phases it entered.
 */
export class GodotCursor {
  at = -1;
  readonly source: ReplaySource;
  constructor(source: ReplaySource) {
    this.source = source;
  }
  advance(step: number | undefined, events: unknown[]): number {
    if (step !== undefined) {
      this.at = step;
      if (this.source.steps[step]?.kind === 'action' && (this.source.steps[step] as { phaseCompleting?: boolean }).phaseCompleting === true) return this.at;
    }
    for (const ev of events as Array<{ type: string }>) {
      if (ev.type !== 'phase_changed') continue;
      this.at += 1;
      if (this.source.steps[this.at]?.kind !== 'phase') throw new Error(`GodotCursor: step ${this.at} should be a phase change (${this.source.steps[this.at]?.kind})`);
    }
    return this.at;
  }
}
