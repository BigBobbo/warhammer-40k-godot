// The exit harness's roots: the calc live tables the Combat Calc itself built
// (test/fixtures/calc-live-*.json.gz), as engine states at the start of their
// turn, and three options per root.
import type { Action, State } from '@w40k/engine/core';
import type { DeploymentZones, TerrainLayouts } from '@w40k/engine/data';
import { KeyedSeedSource } from '@w40k/sim';
import type { Choice, Scenario } from '@w40k/sim';
import { calcTableToState } from '../../src/calc-table.ts';
import type { CalcLiveTable } from '../../src/calc-table.ts';
import { describeAction, stateAfter, whereOf } from '../../src/options.ts';
import { legalActions } from './scenario.ts';

export const EXIT_FIXTURES = ['orks-vs-custodes', 'ironhands-vs-wolves'] as const;

export interface ExitRoot {
  id: string;
  state: State;
  /** Where the options are taken (after entering the turn), or why they could not be. */
  where: string;
  options: Choice[];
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
export function exitRoot(id: string, table: CalcLiveTable, deps: { zones: DeploymentZones; layouts: TerrainLayouts }, scenario: Scenario, seed = 1): ExitRoot {
  const { state } = calcTableToState(table, deps);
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
  return { id, state, where, options };
}
