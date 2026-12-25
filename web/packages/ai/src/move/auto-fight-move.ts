// Auto Pile In / Auto Consolidate for a human player (FightController.auto_pile_in_movements /
// auto_consolidate_movements, FightController.gd:3643-3697): the SAME solver the AI uses fills the player's
// fight-move draft. Nothing is dispatched: the host loads the positions into the board's draft, and the player
// reviews them and clicks Confirm (or Reset).
//
// Keys are BoardUI's draft keys, which are also the solver's: the unit's own models by array index ("0", "1", ...),
// attached characters' (19.03) as "<charUnitId>:<index>". Models the solver holds in place are left out.
import type { EngineContext, State } from '@w40k/engine/core';
import { createAiContext } from '../context.ts';
import { configLayers, type AiData } from '../data.ts';
import { createAiMemory, type AiLogger, type AiMemory } from '../memory.ts';
import { loadConfigOverrides } from '../params.ts';
import type { AbilityEffectsTable } from '../eval/abilities.ts';
import { computeConsolidateAction } from './consolidate.ts';
import { computePileInAction } from './pile-in.ts';

type Dict = { [key: string]: unknown };

export type FightMoveKind = 'pile_in' | 'consolidate';

export interface AutoFightMoveOptions {
  /** The AI data: its ai_config.json overrides apply to the solver's parameters (AIPlayer._ready). Without it, the defaults. */
  data?: AiData;
  /** An AI memory to read parameters from instead (wins over `data`). */
  mem?: AiMemory;
  abilityEffects?: AbilityEffectsTable;
  /** 12.08 Objective mode: consolidate toward this objective (consolidate_context_11e.objective), not the AI's own pick. */
  forcedObjectiveId?: string;
  log?: AiLogger;
}

const NO_DATA: AiData = { config: {}, profiles: {}, plans: [] } as unknown as AiData;

/**
 * The solver's per-model destinations for `unitId`'s pile-in or consolidation, as board px {x, y}, keyed like the
 * board's draft. `player` is the unit's owner (Godot: unit.owner). Reads a copy of the state (GameState.create_snapshot).
 */
export function autoFightMoveDraft(ctx: EngineContext, state: State, kind: FightMoveKind, unitId: string, player: number, o: AutoFightMoveOptions = {}): { [key: string]: { x: number; y: number } } {
  const snapshot = structuredClone(state) as State;
  let mem = o.mem;
  if (mem === undefined) {
    mem = createAiMemory();
    if (o.data !== undefined) loadConfigOverrides(mem, configLayers(o.data));
  }
  const c = createAiContext({ mem, data: o.data ?? NO_DATA, abilityEffects: o.abilityEffects ?? {}, engine: ctx, state: snapshot, log: o.log });
  const action = kind === 'pile_in'
    ? computePileInAction(c, snapshot as unknown as Dict, unitId, player)
    : computeConsolidateAction(c, snapshot as unknown as Dict, unitId, player, o.forcedObjectiveId ?? '');
  const out: { [key: string]: { x: number; y: number } } = {};
  for (const [key, pos] of Object.entries((action.movements ?? {}) as Dict)) {
    const p = pos as { x?: unknown; y?: unknown };
    out[key] = { x: Number(p.x), y: Number(p.y) };
  }
  return out;
}
