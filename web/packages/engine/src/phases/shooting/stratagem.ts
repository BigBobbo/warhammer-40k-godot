// USE_STRATAGEM in the Shooting phase (ShootingPhase.gd:8133-8182): the
// generic proactive path (active stratagems with phase "shooting"), mirroring
// CommandPhase._validate_use_stratagem / _process_use_stratagem. Distinct from
// USE_GRENADE_STRATAGEM and USE_REACTIVE_STRATAGEM.
//
// Godot's `get_node_or_null("/root/StratagemManager")` null checks have no
// counterpart: the stratagem module is always present.

import type { Change } from '../../core/diff.ts';
import type { Action, ProcessResult, Validation } from '../../core/registry.ts';
import { str as gdStr } from '../../compat/format.ts';
import { canUseStratagem } from '../../stratagems/validate.ts';
import { useStratagem } from '../../stratagems/use.ts';
import { createResult } from './phase.ts';
import type { ShootingPhase } from './phase.ts';

/** _validate_use_stratagem (ShootingPhase.gd:8140-8160). */
export function validateUseStratagem(sp: ShootingPhase, action: Action): Validation {
  const errors: string[] = [];
  const stratagemId = gdStr(action.stratagem_id ?? '');
  if (stratagemId === '') {
    errors.push('Missing stratagem_id');
    return { valid: false, errors };
  }
  const targetUnitId = gdStr(action.target_unit_id ?? '');
  const currentPlayer = sp.currentPlayer();
  const validation = canUseStratagem(sp.ctx, sp.state, currentPlayer, stratagemId, targetUnitId);
  if (!validation.can_use) {
    errors.push(validation.reason);
    return { valid: false, errors };
  }
  return { valid: true, errors: [] };
}

/**
 * _process_use_stratagem (ShootingPhase.gd:8162-8177). StratagemManager.use_stratagem
 * applies its writes itself (tx 'mid_action') and returns them; the result
 * carries them again as its changes, like Godot (re-applying the same sets).
 */
export function processUseStratagem(sp: ShootingPhase, action: Action): ProcessResult {
  const stratagemId = gdStr(action.stratagem_id ?? '');
  const targetUnitId = gdStr(action.target_unit_id ?? '');
  const currentPlayer = sp.currentPlayer();
  const result = useStratagem(sp.ctx, sp.state, sp.tx, currentPlayer, stratagemId, targetUnitId);
  if (!result.success) return createResult(false, [], gdStr(result.error ?? 'Stratagem use failed'));
  const stratName = gdStr(result.stratagem_name ?? stratagemId);
  sp.debug(`ShootingPhase: Stratagem ${stratName} used (target=${targetUnitId})`);
  return createResult(true, (result.diffs ?? []) as Change[], 'Used ' + stratName);
}
