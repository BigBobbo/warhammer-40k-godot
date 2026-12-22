// Window-decision oracle (AI4): every AI stratagem-window decision a recorded
// Godot AI-vs-AI game made (bundle v2 `ai_window_decisions`, emitted by
// BasePhase._ai_decide_window) is re-asked of the TS decideWindowStratagem
// with the recorded offers / ctx, on Godot's own state (recorded mode) just
// before the action the window opened in (`next_action_index`), and must
// return the same decision.
//
// Approximation (documented, measured): Godot asks inside the action, so a
// window that opens after the action already changed the board (or after an
// earlier window of the same action resolved, e.g. an overwatch that killed
// models) sees a slightly different state than "before the action".

import { applyStateChanges, cloneValue, type EngineContext, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { createAiContext } from '../../src/context.ts';
import { configLayers, type AiData } from '../../src/data.ts';
import { createAiMemory } from '../../src/memory.ts';
import { loadConfigOverrides } from '../../src/params.ts';
import { enginePorts } from '../../src/ports/engine.ts';
import { decideWindowStratagem } from '../../src/reactive/window.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './setup-oracle.ts';
import { engineDataTables } from './engine-data.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = { [k: string]: any };

export interface WindowCheck {
  seq: number;
  windowId: string;
  player: number;
  ok: boolean;
  /** 'match' | 'mismatch' | 'error' */
  kind: string;
  detail: string;
  /** The AI's thinking steps for this decision. */
  steps?: string[];
}

export interface WindowOracleResult { file: string; checks: WindowCheck[]; stopped: string | null }

function canon(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (x !== null && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
}

/** Compare decisions on use / stratagem_id / target_unit_id / context (+ name when Godot set one). */
export function diffDecision(mine: Obj, rec: Obj): string {
  const pick = (d: Obj) => (d.use ? { use: true, stratagem_id: d.stratagem_id, target_unit_id: d.target_unit_id, context: d.context ?? {} } : { use: false });
  const a = canon(pick(mine));
  const b = canon(pick(rec));
  return a === b ? '' : `ts ${a} vs godot ${b}`;
}

export function runWindowOracle(file: string, data: AiData = loadAiData(), log: (m: string) => void = () => {}): WindowOracleResult {
  const b = readBundle(file);
  const source = fromBundle(b, file);
  const engCtx: EngineContext = engineContextFor(source, { data: engineDataTables() as never });
  const state: State = cloneValue(source.initialState);
  const loadout = nodeLoadoutContext();
  const decisions = [...(b.ai_window_decisions ?? [])].sort((x: Obj, y: Obj) => x.seq - y.seq) as Obj[];
  const out: WindowOracleResult = { file, checks: [], stopped: null };
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));

  const ask = (recs: Obj[]): void => {
    for (const rec of recs) {
      const c = createAiContext({ mem, data, abilityEffects: ABILITY_EFFECTS, engine: engCtx, state, log, ports: enginePorts(engCtx, state, loadout) });
      try {
        const mine = decideWindowStratagem(c, Number(rec.player), String(rec.window_id), cloneValue(rec.offers ?? []) as Obj[], cloneValue(rec.ctx ?? {}) as Obj);
        const detail = diffDecision(mine, rec.decision);
        const steps = mem.caches.thinkingSteps.splice(0);
        out.checks.push({ seq: rec.seq, windowId: rec.window_id, player: Number(rec.player), ok: detail === '', kind: detail === '' ? 'match' : 'mismatch', detail, steps });
      } catch (e) {
        out.checks.push({ seq: rec.seq, windowId: rec.window_id, player: Number(rec.player), ok: false, kind: 'error', detail: (e as Error).message });
      }
    }
  };

  // Walk Godot's recorded writes step by step (actions and phase events); a
  // window decision is asked just before the first step whose hash point
  // already counts it (step.aiWindowDecisionsAt), i.e. on the state after
  // every earlier step and before the step that contains the window.
  let next = 0;
  for (const step of source.steps) {
    const at = step.aiWindowDecisionsAt;
    if (at !== undefined) {
      const recs: Obj[] = [];
      while (next < decisions.length && Number(decisions[next].seq) < at) recs.push(decisions[next++]);
      if (recs.length > 0) ask(recs);
    }
    for (const batch of step.batches ?? []) applyStateChanges(state, batch.changes);
  }
  if (next < decisions.length) ask(decisions.slice(next));
  return out;
}
