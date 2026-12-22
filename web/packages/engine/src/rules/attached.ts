// Attached units (19.01-19.05; checklist 2.1, rules/attached). Sources:
// RulesEngine.gd:4263-4356 (attached_unit_target_id, is_attached_character,
// attached_unit_models, attached_unit_component_ids, attached_character_ids,
// _unit_has_alive_model), :11156-11162 (attached_unit_alive_model_count) and
// CharacterAttachmentManager.attached_unit_keywords (:158).
//
// An Attached unit is stored as separate unit dicts linked BOTH ways
// (bodyguard.attachment_data.attached_characters, character.attached_to);
// saves exist with only one side written, so every helper walks both.
// CharacterAttachmentManager read GameState.state; here the board is passed.

import { str as gdStr } from '../compat/format.ts';
import { bool, get, isDict } from '../data/loadout/gd.ts';
import type { Dict } from '../data/loadout/gd.ts';
import { attachedCharacterIds, attachedUnitComponentIds } from '../data/loadout/index.ts';

export { attachedCharacterIds, attachedUnitComponentIds };

// Allocation-free reads (perf, not in Godot): for...in with an own-key filter visits exactly
// Object.keys' keys in the same order (nothing writes the dict during the scan), and the frozen
// EMPTY / EMPTY_ARR defaults stand in for per-call `{}` / `[]` literals that are only read.
const EMPTY: Dict = Object.freeze({}) as Dict;
const EMPTY_ARR: readonly unknown[] = Object.freeze([]);
function hasOwnKey(d: object): boolean {
  for (const k in d) if (Object.prototype.hasOwnProperty.call(d, k)) return true;
  return false;
}
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});
const unitsOf = (board: Dict): Dict => dictOr(get(board, 'units', {}));
const attachedChars = (unit: Dict): unknown[] => get<unknown[]>(dictOr(get(unit, 'attachment_data', {})), 'attached_characters', []);

/** RulesEngine._unit_has_alive_model */
export function unitHasAliveModel(unit: Dict): boolean {
  for (const m of get<readonly unknown[]>(unit, 'models', EMPTY_ARR)) if (bool(get(m, 'alive', true))) return true;
  return false;
}

/**
 * RulesEngine.attached_unit_target_id: the bodyguard heading the Attached unit
 * that `unitId` belongs to (by back-pointer, then by any forward list), if that
 * bodyguard still has a model; else `unitId` itself (19.05).
 */
export function attachedUnitTargetId(unitId: string, board: Dict): string {
  const units = dictOr(get(board, 'units', EMPTY));
  const unit = dictOr(get(units, unitId, EMPTY));
  if (!hasOwnKey(unit)) return unitId;
  const back = get<unknown>(unit, 'attached_to', null);
  if (back !== null && back !== undefined && gdStr(back) !== '' && unitHasAliveModel(dictOr(get(units, gdStr(back), EMPTY)))) return gdStr(back);
  for (const otherId in units) {
    if (!Object.prototype.hasOwnProperty.call(units, otherId) || otherId === unitId) continue;
    // = attachedChars(dictOr(units[otherId])).includes(unitId), without the default {} / [] per unit
    // (perf, not in Godot): a unit with no own attachment_data dict / attached_characters key has [].
    const other = units[otherId];
    if (!isDict(other) || !Object.prototype.hasOwnProperty.call(other, 'attachment_data')) continue;
    const ad = other.attachment_data;
    if (!isDict(ad) || !Object.prototype.hasOwnProperty.call(ad, 'attached_characters')) continue;
    if ((ad.attached_characters as unknown[]).includes(unitId) && unitHasAliveModel(other)) return otherId;
  }
  return unitId;
}

/** RulesEngine.is_attached_character: a CHARACTER attached to a standing bodyguard. */
export function isAttachedCharacter(unitId: string, board: Dict): boolean {
  return attachedUnitTargetId(unitId, board) !== unitId;
}

/**
 * RulesEngine.attached_unit_models: the unit's models plus its attached
 * characters' (forward list only), unless the unit has no alive model (19.05).
 * Returns the board's model dicts (not copies).
 */
export function attachedUnitModels(unitId: string, board: Dict): Dict[] {
  const units = unitsOf(board);
  const unit = dictOr(get(units, unitId, {}));
  const out: Dict[] = [...(get<Dict[]>(unit, 'models', []))];
  if (!unitHasAliveModel(unit)) return out;
  for (const cid of attachedChars(unit)) {
    const cu = dictOr(get(units, gdStr(cid), {}));
    if (Object.keys(cu).length === 0) continue;
    out.push(...get<Dict[]>(cu, 'models', []));
  }
  return out;
}

/** RulesEngine.count_alive_models (on a unit dict). */
function countAlive(unit: Dict): number {
  let n = 0;
  for (const m of get<unknown[]>(unit, 'models', [])) if (bool(get(m, 'alive', true))) n++;
  return n;
}

/** RulesEngine.attached_unit_alive_model_count: alive models of the whole Attached unit `unitId` belongs to. */
export function attachedUnitAliveModelCount(unitId: string, board: Dict): number {
  const head = attachedUnitTargetId(unitId, board);
  const units = unitsOf(board);
  let n = 0;
  for (const gid of attachedUnitComponentIds(head, board)) n += countAlive(dictOr(get(units, gdStr(gid), {})));
  return n;
}

/**
 * CharacterAttachmentManager.attached_unit_keywords(unit_id): the unit's
 * keywords, then its attached characters' (forward list), then — for a
 * character — its bodyguard's; duplicates dropped (first spelling kept).
 */
export function attachedUnitKeywords(unitId: string, board: Dict): unknown[] {
  const units = unitsOf(board);
  const unit = dictOr(get(units, unitId, {}));
  if (Object.keys(unit).length === 0) return [];
  const kwOf = (u: Dict): unknown[] => get<unknown[]>(dictOr(get(u, 'meta', {})), 'keywords', []);
  const out: unknown[] = kwOf(unit).slice();
  for (const cid of attachedChars(unit)) for (const kw of kwOf(dictOr(get(units, gdStr(cid), {})))) if (!out.includes(kw)) out.push(kw);
  const at = get<unknown>(unit, 'attached_to', null);
  const attachedTo = at !== null && at !== undefined ? gdStr(get(unit, 'attached_to', '')) : '';
  if (attachedTo !== '') for (const kw of kwOf(dictOr(get(units, attachedTo, {})))) if (!out.includes(kw)) out.push(kw);
  return out;
}
