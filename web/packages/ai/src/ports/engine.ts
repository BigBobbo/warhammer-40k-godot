// Engine-backed AiContext ports (AI4): enginePorts() = the RulesEngine port
// (AI1's engineRules, src/ports/engine-ports.ts, the one RulesPort
// implementation) + SecondaryMissionManager reads over saved state. Terrain /
// stratagem ports are createAiContext's engine-backed defaults.
//
// The loadout context (resolver + legacy weapon tables) is injected: the engine
// context carries no loadout table yet, and src/ does no file IO (Node callers
// build it with @w40k/engine/replay nodeLoadoutContext()).

import { cloneStructured } from '@w40k/engine/core';
import type { EngineContext, State } from '@w40k/engine/core';
import type { LoadoutContext } from '@w40k/engine/data';
import type { RulesPort, SecondaryPort } from '../context.ts';
import type { Dict } from '../gd.ts';
import { engineRules } from './engine-ports.ts';

export { engineRules };

/** The engine-backed ports this module adds, for createAiContext({ ports }). */
export function enginePorts(engine: EngineContext, state: State, loadout: LoadoutContext): { rules: RulesPort; secondaries: SecondaryPort } {
  return { rules: engineRules(engine, state, loadout), secondaries: stateSecondaries(state) };
}

/**
 * SecondaryMissionManager's read accessors over state.secondary_missions
 * (player_state[p] = {active, deck, discard, initialized, mode, ...}). Pure
 * reads of saved state (Godot returns duplicate(true) copies; so do these).
 */
export function stateSecondaries(state: State): SecondaryPort {
  const ps = (player: number): Dict | null => {
    const v = (state.secondary_missions?.player_state ?? {})[String(player)];
    return v !== null && typeof v === 'object' ? (v as Dict) : null;
  };
  return {
    getActiveMissions: (player) => cloneStructured((ps(player)?.active ?? []) as unknown[]),
    getDeckSize: (player) => ((ps(player)?.deck ?? []) as unknown[]).length,
    isInitialized: (player = 1) => Boolean(ps(player)?.initialized ?? false),
    isFixedMode: (player) => String(ps(player)?.mode ?? 'tactical') === 'fixed',
    getPendingSecondaryScores: (player) => {
      const out: Dict[] = [];
      for (const m of (ps(player)?.active ?? []) as Dict[]) {
        const vp = Math.trunc(Number(m.pending_score_vp ?? 0));
        if (vp > 0) out.push({ mission_id: m.id, mission_name: m.name, vp, held: Boolean(m.score_held ?? false) });
      }
      return out;
    },
  };
}

