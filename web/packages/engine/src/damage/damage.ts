// Damage application (checklist 2.4, rules/damage).
// Ports of RulesEngine.gd:16450-16498 (_apply_damage_to_unit_pool),
// :16664-16697 (model_can_be_allocated, _find_allocation_target_model) and
// :4057-4086 (_materialize_allocation_11e).
//
// Godot mutates the board it is given in place (the models' current_wounds /
// alive) AND returns the same writes as diffs; later steps of the same action
// read the mutated board. These ports do the same on the board passed in (a
// working copy owned by the caller, never the live state), so the RNG draws
// and the diffs come out in Godot's order.
//
// Not ported (10e-only, plan §10.1): _apply_damage_to_unit (dead code),
// apply_save_damage, _apply_damage_per_wound_no_spillover,
// _distribute_fnp_across_wounds, _trim_wound_damages_to_total,
// _apply_damage_to_character_models, _find_character_model_indices,
// _find_attached_character_info, _apply_damage_to_attached_characters
// (RulesEngine.gd:9636-9767, 15622-15682, 16167-16663): every caller is behind
// an `edition < 11` branch or the 10e per-wound overlay summary.

import { arrOf, dictOf, gdIntOf, get, truthy } from '../missions/util.ts';
import type { Dict } from '../missions/util.ts';
import type { Change } from '../core/diff.ts';
import { getModelDisplayLabel } from '../rules/model-stats.ts';
import { gdFormat, str } from '../compat/format.ts';
import type { Remaining } from './allocation.ts';

export type Log = (line: string) => void;

/** A result that collects diffs (Godot's `result.diffs`). */
export interface DiffSink {
  diffs: Change[];
}

/** RulesEngine.model_can_be_allocated: alive and > 0 wounds left (05.04.05 Fight On Death models are not). */
export function modelCanBeAllocated(model: Dict): boolean {
  if (!truthy(get(model, 'alive', true))) return false;
  return gdIntOf(get(model, 'current_wounds', get(model, 'wounds', 1))) > 0;
}

/** RulesEngine._find_allocation_target_model: wounded first, then the preferred order, then the first alive. */
export function findAllocationTargetModel(models: readonly Dict[], preferred: readonly unknown[] = []): number {
  for (let i = 0; i < models.length; i++) {
    const m = dictOf(models[i]);
    if (modelCanBeAllocated(m)) {
      const current = get<any>(m, 'current_wounds', get(m, 'wounds', 1));
      const maxW = get<any>(m, 'wounds', 1);
      if (current < maxW) return i;
    }
  }
  for (const p of preferred) {
    const pi = gdIntOf(p);
    if (pi >= 0 && pi < models.length && modelCanBeAllocated(dictOf(models[pi]))) return pi;
  }
  for (let i = 0; i < models.length; i++) if (modelCanBeAllocated(dictOf(models[i]))) return i;
  return -1;
}

export interface PoolResult extends DiffSink {
  casualties: number;
  damage_applied: number;
}

/**
 * RulesEngine._apply_damage_to_unit_pool: damage that spills from model to
 * model (mortal wounds). MUTATES `models` (current_wounds, alive) as Godot does.
 */
export function applyDamageToUnitPool(targetUnitId: string, totalDamage: number, models: Dict[], board: Dict, preferred: readonly unknown[] = [], log?: Log): PoolResult {
  const result: PoolResult = { diffs: [], casualties: 0, damage_applied: 0 };
  let remainingDamage = totalDamage;
  while (remainingDamage > 0) {
    const idx = findAllocationTargetModel(models, preferred);
    if (idx < 0) break;
    const model = models[idx];
    const currentWounds = get<any>(model, 'current_wounds', get(model, 'wounds', 1));
    const toApply = Math.min(remainingDamage, currentWounds);
    const newWounds = currentWounds - toApply;
    result.diffs.push({ op: 'set', path: gdFormat('units.%s.models.%d.current_wounds', [targetUnitId, idx]), value: newWounds });
    result.damage_applied += toApply;
    remainingDamage -= toApply;
    model.current_wounds = newWounds;
    if (newWounds === 0) {
      result.diffs.push({ op: 'set', path: gdFormat('units.%s.models.%d.alive', [targetUnitId, idx]), value: false });
      result.casualties += 1;
      model.alive = false;
      const poolUnit = dictOf(get(dictOf(get(board, 'units', {})), targetUnitId, {}));
      log?.(gdFormat('RulesEngine: 💀 %s destroyed (devastating wounds)', [str(getModelDisplayLabel(model, poolUnit))]));
    }
  }
  return result;
}

/**
 * RulesEngine._materialize_allocation_11e: an Allocation `remaining` map as
 * set-diffs (current_wounds where changed, then alive=false per destroyed
 * model), written into `targetUnit` too so later steps see the damage.
 */
export function materializeAllocation11e(result: DiffSink, targetUnit: Dict, targetUnitId: string, remaining: Remaining, modelsDestroyed: readonly number[], log?: Log): void {
  const models = arrOf(get(targetUnit, 'models', [])) as Dict[];
  for (const [idx, value] of remaining) {
    const i = gdIntOf(idx);
    if (i < 0 || i >= models.length) continue;
    const model = models[i];
    const w = get<any>(model, 'wounds', 1);
    const cur = get<any>(model, 'current_wounds', w);
    const newWounds = gdIntOf(value);
    if (newWounds === cur) continue;
    model.current_wounds = newWounds;
    result.diffs.push({ op: 'set', path: gdFormat('units.%s.models.%d.current_wounds', [targetUnitId, i]), value: newWounds });
  }
  for (const diRaw of modelsDestroyed) {
    const di = gdIntOf(diRaw);
    if (di < 0 || di >= models.length) continue;
    if (!truthy(get(models[di], 'alive', true))) continue;
    models[di].alive = false;
    result.diffs.push({ op: 'set', path: gdFormat('units.%s.models.%d.alive', [targetUnitId, di]), value: false });
    log?.(gdFormat('RulesEngine: 💀 %s destroyed (11e allocation)', [str(getModelDisplayLabel(models[di], targetUnit))]));
  }
}
