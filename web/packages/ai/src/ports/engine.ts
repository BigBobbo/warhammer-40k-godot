// Engine-backed AiContext ports (AI4): the RulesEngine / StratagemManager
// methods the reactive deciders and the driver call, over the engine's ported
// query APIs (never a copy of a rule). createAiContext keeps its NotPorted
// stubs for anything not listed here; pass `enginePorts(engine, state)` as
// `ports` to use these.

import type { EngineContext, State } from '@w40k/engine/core';
import { buildSnapAssignments11e, createAttackEnv, type AttackEnv } from '@w40k/engine/attack';
import { getWeaponProfile, isTorrentWeapon } from '@w40k/engine/weapons';
import { getUnitWeapons, type LoadoutContext } from '@w40k/engine/data';
import type { RulesPort, SecondaryPort } from '../context.ts';
import { NotPortedError } from '../context.ts';
import type { Dict } from '../gd.ts';

// The loadout context (resolver + legacy weapon tables) is injected: the engine
// context carries no loadout table yet, and src/ does no file IO (Node callers
// build it with @w40k/engine/replay nodeLoadoutContext()).

export function engineRules(engine: EngineContext, state: State, loadout: LoadoutContext): RulesPort {
  let env: AttackEnv | null = null;
  const e = (): AttackEnv => (env ??= createAttackEnv(engine, state, loadout));
  const o = 'O (LoS / targeting / RulesEngine)' as const;
  return {
    getEligibleTargets: () => { throw new NotPortedError(o, 'RulesEngine.get_eligible_targets (AI port wiring: AI1)'); },
    checkTargetVisibility: () => { throw new NotPortedError(o, 'RulesEngine._check_target_visibility (AI port wiring: AI1)'); },
    getUnitWeapons: (unitId, board) => getUnitWeapons(unitId, (board ?? state) as Dict, e().loadout) as Dict,
    getWeaponProfile: (weaponId, board) => getWeaponProfile(weaponId, (board ?? state) as Dict, e().tables) as Dict,
    validateBlastTargeting: () => { throw new NotPortedError(o, 'RulesEngine.validate_blast_targeting (AI port wiring: AI1)'); },
    buildSnapAssignments11e: (shooterId, targetId, board) => buildSnapAssignments11e(e(), String(shooterId), String(targetId), (board ?? state) as Dict),
    isTorrentWeapon: (weaponId, board) => isTorrentWeapon(weaponId, (board ?? state) as Dict, e().tables),
  };
}


/** The engine-backed ports, for createAiContext({ ports }). */
/** The engine-backed ports this module adds (rules with a loadout, state-backed secondaries); terrain / stratagems are context.ts defaults. */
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
    getActiveMissions: (player) => structuredClone((ps(player)?.active ?? []) as unknown[]),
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

