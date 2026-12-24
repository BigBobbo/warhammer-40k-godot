// Options as engine actions (.llm/whatif-ui-design.md §3): build an option
// step by step from the scenario's legal actions, each step checked by a real
// dispatch on a copy of the root (an invalid option never reaches a run).

import type { Action, State } from '@w40k/engine/core';
import { phaseName } from '@w40k/engine/state';
import { KeyedSeedSource, runPlayoutState } from '@w40k/sim';
import type { Choice, Scenario } from '@w40k/sim';

export type { Choice };

const SKIP = new Set(['type', 'description', 'player', 'payload', '_log_text']);

/** One line for an action: its own description when the phase gave one, else TYPE key=value. */
export function describeAction(a: Action): string {
  if (typeof a.description === 'string' && a.description !== '') return a.description;
  const parts = Object.keys(a)
    .filter((k) => !SKIP.has(k))
    .sort()
    .map((k) => `${k}=${typeof a[k] === 'object' ? JSON.stringify(a[k]) : String(a[k])}`);
  return [String(a.type), ...parts].join(' ');
}

/** A Movement-phase move's own steps (begin, per-model stages, reset, confirm) of one unit. */
const MOVE_STEP = /^(BEGIN_(NORMAL_MOVE|ADVANCE|FALL_BACK)|STAGE_MODEL_MOVE|RESET_UNIT_MOVE|CONFIRM_UNIT_MOVE)$/;

/**
 * An option's actions as lines a player reads (the game log's way, not the engine's fields): each action's
 * description (the engine's legal-action text, "End Command Phase"); a unit's move (BEGIN … STAGE_MODEL_MOVE … CONFIRM)
 * as one line, the CONFIRM's description ("Battlewagon: normal move 4.0"", board.ts moveActions) or, for a move without
 * one, "<unit>: move (N models)".
 */
export function describeActions(actions: readonly Action[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < actions.length; i++) {
    const a = actions[i];
    const t = String(a.type);
    if (!MOVE_STEP.test(t)) {
      out.push(describeAction(a));
      continue;
    }
    const uid = String(a.actor_unit_id ?? '');
    let j = i, staged = 0, confirm: Action | null = null;
    while (j < actions.length && MOVE_STEP.test(String(actions[j].type)) && String(actions[j].actor_unit_id ?? '') === uid) {
      if (actions[j].type === 'STAGE_MODEL_MOVE') staged++;
      if (actions[j].type === 'CONFIRM_UNIT_MOVE') {
        confirm = actions[j];
        j++;
        break;
      }
      if (j > i && String(actions[j].type).startsWith('BEGIN_')) break;
      j++;
    }
    if (confirm === null) {
      out.push(describeAction(a)); // an unfinished move: as it is
      continue;
    }
    const d = typeof confirm.description === 'string' && confirm.description !== '' ? confirm.description : `${prettyId(uid)}: move (${staged} model${staged === 1 ? '' : 's'})`;
    out.push(d);
    i = j - 1;
  }
  return out;
}

/** "U_BATTLEWAGON_A" -> "Battlewagon A" (a unit id when no name is at hand). */
function prettyId(uid: string): string {
  const w = uid.replace(/^U_/, '').split('_').filter(Boolean).map((x) => x.toLowerCase());
  return w.length ? w.map((x, k) => (k === 0 ? x.charAt(0).toUpperCase() + x.slice(1) : x.length === 1 ? x.toUpperCase() : x)).join(' ') : uid;
}

export interface Replayed {
  ok: boolean;
  state: State;
  /** Why it failed (the rejected action), when !ok. */
  error?: string;
}

/** The state after `actions` from `root`, with the play-out machinery (keyed dice, same as a run with that seed). */
export function stateAfter(scenario: Scenario, root: State, actions: readonly Action[], seed: number, opts: { startPhase?: boolean } = {}): Replayed {
  const choice: Choice = { id: 'draft', actions: actions.slice() };
  const { result, state } = runPlayoutState(scenario, root, choice, seed, 0, undefined, { maxActions: actions.length, startPhase: opts.startPhase });
  const ok = result.stop === 'max_actions' || result.stop === 'game_end' || result.stop === 'horizon';
  return ok ? { ok, state } : { ok, state, error: result.error ?? result.stop };
}

export interface Legal {
  /** Who acts now (scenario.actor or meta.active_player). */
  actor: number;
  actions: Action[];
  /** "R2 · P1 · Movement" */
  where: string;
}

export function whereOf(state: State): string {
  const phase = Number(state.meta?.phase);
  return `R${Number(state.meta?.battle_round ?? 1)} · P${Number(state.meta?.active_player)} · ${phaseName(phase) ?? `phase ${phase}`}`;
}

/** The scenario's legal actions in `state` for whoever must act. */
export function legalIn(scenario: Scenario, state: State, seed: number): Legal {
  const ctx = scenario.createContext(new KeyedSeedSource(seed), structuredClone(state) as State);
  const actor = scenario.actor ? scenario.actor(ctx, state) : Number(state.meta?.active_player);
  const actions = scenario.legalActions ? scenario.legalActions(ctx, state, actor) : [];
  return { actor, actions, where: whereOf(state) };
}

/** A fresh option id: opt1, opt2, ... not in `taken`. */
export function nextOptionId(taken: Iterable<string>): string {
  const t = new Set(taken);
  for (let i = 1; ; i++) if (!t.has(`opt${i}`)) return `opt${i}`;
}

/** The default label of an option: its actions, shortened. */
export function defaultLabel(actions: readonly Action[]): string {
  if (actions.length === 0) return 'Let the AI play';
  const first = describeAction(actions[0]);
  return actions.length === 1 ? first : `${first} (+${actions.length - 1})`;
}

export const BASELINE: Choice = Object.freeze({ id: 'ai', label: 'Let the AI play', actions: [] }) as Choice;
