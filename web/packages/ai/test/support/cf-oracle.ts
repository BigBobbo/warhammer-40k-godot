// Charge / fight AI oracle support: walks a recorded Godot AI-vs-AI game
// (replay bundle v2) applying Godot's own recorded writes, so every visitor
// sees exactly the state Godot's AI saw before each action, and builds the
// AiContext the charge / fight deciders run with (engine terrain port for the
// charge terrain penalty, live state = the recorded state).

import { applyStateChanges, cloneValue, type EngineContext, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, type ReplaySource, type ReplayStep } from '@w40k/engine/replay';
import { engineTerrainPort } from '../../src/eval/cf-geometry.ts';
import { createAiContext, type AiContext } from '../../src/context.ts';
import type { AiData } from '../../src/data.ts';
import type { AiMemory } from '../../src/memory.ts';
import { ABILITY_EFFECTS, readBundle } from './setup-oracle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- bundles are untyped JSON
export type Obj = { [k: string]: any };

export interface Visit {
  bundle: Obj;
  source: ReplaySource;
  step: ReplayStep;
  /** Godot's state before the action (do not mutate: clone it for a snapshot). */
  state: State;
  action: Obj;
  index: number;
}

/**
 * Visit every recorded action of `file` with the state before it; stop when the visitor returns false.
 * `after` (optional) sees each action again with the state right after its own batches (before any following phase event).
 */
export function walkBundle(file: string, visit: (v: Visit) => boolean | void, after?: (v: Visit) => void): { bundle: Obj; source: ReplaySource; engine: EngineContext } {
  const bundle = readBundle(file);
  const source = fromBundle(bundle, file);
  const engine = engineContextFor(source);
  const state: State = cloneValue(source.initialState);
  for (const step of source.steps) {
    if (step.kind === 'action') {
      const index = step.actionIndex!;
      const action = bundle.actions[index].action as Obj;
      if (visit({ bundle, source, step, state, action, index }) === false) break;
    }
    for (const b of step.batches ?? []) applyStateChanges(state, b.changes);
    if (after !== undefined && step.kind === 'action') {
      const index = step.actionIndex!;
      after({ bundle, source, step, state, action: bundle.actions[index].action as Obj, index });
    }
  }
  return { bundle, source, engine };
}

/** The AiContext for a decision on `state` (live GameState.state). */
export function cfContext(mem: AiMemory, data: AiData, engine: EngineContext, state: State, log?: (m: string) => void): AiContext {
  return createAiContext({ mem, data, abilityEffects: ABILITY_EFFECTS, engine, state, log, ports: { terrain: engineTerrainPort(engine, state) } });
}

/** JSON with object keys sorted (Godot's JSON.stringify sorts keys: the bundles' dict order is not insertion order). */
export function canon(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (x !== null && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Obj)[k]])) : x));
}

/** Keys Godot adds to an action after the AI hands it over, and keys decide() attaches that the driver consumes. */
const IGNORED = new Set(['timestamp', '_log_text', '_replay_diffs', '_ai_thinking_steps', '_ai_decision_records', '_ai_thinking_context']);

/** Compare a TS decision with the recorded action: same keys (bar IGNORED), equal values (dict order-insensitive, numbers exact). '' when equal. */
export function diffDecision(mine: Obj, recorded: Obj): string {
  const a = JSON.parse(JSON.stringify(mine)) as Obj;
  const b = JSON.parse(JSON.stringify(recorded)) as Obj;
  const ka = Object.keys(a).filter((k) => !IGNORED.has(k)).sort();
  const kb = Object.keys(b).filter((k) => !IGNORED.has(k)).sort();
  if (ka.join(',') !== kb.join(',')) return `keys differ: ts [${ka}] vs godot [${kb}]`;
  for (const k of ka) {
    const x = canon(a[k]);
    const y = canon(b[k]);
    if (x !== y) return `${k}: ts ${x.slice(0, 400)} vs godot ${y.slice(0, 400)}`;
  }
  return '';
}
