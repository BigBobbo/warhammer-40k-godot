// CommandPhase members (CommandPhase.gd:36-48) in state.phase_state.command,
// same field names, written through diffs (phase_state is outside both hashes).

import type { Change } from '../../core/diff.ts';
import { owned } from '../../core/diff.ts';
import { cloneForState } from '../../core/structured-clone.ts';
import type { Action, State } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import type { EngineContext } from '../../engine/context.ts';
import { GodotRng } from '../../rng/pcg32.ts';
import { COMMAND_DEFAULT } from '../state.generated.ts';
import type { CommandLocal } from '../state.generated.ts';
import { loadRng, payloadRngSeed, saveRng, setLocal } from '../base.ts';

export const SECTION = 'command';

/** phase_state.command with the defaults for any missing field (read-only). */
export function L(state: State): CommandLocal {
  return { ...COMMAND_DEFAULT, ...((state.phase_state?.[SECTION] ?? {}) as Partial<CommandLocal>) };
}

/** Write one member now (Godot assigned the member in place). */
export function setL<K extends keyof CommandLocal>(tx: Tx, field: K, value: CommandLocal[K]): void {
  // Stored as built (owned, perf): the value structuredClone + the applier's copy stored before.
  tx.apply('phase_local', [setLocal(SECTION, field, owned(cloneForState(value)))]);
}

/** The section a fresh CommandPhase node starts with: `_init` builds `_rng = RulesEngine.make_rng()`. */
export function freshSection(ctx: EngineContext): Change {
  return { op: 'set', path: `phase_state.${SECTION}`, value: { ...structuredClone(COMMAND_DEFAULT), _rng: saveRng(ctx.seeds.make()) } };
}

/**
 * The generator a die roll uses: `RNGService.new(payload.rng_seed)` when the
 * action carries one (no counter tick), else the phase's persistent `_rng`
 * (Issue #329). `save()` writes the persistent stream back after the draws.
 */
export interface RollSource {
  rng: GodotRng;
  persistent: boolean;
  save(tx: Tx): void;
}

export function rollSource(ctx: EngineContext, state: State, action: Action | null): RollSource {
  const seed = action === null ? -1 : payloadRngSeed(action);
  if (seed >= 0) return { rng: ctx.seeds.newRng(seed), persistent: false, save: () => {} };
  const saved = L(state)._rng;
  if (saved === null || saved === undefined) throw new Error('command: no persistent _rng in phase_state (phase not entered through the engine)');
  const rng = loadRng(saved);
  return { rng, persistent: true, save: (tx: Tx) => setL(tx, '_rng', saveRng(rng)) };
}
