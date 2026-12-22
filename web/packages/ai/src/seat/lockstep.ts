// Shared by both sides of an AI seat (AI4): the engine context the host's game
// and the worker's replica run (same seeds, same seats, same in-action AI), and
// the hash they compare.

import type { EngineContext } from '@w40k/engine/engine';
import type { LoadoutContext } from '@w40k/engine/data';
import type { State } from '@w40k/engine/core';
import { computeExtendedStateHash, computeStateHash } from '@w40k/engine/state';
import type { AiData } from '../data.ts';
import { configLayers } from '../data.ts';
import type { AbilityEffectsTable } from '../eval/abilities.ts';
import { createAiMemory } from '../memory.ts';
import type { AiLogger, AiMemory } from '../memory.ts';
import { loadConfigOverrides } from '../params.ts';
import { setAiSeed } from '../rng.ts';
import { installAi } from '../driver/install.ts';
import type { Dict, RngShare } from './protocol.ts';

/** What either side needs to build a game context: injected, so the seat runs in a browser, a worker or Node. */
export interface SeatEnv {
  /**
   * A fresh engine context for `state` with its SeedSource at `rng` (the engine's
   * createEngineContext / engineContextFor). Seats and deciders are set by the seat.
   */
  ctxFor: (state: State, rng: RngShare | null) => EngineContext;
  aiData: AiData;
  abilityEffects: AbilityEffectsTable;
  loadout: LoadoutContext;
  /** The peer-local effect run before every action on both sides (token loadout stamping). */
  beforeAction?: (state: State) => void;
  log?: AiLogger;
}

/** A seeded AI memory with the data's config overrides (AIPlayer._ready). */
export function seededAiMemory(data: AiData, seed: number): AiMemory {
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  setAiSeed(mem, seed);
  return mem;
}

/**
 * The lockstep context: env.ctxFor + AI seats (ctx.seats: the engine routes an
 * AI seat's windows / in-action choices to the deciders, a human seat's to
 * pending prompts) + the in-action AI deciders over their own memory seeded
 * with `inActionSeed` — the same on the host and in the worker, so fed the same
 * actions in the same order they decide the same.
 */
export function lockstepContext(env: SeatEnv, state: State, rng: RngShare | null, aiSeats: (p: number) => boolean, inActionSeed: number): EngineContext {
  const ctx = env.ctxFor(state, rng);
  ctx.seats = { isAi: aiSeats, networked: false };
  const mem = seededAiMemory(env.aiData, inActionSeed);
  installAi(ctx, { mem, data: env.aiData, abilityEffects: env.abilityEffects, loadout: env.loadout, isAi: aiSeats, log: env.log, force: true });
  return ctx;
}

export function rngOf(ctx: EngineContext): RngShare | null {
  return ctx.seeds.testMode ? ctx.seeds.snapshot() : null;
}

/**
 * The state the two sides compare: the loadout memo fields left out. The
 * engine writes them lazily into hashed state (ensureLoadoutResolved: a cache of
 * a pure function of the unit) from whichever query first needs it — the AI's
 * get_available_actions in the worker, the UI's on the host — so they are not
 * a desync (the same projection as @w40k/net's syncView).
 */
export function syncView(state: Dict): Dict {
  const units = state?.units;
  if (units === null || typeof units !== 'object') return state;
  const out: Dict = {};
  for (const k of Object.keys(units)) {
    const u = units[k];
    if (u === null || typeof u !== 'object' || Array.isArray(u)) {
      out[k] = u;
      continue;
    }
    const { _loadout_version: _v, _loadout_checked: _c, ...rest } = u;
    if (Array.isArray(u.models)) {
      rest.models = u.models.map((m: unknown) => {
        if (m === null || typeof m !== 'object' || Array.isArray(m)) return m;
        const { ranged_loadout: _r, melee_loadout: _m, ...mr } = m as Dict;
        return mr;
      });
    }
    out[k] = rest;
  }
  return { ...state, units: out };
}

/** Godot's state hash and the extended hash, over syncView. */
export function syncHash(state: Dict): string {
  const v = syncView(state);
  return `${computeStateHash(v)}:${computeExtendedStateHash(v)}`;
}
