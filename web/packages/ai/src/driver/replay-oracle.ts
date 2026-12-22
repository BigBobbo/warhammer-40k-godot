// AI-driven replay oracle (AI4): a full AI-vs-AI game played by the TS driver
// from a recorded Godot game's initial state must reproduce Godot's whole
// action list (every recorded action, same keys and values, positions as exact
// float32) and its state hash after every action, then the final hash.
// `replay` engine mode with the AI as the decider instead of the recorded
// actions. Pure: the caller passes the parsed bundle and the engine pieces.

import { cloneValue, type DispatchObserver, type EngineContext, type State } from '@w40k/engine/core';
import { fromBundle, stateHash, type ReplaySource } from '@w40k/engine/replay';
import type { LoadoutContext } from '@w40k/engine/data';
import type { AiData } from '../data.ts';
import { configLayers } from '../data.ts';
import type { AbilityEffectsTable } from '../eval/abilities.ts';
import { createAiMemory, type AiMemory } from '../memory.ts';
import { loadConfigOverrides } from '../params.ts';
import { setAiSeed } from '../rng.ts';
import { get, type Dict } from '../gd.ts';
import { AiWindowDecider } from '../reactive/window-decider.ts';
import { AiDriver, type GameResult } from './loop.ts';
import { guardDecider, type SnapshotMode } from './snapshot.ts';

/** Keys Godot adds to an action after the AI hands it over, and AI payloads AIPlayer consumes. */
const NOT_AI_KEYS = new Set(['timestamp', '_log_text', '_replay_diffs', '_ai_thinking_steps', '_ai_decision_records', '_ai_thinking_context']);

function plain(v: unknown): unknown {
  return JSON.parse(JSON.stringify(v));
}

/** JSON with every dictionary's keys sorted: the bundles store actions through Godot's JSON export, which sorts keys. */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) => {
    if (x === null || typeof x !== 'object' || Array.isArray(x)) return x;
    const o = x as Dict;
    const out: Dict = {};
    for (const k of Object.keys(o).sort()) out[k] = o[k];
    return out;
  });
}

/** '' when equal: same keys (minus driver/route keys), equal JSON values. */
export function diffRecordedAction(mine: Dict, recorded: Dict): string {
  const a = plain(mine) as Dict;
  const b = plain(recorded) as Dict;
  const ka = Object.keys(a).filter((k) => !NOT_AI_KEYS.has(k)).sort();
  const kb = Object.keys(b).filter((k) => !NOT_AI_KEYS.has(k)).sort();
  if (ka.join(',') !== kb.join(',')) return `keys differ: ts [${ka}] vs godot [${kb}]`;
  for (const k of ka) {
    const x = canonical(a[k]);
    const y = canonical(b[k]);
    if (x !== y) return `${k}: ts ${x.slice(0, 300)} vs godot ${y.slice(0, 300)}`;
  }
  return '';
}

export interface AiReplayStop {
  /** Recorded action index reached (the next one Godot recorded). */
  index: number;
  phase: number;
  reason: 'action_mismatch' | 'hash_mismatch' | 'extra_action' | 'not_ported' | 'error' | 'ended_early' | 'idle';
  detail: string;
}

export interface AiReplayReport {
  label: string;
  totalActions: number;
  /** Recorded actions reproduced exactly (action + hash). */
  matched: number;
  submitted: number;
  stop: AiReplayStop | null;
  finalHashMatch: boolean | null;
  result: GameResult | null;
  /** 2.1.0 phase-completing actions skipped because the engine has no unrouted action_taken hook. */
  unverifiedPhaseCompleting?: number;
  /** Diagnostics: a copy of the TS state where the run stopped on a hash mismatch. */
  stateAtStop?: State;
}

export interface AiReplayOptions {
  data: AiData;
  abilityEffects: AbilityEffectsTable;
  loadout: LoadoutContext;
  /** Engine context for the source (e.g. @w40k/engine/replay engineContextFor with ctx.data loaded). */
  engineFor: (source: ReplaySource) => EngineContext;
  beforeSubmit?: (state: State) => void;
  log?: (m: string) => void;
  /** Seed delta for negative controls. */
  seedDelta?: number;
  /** Called after recorded action `actionIndex` matched (action + hash): e.g. the engine's recorded-missions stand-in cursor. */
  onActionMatched?: (state: State, actionIndex: number) => void;
  /** Driver snapshot mode (src/driver/snapshot.ts); default the driver's ('view'). */
  snapshotMode?: SnapshotMode;
  /** Test mode: AI decisions (driver + window decider + in-action decider) must not write the live state. */
  writeCheck?: boolean;
}

