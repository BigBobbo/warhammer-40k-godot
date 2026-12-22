// Named cf_g01 scenarios for the tests, the demo (scripts/make-demo-states.ts)
// and the e2e screenshots. Every state is the ENGINE's own state at a
// recorded hash point (segment replay of the ported phases, which matches
// Godot's hash there), so the phase-local state the prompts read
// (phase_state.charge, the command-phase queues) is present. The game log is
// the recording's actions up to that point; dice come from re-dispatching the
// recorded dice actions (CHARGE_ROLL, BATTLE_SHOCK_TEST, re-rolls) with the
// recording's RNG counter, so they are the dice Godot rolled.
// movement_window: the same, then END_MOVEMENT dispatched for a HUMAN seat (no
// AI decider), which leaves Godot's movement_phase_end window (Fire Overwatch)
// open for the player to answer.

import { cloneValue, dispatch } from '@w40k/engine/core';
import type { Action, EngineContext } from '@w40k/engine/core';
import { engineContextFor, replaySegments } from '@w40k/engine/replay';
import type { ReplaySource } from '@w40k/engine/replay';
import { SeedSource } from '@w40k/engine/rng';
import { Phase } from '@w40k/engine/state';
import { logEntryFromDispatch } from '../src/log.ts';
import type { LogEntry, State } from '../src/model.ts';
import { loadSource, recordedPoints } from './fixture.ts';

export interface Scenario {
  id: string;
  title: string;
  step: number;
  viewer: number;
  selectedUnitId: string | null;
  state: State;
  log: LogEntry[];
}

const DICE_ACTIONS = new Set(['CHARGE_ROLL', 'USE_COMMAND_REROLL', 'USE_ABILITY_REROLL', 'BATTLE_SHOCK_TEST']);

let cache: { source: ReplaySource; ctx: EngineContext; scenarios: Scenario[]; before: Map<number, State> } | null = null;

/**
 * Re-dispatch the recorded action at `step` from the engine state before it,
 * with the recording's RNG counter: the state after, the DispatchResult, and
 * the context used (the dice are Godot's).
 */
export function redispatch(step: number): { state: State; result: ReturnType<typeof dispatch>; action: Action; ctx: EngineContext } {
  const { source, before } = scenarios() as typeof cache & {};
  const s = before.get(step - 1);
  const next = source.steps[step];
  if (s === undefined || !next?.action) throw new Error(`no engine state before cf_g01 step ${step}`);
  const ctx = engineContextFor(source, { seeds: new SeedSource({ testModeSeed: source.rng?.testModeSeed, counter: source.steps[step - 1].rngCounterAfter ?? 0 }) });
  const state = cloneValue(s) as State;
  return { state, result: dispatch(ctx, state, next.action), action: next.action, ctx };
}

export function scenarios(): { source: ReplaySource; ctx: EngineContext; scenarios: Scenario[]; before: Map<number, State> } {
  if (cache !== null) return cache;
  const source = loadSource();
  const { points } = recordedPoints();
  const caps = new Map<number, State>();
  for (const ph of [Phase.COMMAND, Phase.MOVEMENT, Phase.CHARGE]) {
    replaySegments(source, ph, { assistUnportedEntry: true, atHashPoint: (s, step) => caps.set(step.step, cloneValue(s) as State) });
  }
  // Dice: the recorded dice actions, re-dispatched from the engine state before them at the recorded RNG counter.
  const dice = new Map<number, LogEntry>();
  for (const [k, s] of caps) {
    const next = source.steps[k + 1];
    if (next?.kind !== 'action' || !next.action || !DICE_ACTIONS.has(String(next.action.type))) continue;
    const seeds = new SeedSource({ testModeSeed: source.rng?.testModeSeed, counter: source.steps[k].rngCounterAfter ?? 0 });
    const c = engineContextFor(source, { seeds });
    const st = cloneValue(s) as State;
    const r = dispatch(c, st, next.action);
    const e = logEntryFromDispatch(next.actionIndex ?? k + 1, s, r as never, next.action);
    if (e !== null) dice.set(k + 1, { ...e, text: points[k + 1].log[points[k + 1].log.length - 1]?.text ?? e.text });
  }
  const logAt = (step: number): LogEntry[] => {
    const out: LogEntry[] = [];
    let i = 0;
    for (const p of points.slice(0, step + 1)) {
      if (p.stepInfo.kind !== 'action') continue;
      const rec = p.log[p.log.length - 1];
      out.push(dice.get(p.step) ?? rec);
      i++;
    }
    return out;
  };
  const ctx = engineContextFor(source);
  const mk = (id: string, title: string, step: number, state: State, selectedUnitId: string | null = null, viewer = Number(state.meta?.active_player ?? 1)): Scenario => ({ id, title, step, viewer, selectedUnitId, state, log: logAt(step) });

  const list: Scenario[] = [];
  const need = (step: number): State => {
    const s = caps.get(step);
    if (s === undefined) throw new Error(`no engine state captured at cf_g01 step ${step}`);
    return cloneValue(s) as State;
  };
  list.push(mk('deployment', 'Deployment — Player 1 to deploy (recorded start)', 0, cloneValue(source.initialState) as State, 'U_CUSTODIAN_GUARD_A', 1));
  list.push(mk('command', 'Round 2 Command — battle-shock tests and the secondary card review', 238, need(238), null));
  {
    const s = need(218);
    const human = engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
    const r = dispatch(human, s, { type: 'END_MOVEMENT', player: s.meta.active_player });
    if (!r.success) throw new Error(`END_MOVEMENT at 218: ${r.error}`);
    const pend = (s.phase_state?.base?._window_pending ?? {}) as { player?: number };
    list.push(mk('movement_window', 'End of Movement — Fire Overwatch window (human seat)', 218, s, null, Number(pend.player ?? 1)));
  }
  list.push(mk('charge_reroll', 'Charge roll — Command Re-roll decision', 306, need(306), 'U_CUSTODIAN_GUARD_C'));
  list.push(mk('charge_hi', 'End of Charge — Heroic Intervention offer', 319, need(319), null, 2));
  {
    const fight = points.find((p) => p.step > 321 && Number(p.state.meta?.phase) === Phase.FIGHT && p.stepInfo.kind === 'action');
    if (fight === undefined) throw new Error('no FIGHT step after 321');
    list.push(mk('fight', 'Round 2 Fight — after the charges (recorded state)', fight.step, cloneValue(fight.state) as State, 'U_CUSTODIAN_GUARD_B'));
  }
  cache = { source, ctx, scenarios: list, before: caps };
  return cache;
}
