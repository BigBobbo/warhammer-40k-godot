// The exit harness's roots: the calc live tables the Combat Calc itself built
// (test/fixtures/calc-live-*.json.gz), as engine states at the start of their
// turn, and three options per root.
import type { Action, State } from '@w40k/engine/core';
import type { DeploymentZones, TerrainLayouts } from '@w40k/engine/data';
import { FIXED_DEFECT_IDS } from '@w40k/engine/engine';
import { KeyedSeedSource } from '@w40k/sim';
import type { Choice, Scenario } from '@w40k/sim';
import { calcTableToState } from '../../src/calc-table.ts';
import type { CalcLiveTable } from '../../src/calc-table.ts';
import { describeAction, stateAfter, whereOf } from '../../src/options.ts';
import { legalActions } from './scenario.ts';

export const EXIT_FIXTURES = ['orks-vs-custodes', 'ironhands-vs-wolves'] as const;

/**
 * Tracked roots (a number to watch, not a gate yet): g20-reserves = the g20 Orks vs Custodes
 * recording at R2 · P1 · Movement, mid-phase with 6 Ork units still in reserves (the what-if
 * mid-game e2e's start; the AI's reserves arrival search is ~30% of its play-out time,
 * web/packages/sim/perf/g20-cost.md). Engine replay fixture, path relative to @w40k/engine.
 */
export const TRACKED_ROOTS = {
  'g20-reserves': { bundle: 'test/fixtures/replay/g20_ovc_purge_the_foe_vs_reconnaissance_3_4020.json.gz', point: 'R2 · P1 · MOVEMENT' },
} as const;
export type TrackedRootId = keyof typeof TRACKED_ROOTS;

export interface ExitRoot {
  id: string;
  state: State;
  /** Where the options are taken (after entering the turn), or why they could not be. */
  where: string;
  options: Choice[];
  /** Play-outs enter the phase first (a calc table at its turn start); false: the state is mid-phase (a recording). */
  startPhase: boolean;
  /** A tracked root: its time is reported, not gated. */
  tracked?: boolean;
}

/** Phases the root may step through (with their END_* action) to find a decision. */
const MAX_PHASE_STEPS = 3;

/** A whole decision (not an END_* phase end, nor a BEGIN_* that opens a move the option would leave half-made). */
const isOption = (a: Action): boolean => !/^(END|BEGIN)_/.test(String(a.type));

/**
 * Baseline (no actions) + up to two single-decision options from the legal
 * actions right after the turn starts. When the turn start offers no decision
 * (e.g. the AI seats already settled the Command phase's secondary cards on
 * entry, leaving only END_COMMAND), the root steps through up to
 * MAX_PHASE_STEPS phases with their END_* action and takes the options in the
 * first phase that offers one (the option's actions are then [END_..., x]).
 * When the turn cannot be entered yet (an unported rule) or nothing is found,
 * the extra options are copies of the baseline (still three options x n
 * play-outs, as the exit asks).
 */
/** The game's rules profile on a root (engine/defects.ts): faithful = none (Godot's copied defects), fixed = FIXED_DEFECT_IDS. */
export type RootProfile = 'faithful' | 'fixed';
export function stampProfile(state: State, profile: RootProfile): State {
  const meta = (state.meta ?? {}) as { rules_profile?: unknown };
  if (profile === 'fixed') meta.rules_profile = { fixed: [...FIXED_DEFECT_IDS] };
  else delete meta.rules_profile;
  return state;
}

export function exitRoot(id: string, table: CalcLiveTable, deps: { zones: DeploymentZones; layouts: TerrainLayouts }, scenario: Scenario, seed = 1, profile: RootProfile = 'faithful'): ExitRoot {
  const state = stampProfile(calcTableToState(table, deps).state, profile);
  const options: Choice[] = [{ id: 'policy', label: 'Policy plays', actions: [] }];
  let where = '';
  let legal: Action[] = [];
  const prefix: Action[] = [];
  const legalAt = (s: State): Action[] => legalActions(scenario.createContext(new KeyedSeedSource(seed), s), s);
  const entered = stateAfter(scenario, state, [], seed, { startPhase: true });
  if (!entered.ok) where = `turn start fails: ${entered.error ?? ''}`;
  else {
    let cur = entered.state;
    where = whereOf(cur);
    try {
      let all = legalAt(cur);
      legal = all.filter(isOption);
      for (let k = 0; legal.length === 0 && k < MAX_PHASE_STEPS; k++) {
        const end = all.find((a) => String(a.type).startsWith('END_'));
        if (end === undefined) break;
        const next = stateAfter(scenario, state, [...prefix, end], seed, { startPhase: true });
        if (!next.ok) {
          where += ` (stepping past ${String(end.type)} failed: ${next.error ?? ''})`;
          break;
        }
        prefix.push(end);
        cur = next.state;
        where = `${whereOf(cur)} (after ${prefix.map((a) => String(a.type)).join(', ')})`;
        all = legalAt(cur);
        legal = all.filter(isOption);
      }
    } catch (e) {
      where += ` (no legal actions: ${e instanceof Error ? e.message : String(e)})`;
    }
  }
  for (let k = 0; k < 2; k++) {
    const a = legal[k];
    options.push(a ? { id: `opt${k + 1}`, label: describeAction(a).slice(0, 60), actions: [...prefix, a] } : { id: `opt${k + 1}`, label: `Policy plays (copy ${k + 1}: no option available)`, actions: [] });
  }
  return { id, state, where, options, startPhase: true };
}

/**
 * A tracked root from a recording (bundleStateAt at its timeline point): baseline (the AI plays on),
 * "End movement now" (END_* of the current phase: the rest of the phase is skipped) and one unit
 * remaining stationary (else the first whole decision offered; the phase goes on with the AI). The state
 * is mid-phase: play-outs run without entering the phase (startPhase false).
 */
export function trackedRoot(id: string, rootState: State, point: string, scenario: Scenario, seed = 1, profile: RootProfile = 'faithful'): ExitRoot {
  const state = stampProfile(rootState, profile);
  const legal = legalActions(scenario.createContext(new KeyedSeedSource(seed), state), state);
  const end = legal.find((a) => String(a.type).startsWith('END_'));
  // A whole decision that leaves the phase to the AI: a unit remains stationary (PLACE_* actions need
  // their positions, which the legal list does not carry).
  const whole = legal.filter((a) => isOption(a) && !String(a.type).startsWith('PLACE_'));
  const one = whole.find((a) => String(a.type) === 'REMAIN_STATIONARY') ?? whole[0];
  const options: Choice[] = [{ id: 'policy', label: 'Policy plays', actions: [] }];
  options.push(end ? { id: 'opt1', label: `End ${String(end.type).slice(4).toLowerCase()} now`, actions: [end] } : { id: 'opt1', label: 'Policy plays (copy 1: no phase end)', actions: [] });
  options.push(one ? { id: 'opt2', label: describeAction(one).slice(0, 60), actions: [one] } : { id: 'opt2', label: 'Policy plays (copy 2: no option available)', actions: [] });
  return { id, state, where: `${point}, a recording (tracked: not a gate)`, options, startPhase: false, tracked: true };
}