class Stop extends Error {
  readonly stop: AiReplayStop;
  constructor(stop: AiReplayStop) {
    super(stop.detail);
    this.stop = stop;
  }
}

export function runAiReplay(bundle: Dict, label: string, o: AiReplayOptions): AiReplayReport {
  const source = fromBundle(bundle as never, label);
  const engine = o.engineFor(source);
  const state: State = cloneValue(source.initialState);
  const mem: AiMemory = createAiMemory();
  loadConfigOverrides(mem, configLayers(o.data));
  setAiSeed(mem, Number((bundle.seed as Dict).ai_seed) + (o.seedDelta ?? 0));
  engine.windowDecider = new AiWindowDecider({ mem, data: o.data, abilityEffects: o.abilityEffects, loadout: o.loadout, engine, log: o.log });
  if (o.writeCheck === true) guardDecider(engine.windowDecider, 'window decider', (_w: never, _o: never, st: State) => st);
  const recorded = (bundle.actions as Dict[]) ?? [];
  const report: AiReplayReport = { label, totalActions: recorded.length, matched: 0, submitted: 0, stop: null, finalHashMatch: null, result: null };
  let next = 0;
  /** Compare the TS action and its hash point with Godot's next recorded action. */
  const match = (st: State, action: Dict): void => {
    const rec = recorded[next];
    const phase = Number(st.meta?.phase ?? -1);
    if (rec === undefined) throw new Stop({ index: next, phase, reason: 'extra_action', detail: `TS recorded an action past Godot's ${recorded.length}: ${String(action.type)}` });
    const diff = diffRecordedAction(action, rec.action as Dict);
    if (diff !== '') throw new Stop({ index: next, phase, reason: 'action_mismatch', detail: `#${next} ${String((rec.action as Dict).type)}: ${diff}` });
    const h = stateHash(st);
    if (h !== Number(rec.state_hash_after)) {
      report.stateAtStop = cloneValue(st);
      throw new Stop({ index: next, phase, reason: 'hash_mismatch', detail: `#${next} ${String((rec.action as Dict).type)}: state hash ${h} vs Godot ${String(rec.state_hash_after)}` });
    }
    o.onActionMatched?.(st, next);
    next += 1;
    report.matched = next;
  };
  /** Exporter 2.1.0 (records_phase_completions): the action that completed its phase inside process_action. */
  const isPhaseCompleting = (i: number): boolean => get(recorded[i] ?? {}, 'phase_completing', false) === true;
  const observer: DispatchObserver & { unroutedActionTaken?: (st: State, action: Dict) => void } = {
    // Godot's bundles hash right after action_taken, before the completion cascade.
    actionTaken: (st, action) => {
      // An engine without the unrouted hook cannot show a recorded phase-completing action:
      // skip it (counted) instead of comparing it with the next routed one.
      while (isPhaseCompleting(next)) {
        report.unverifiedPhaseCompleting = (report.unverifiedPhaseCompleting ?? 0) + 1;
        next += 1;
      }
      match(st, action as Dict);
    },
    // Where BasePhase emits action_taken but PhaseManager no longer listens (the action completed
    // its phase): 2.1.0 bundles record it; older ones do not (nothing to compare).
    unroutedActionTaken: (st, action) => {
      if (isPhaseCompleting(next)) match(st, action);
    },
  };
  const driver = new AiDriver({
    engine, state, mem, data: o.data, abilityEffects: o.abilityEffects, loadout: o.loadout, log: o.log, beforeSubmit: o.beforeSubmit, snapshotMode: o.snapshotMode, writeCheck: o.writeCheck,
    observer,
  });
  try {
    driver.start();
    report.result = driver.runGame();
    report.submitted = driver.submitted;
    if (report.result.stopped !== 'game_over') {
      report.stop = { index: next, phase: Number(state.meta?.phase), reason: report.result.stopped === 'idle' ? 'idle' : 'error', detail: `driver stopped: ${report.result.stopped}` };
    } else if (next < recorded.length) {
      report.stop = { index: next, phase: Number(state.meta?.phase), reason: 'ended_early', detail: `game ended after ${next} of ${recorded.length} recorded actions` };
    }
    if (bundle.final_state_hash !== undefined) report.finalHashMatch = stateHash(state) === Number(bundle.final_state_hash);
  } catch (e) {
    if (e instanceof Stop) report.stop = e.stop;
    else {
      const err = e as Error;
      const np = err.name === 'NotPortedError' || err.name === 'AiNotPortedError' || err.name === 'UnportedRuleError';
      report.stop = { index: next, phase: Number(state.meta?.phase), reason: np ? 'not_ported' : 'error', detail: `${err.name}: ${err.message}` };
    }
  }
  return report;
}
