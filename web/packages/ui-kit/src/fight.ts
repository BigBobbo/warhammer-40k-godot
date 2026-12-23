// Fight-phase prompts from the STATE (Y4, the game app's player-side e2e): the defender's melee saves
// (FightPhase awaiting_melee_saves, pending_melee_save_data — Godot's WoundAllocationOverlay for melee). A
// hot-seat / online seat gets no result payload and the phase's APPLY_MELEE_SAVES carries no unit or player (the
// board's seat filter gives it to the active player), so the human defender had nothing to click and the fight
// waited forever. ALLOCATE_SAVES is the engine allocation form (FightPhase accepts it for APPLY_MELEE_SAVES).

import type { Action, EngineContext } from '@w40k/engine/core';
import { Phase } from '@w40k/engine/state';
import { engineAccepts } from './forms.ts';
import { unitLabel } from './model.ts';
import type { Dict, State } from './model.ts';
import type { DecisionRequest } from './prompt.ts';

/** The defender's melee saves while the fight waits on them (WoundAllocation, as the shooting saves prompt). */
export function meleeSavesRequest(ctx: EngineContext, state: State): DecisionRequest | null {
  if (Number(state.meta?.phase) !== Phase.FIGHT) return null;
  const f = (state.phase_state?.fight ?? {}) as Dict;
  if (f.awaiting_melee_saves !== true) return null;
  const pending = (f.pending_melee_save_data ?? []) as Dict[];
  if (pending.length === 0) return null;
  const target = String(pending[0].target_unit_id ?? '');
  const defender = Number(state.units?.[target]?.owner ?? 0);
  const a: Action = { type: 'ALLOCATE_SAVES', player: defender, payload: {} };
  if (!engineAccepts(ctx, state, a)) return null;
  const wounds = pending.reduce((n, sd) => n + Number(sd.wounds_to_save ?? sd.wounds ?? 0), 0);
  return {
    key: `melee-saves:${target}`,
    dialog: 'WoundAllocation',
    variant: 'dice',
    player: defender,
    title: `Saves — ${unitLabel(state, target)}`,
    body: `${wounds} wound(s) to save (melee). The engine allocates and rolls.`,
    options: [{ id: 'roll', label: 'Roll saves', tone: 'primary', action: a, highlight: [target] }],
  };
}

/** The Fight phase's state-derived prompts. */
export function fightRequests(ctx: EngineContext, state: State): DecisionRequest[] {
  const s = meleeSavesRequest(ctx, state);
  return s ? [s] : [];
}
