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

import { cloneValue, dispatch, endOfFrame } from '@w40k/engine/core';
import type { Action, EngineContext } from '@w40k/engine/core';
import { engineContextFor, replaySegments } from '@w40k/engine/replay';
import type { ReplaySource } from '@w40k/engine/replay';
import { SeedSource } from '@w40k/engine/rng';
import { Phase } from '@w40k/engine/state';
import { logEntryFromDispatch } from '../src/log.ts';
import { pendingRequests, windowRequest } from '../src/prompt.ts';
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
  for (const ph of [Phase.COMMAND, Phase.MOVEMENT, Phase.SHOOTING, Phase.CHARGE, Phase.SCORING]) {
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
    for (const p of points.slice(0, step + 1)) {
      if (p.stepInfo.kind !== 'action') continue;
      const rec = p.log[p.log.length - 1];
      out.push(dice.get(p.step) ?? rec);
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
  // Scenarios are FOUND by what the engine offers, not pinned to step numbers: a
  // re-recording of cf_g01 (exporter 2.1.0, R1) moves every step.
  const sorted = [...caps.keys()].sort((a, b) => a - b);
  const pending = (k: number): string[] => pendingRequests(ctx, caps.get(k)!).map((r) => r.dialog);
  const first = (what: string, ok: (k: number) => boolean): number => {
    const k = sorted.find(ok);
    if (k === undefined) throw new Error(`cf_g01: no engine state with ${what}`);
    return k;
  };
  const inPhase = (k: number, ph: number): boolean => Number(caps.get(k)!.meta?.phase) === ph;
  {
    const k = first('a battle-shock test pending', (x) => inPhase(x, Phase.COMMAND) && pending(x).includes('BattleShockSequenceDialog'));
    list.push(mk('command', 'Command — battle-shock tests', k, need(k), null));
    const r = first('a secondary card review pending', (x) => inPhase(x, Phase.COMMAND) && pending(x).includes('SecondaryMissionReviewDialog'));
    list.push(mk('secondaries', 'Command — the secondary card review', r, need(r), null));
  }
  {
    // The end of a Movement phase where END_MOVEMENT for a HUMAN seat leaves a window with 2+ targets open.
    const human = engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
    let found: [number, State] | null = null;
    for (const k of sorted) {
      if (!inPhase(k, Phase.MOVEMENT) || source.steps[k + 1]?.kind !== 'phase') continue;
      const st = need(k);
      if (!dispatch(human, st, { type: 'END_MOVEMENT', player: st.meta.active_player }).success) continue;
      const w = windowRequest(st);
      if (w !== null && w.options.length >= 2) {
        found = [k, st];
        break;
      }
    }
    if (found === null) throw new Error('cf_g01: no movement_phase_end window with 2+ targets');
    const pend = (found[1].phase_state?.base?._window_pending ?? {}) as { player?: number };
    list.push(mk('movement_window', 'End of Movement — stratagem window (human seat)', found[0], found[1], null, Number(pend.player ?? 1)));
  }
  {
    // MissionDiscardDialog comes up before END_SCORING (Main asks when End Turn is pressed): the Scoring state before
    // its first recorded action, the turn still open, its frame ended (the host waits there).
    const human = engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
    let open: State | null = null;
    replaySegments(source, Phase.SCORING, {
      assistUnportedEntry: true,
      beforeAction: (st) => {
        if (open !== null || Number(st.meta.phase) !== Phase.SCORING || st.phase_state?.scoring?._turn_ended === true) return;
        const s = cloneValue(st) as State;
        endOfFrame(human, s);
        if (pendingRequests(human, s).some((r) => r.dialog === 'MissionDiscardDialog')) open = s;
      },
    });
    if (open === null) throw new Error('cf_g01: no open Scoring state with the end-of-turn discard');
    // The step label: the first Scoring hash point of the same turn.
    const k = first('a Scoring state', (x) => inPhase(x, Phase.SCORING) && Number(caps.get(x)!.meta.battle_round) === Number((open as State).meta.battle_round) && Number(caps.get(x)!.meta.active_player) === Number((open as State).meta.active_player));
    list.push(mk('scoring', 'End of turn — discard a secondary card', k, open, null));
  }
  {
    // A human shooter with two weapon types after CONFIRM_TARGETS (the weapon-order prompt; then the
    // resolution dock): the first such recorded SHOOT, replayed as the player would (Godot's assignments).
    const human = engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
    const k = first('a two-weapon SHOOT', (x) => {
      const a = source.steps[x + 1]?.action;
      return a?.type === 'SHOOT' && new Set(((a.payload as State)?.assignments ?? []).map((y: State) => y.weapon_id)).size >= 2;
    });
    const st = need(k);
    const shoot = source.steps[k + 1].action as Action & { payload: { assignments: State[] } };
    const who = { player: shoot.player, actor_unit_id: shoot.actor_unit_id };
    for (const a of [{ type: 'SELECT_SHOOTER', ...who }, ...shoot.payload.assignments.map((x) => ({ type: 'ASSIGN_TARGET', ...who, payload: x })), { type: 'CONFIRM_TARGETS', ...who }] as Action[]) {
      const r = dispatch(human, st, a);
      if (!r.success) throw new Error(`shooting scenario: ${a.type}: ${r.error}`);
    }
    list.push(mk('shooting', 'Shooting — weapon order, then the resolution dock (human seat)', k, st, String(shoot.actor_unit_id), Number(shoot.player)));
  }
  {
    // A recorded CHARGE_ROLL the AI answered with a Command Re-roll decision: the state after the roll.
    const k = first('a charge roll awaiting a re-roll decision', (x) => source.steps[x]?.action?.type === 'CHARGE_ROLL' && /COMMAND_REROLL$/.test(String(source.steps[x + 1]?.action?.type)) && pending(x).includes('CommandRerollDialog'));
    list.push(mk('charge_reroll', 'Charge roll — Command Re-roll decision', k, need(k), String(source.steps[k].action?.actor_unit_id ?? '') || null));
  }
  {
    const k = first('a Heroic Intervention offer with 2+ units', (x) => inPhase(x, Phase.CHARGE) && (pendingRequests(ctx, caps.get(x)!).find((r) => r.dialog === 'HeroicInterventionDialog')?.options.length ?? 0) >= 2);
    const hi = pendingRequests(ctx, caps.get(k)!).find((r) => r.dialog === 'HeroicInterventionDialog')!;
    list.push(mk('charge_hi', 'End of Charge — Heroic Intervention offer', k, need(k), null, hi.player));
    // Godot's recorded state at the first fight attack after it, the attacking unit selected.
    const at = points.find((p) => p.step > k && p.stepInfo.action?.type === 'ASSIGN_ATTACKS');
    if (at === undefined) throw new Error('cf_g01: no ASSIGN_ATTACKS after the charge');
    const fight = points[at.step - 1];
    list.push(mk('fight', 'Fight — before an attack (recorded state)', fight.step, cloneValue(fight.state) as State, String(at.stepInfo.action?.unit_id ?? '') || null));
  }
  cache = { source, ctx, scenarios: list, before: caps };
  return cache;
}
