// MoveTypes.gd (32): the move-type registry. A module-level constant replaces
// Godot's lazy static `_registry`; `availableFor` is 09.02's Select Move Type
// step. The two disembark templates are session L's port
// (src/rules/disembark-move.ts), adapted to the MoveType interface here — not
// re-ported. Their dice (combat / emergency hazard rolls) stay with the
// transport chain (item 2.4/2.5) as there.

import type { Change } from '../../core/diff.ts';
import {
  DISEMBARK_MODE_IDS,
  disembarkAfterMovingEffects,
  disembarkEligible,
  disembarkSelectMode,
  emergencyDisembarkAfterMovingEffects,
  emergencyDisembarkEligible,
} from '../disembark-move.ts';
import { AdvanceMove, BaseMoveType, FallBackMove, NormalMove, RemainStationaryMove } from './basic.ts';
import { ChargeMove } from './charge-move.ts';
import { ConsolidationMove, PileInMove } from './fight-moves.ts';
import { IngressMove, SurgeMove } from './arrival-moves.ts';
import type { Dict, Eligibility, ModeSelection, MoveEnv, MoveType } from './common.ts';

/** DisembarkMove.gd via src/rules/disembark-move.ts. Reads env.state (GameState), as Godot's DisembarkMove does. */
export class DisembarkMove extends BaseMoveType {
  readonly id = 'disembark';
  readonly displayName = 'Disembark';
  override eligible(env: MoveEnv, unitId: string, _board: Dict): Eligibility {
    return disembarkEligible(env, unitId);
  }
  override modeIds(): string[] {
    return [...DISEMBARK_MODE_IDS];
  }
  override selectMode(env: MoveEnv, unitId: string, _board: Dict, context: Dict = {}): ModeSelection {
    return disembarkSelectMode(env, unitId, context);
  }
  override afterMovingEffects(_env: MoveEnv, unitId: string, context: Dict): Change[] {
    return disembarkAfterMovingEffects(unitId, context);
  }
}

/** EmergencyDisembarkMove.gd via src/rules/disembark-move.ts. */
export class EmergencyDisembarkMove extends BaseMoveType {
  readonly id = 'emergency_disembark';
  readonly displayName = 'Emergency Disembark';
  override eligible(env: MoveEnv, unitId: string, _board: Dict): Eligibility {
    return emergencyDisembarkEligible(env, unitId);
  }
  override afterMovingEffects(_env: MoveEnv, unitId: string): Change[] {
    return emergencyDisembarkAfterMovingEffects(unitId);
  }
}

const ALL: readonly MoveType[] = [
  new RemainStationaryMove(),
  new NormalMove(),
  new AdvanceMove(),
  new FallBackMove(),
  new IngressMove(),
  new SurgeMove(),
  new DisembarkMove(),
  new EmergencyDisembarkMove(),
  new ChargeMove(),
  new PileInMove(),
  new ConsolidationMove(),
];

const REGISTRY: ReadonlyMap<string, MoveType> = new Map(ALL.map((mt) => [mt.id, mt]));

/** MoveTypes.get_type(id) (null when unknown). */
export function getMoveType(id: string): MoveType | null {
  return REGISTRY.get(id) ?? null;
}

/** MoveTypes.all_ids(), registration order. */
export function allMoveTypeIds(): string[] {
  return [...REGISTRY.keys()];
}

/** MoveTypes.available_for: the Movement-phase move types the unit is eligible for, rulebook order (09.02). */
export function availableMoveTypes(env: MoveEnv, unitId: string, board: Dict): string[] {
  const out: string[] = [];
  for (const id of ['remain_stationary', 'normal', 'advance', 'fall_back']) if (REGISTRY.get(id)!.eligible(env, unitId, board).eligible) out.push(id);
  return out;
}
