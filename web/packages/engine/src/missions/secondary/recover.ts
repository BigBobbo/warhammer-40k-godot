// The secondary deck RNG of a recorded Godot game at any step.
//
// Godot never saves SecondaryMissionManager._rng (missions §4.3), so a state
// rebuilt from a recording (segment replay, a loaded save) has no
// `secondary_missions.rng`, and a fresh stream from the seed would shuffle
// differently from Godot after the first draw. This rebuilds Godot's stream
// position by following the recording once: Godot's state before each step
// (initial snapshot + recorded writes), and at every step that shuffles —
// entering COMMAND (deck set-up, turn draw with shuffle-backs) and the
// REPLACE_SECONDARY_MISSION / USE_NEW_ORDERS actions — the TS ports of those
// SecondaryMissionManager calls run on a copy of that state with ONE shared
// generator (Godot's single `_rng`). Each step's outcome (decks and hands of
// both players) is checked against Godot's recorded state after the step;
// from the first disagreement on the position is unknown (null).

import { applyStateChanges, applyStrictOps, cloneValue } from '../../core/diff.ts';
import { createContext, PhaseRegistry } from '../../core/registry.ts';
import type { EngineContext, State } from '../../core/registry.ts';
import type { EngineData } from '../../engine/context.ts';
import { Tx } from '../../core/tx.ts';
import { saveRng } from '../../phases/base.ts';
import type { RngState } from '../../phases/state-types.ts';
import type { ReplaySource } from '../../replay/source.ts';
import { GodotRng } from '../../rng/pcg32.ts';
import { SeedSource } from '../../rng/seeds.ts';
import { Phase } from '../../state/schema.ts';
import { drawMissionsToHand, replaceDrawnMission, setupTacticalDeck, useNewOrders } from './deck.ts';
import { onTurnStart } from './events.ts';
import { SmmWork } from './state.ts';

/** ctx.memo key: the deck RNG a state without `secondary_missions.rng` continues (see SmmWork.rng). */
export const SECONDARY_RNG_MEMO_KEY = 'secondary_missions.rng_at_entry';

function decksOf(state: State): string {
  const ps = state.secondary_missions?.player_state ?? {};
  return JSON.stringify(['1', '2'].map((p) => [ps[p]?.deck ?? [], (ps[p]?.active ?? []).map((m: any) => m.id), ps[p]?.discard ?? []]));
}

const timelines = new WeakMap<ReplaySource, Array<RngState | null>>();

/**
 * For every step index k: the deck RNG as Godot had it just BEFORE steps[k]
 * (index steps.length = after the last step); null where it is unknown.
 * `data`: the tables the deck ops read (ctx.data.missionCards).
 */
export function secondaryRngTimeline(source: ReplaySource, deckSeed: number | bigint, data: EngineData): Array<RngState | null> {
  const cached = timelines.get(source);
  if (cached !== undefined) return cached;
  const out: Array<RngState | null> = [];
  const godot = cloneValue(source.initialState);
  let rng: GodotRng | null = new GodotRng(deckSeed);
  const ctx: EngineContext = createContext({ registry: new PhaseRegistry(), seeds: new SeedSource({ testModeSeed: deckSeed }), data });
  for (const step of source.steps) {
    out.push(rng === null ? null : saveRng(rng));
    let trial: State | null = null;
    if (rng !== null) {
      const kind = step.kind === 'phase' && step.phase === Phase.COMMAND ? 'command' : step.kind === 'action' ? String(step.action?.type ?? '') : '';
      if (kind === 'command' || kind === 'REPLACE_SECONDARY_MISSION' || kind === 'USE_NEW_ORDERS') {
        trial = cloneValue(godot);
        trial.secondary_missions = { ...(trial.secondary_missions ?? {}), rng: saveRng(rng) };
        if (kind === 'command') {
          trial.meta.phase = Phase.COMMAND;
          if (step.activePlayer !== undefined) trial.meta.active_player = step.activePlayer;
          if (step.battleRound !== undefined) trial.meta.battle_round = step.battleRound;
        }
        const w = new SmmWork(ctx, trial, new Tx(trial));
        const p = Number(kind === 'command' ? trial.meta.active_player : step.action?.player ?? trial.meta.active_player);
        if (kind === 'command') {
          if (!w.ps(1).initialized) setupTacticalDeck(w, 1);
          if (!w.ps(2).initialized) setupTacticalDeck(w, 2);
          if (w.ps(p).initialized) onTurnStart(w, p);
          if (w.ps(p).initialized && w.ps(p).mode !== 'fixed') drawMissionsToHand(w, p);
        } else if (kind === 'REPLACE_SECONDARY_MISSION') {
          replaceDrawnMission(w, p, Number(step.action?.mission_index ?? -1));
        } else {
          useNewOrders(w, p, Number(step.action?.mission_index ?? -1));
        }
        w.commit();
      }
    }
    for (const b of step.batches ?? []) applyStateChanges(godot, b.changes);
    if (step.residual && step.residual.length > 0) applyStrictOps(godot, step.residual);
    if (trial !== null && rng !== null) {
      rng = decksOf(trial) === decksOf(godot) ? new GodotRng(0n) : null;
      if (rng !== null) {
        const s = trial.secondary_missions.rng as RngState;
        rng = new GodotRng(BigInt(s.seed));
        rng.state = BigInt(s.state);
      }
    }
  }
  out.push(rng === null ? null : saveRng(rng));
  timelines.set(source, out);
  return out;
}

/**
 * Prime a context so a state without `secondary_missions.rng` continues
 * Godot's deck stream as it was just before steps[step] (segment replay:
 * the segment's entry step).
 */
export function primeSecondaryRng(ctx: EngineContext, source: ReplaySource, step: number, deckSeed: number | bigint): void {
  const t = secondaryRngTimeline(source, deckSeed, ctx.data);
  const s = t[Math.max(0, Math.min(step, t.length - 1))];
  if (s !== null && s !== undefined) ctx.memo.set(SECONDARY_RNG_MEMO_KEY, s);
}
