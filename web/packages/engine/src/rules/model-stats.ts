// Model lookup and per-model effective stats (checklist 2.1, rules/model-stats).
// Source: RulesEngine.gd:7503-7676 (_get_model_by_id, resolve_bearer_model,
// resolve_bearer_unit, get_model_display_label, get_model_effective_stats,
// _get_model_effective_bs/ws/save/invuln).
//
// Bearer ids from get_unit_weapons keep Godot's string formats (they appear in
// saves and dice records): "m3" (own model), "<char_unit_id>:<model_id>"
// (attached character), "<hull_model_id>@fd<i>" (Firing Deck loan).
// Godot falls back to GameState.state for a composite id when `board` is
// empty; here the board is always given.

import { gdFormat } from '../compat/format.ts';
import { isValidInt, toInt } from '../compat/strings.ts';
import { get, has, isDict } from '../data/loadout/gd.ts';
import type { Dict } from '../data/loadout/gd.ts';

const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});
const metaOf = (u: Dict): Dict => dictOr(get(u, 'meta', {}));
const profilesOf = (u: Dict): Dict => dictOr(get(metaOf(u), 'model_profiles', {}));

/** GDScript `-> int` return of a numeric Variant (float truncates). */
const asInt = (v: unknown): number => (typeof v === 'number' ? Math.trunc(v) : typeof v === 'boolean' ? (v ? 1 : 0) : (v as number));

/** RulesEngine._get_model_by_id: "@fd<i>" is stripped first (Firing Deck → the hull model); {} if absent. */
export function getModelById(unit: Dict, modelId: string): Dict {
  const fd = modelId.indexOf('@fd');
  if (fd > 0) modelId = modelId.substring(0, fd);
  for (const m of get<Dict[]>(unit, 'models', [])) if (get(m, 'id', '') === modelId) return m;
  return {};
}

/** RulesEngine.resolve_bearer_model: the model dict behind a bearer id ({} if none). */
export function resolveBearerModel(actorUnit: Dict, bearerId: string, board: Dict): Dict {
  const sep = bearerId.indexOf(':');
  if (sep > 0) {
    const owner = dictOr(get(dictOr(get(board, 'units', {})), bearerId.substring(0, sep), {}));
    if (Object.keys(owner).length === 0) return {};
    return getModelById(owner, bearerId.substring(sep + 1));
  }
  return getModelById(actorUnit, bearerId);
}

/** RulesEngine.resolve_bearer_unit: the unit owning a bearer id (the character's own unit for a composite id). */
export function resolveBearerUnit(actorUnit: Dict, bearerId: string, board: Dict): Dict {
  const sep = bearerId.indexOf(':');
  if (sep <= 0) return actorUnit;
  const owner = dictOr(get(dictOr(get(board, 'units', {})), bearerId.substring(0, sep), {}));
  return Object.keys(owner).length > 0 ? owner : actorUnit;
}

/** RulesEngine.get_model_display_label (MA-22): "Label (m3)" for profiled models, else the model id. */
export function getModelDisplayLabel(model: Dict, unit: Dict): unknown {
  const modelId = get<unknown>(model, 'id', '');
  const modelType = get<unknown>(model, 'model_type', '');
  if (modelType === '') return modelId;
  const profiles = profilesOf(unit);
  if (typeof modelType === 'string' && has(profiles, modelType)) {
    const label = get<unknown>(dictOr(profiles[modelType]), 'label', modelType);
    return gdFormat('%s (%s)', [label, modelId]);
  }
  return modelId;
}

/** The model's stats_override dict from its model profile, or null when there is no applicable profile. */
function statsOverride(model: Dict, unit: Dict): Dict | null {
  if (Object.keys(model).length === 0) return null;
  const mt = get<unknown>(model, 'model_type', '');
  if (mt === '' || typeof mt !== 'string') return null;
  const profiles = profilesOf(unit);
  if (!has(profiles, mt)) return null;
  return dictOr(get(dictOr(profiles[mt]), 'stats_override', {}));
}

/** RulesEngine.get_model_effective_stats (MA-27): a copy of meta.stats with the model profile's stats_override merged in. */
export function getModelEffectiveStats(unit: Dict, model: Dict): Dict {
  const base: Dict = { ...dictOr(get(metaOf(unit), 'stats', {})) };
  const ov = statsOverride(model, unit);
  if (ov === null || Object.keys(ov).length === 0) return base;
  for (const k of Object.keys(ov)) base[k] = ov[k];
  return base;
}

/** stats_override[key] if > 0, else `dflt`. */
function overrideOr(model: Dict, unit: Dict, key: string, dflt: unknown): number {
  const ov = statsOverride(model, unit);
  if (ov === null) return asInt(dflt);
  const v = get<unknown>(ov, key, -1);
  return (v as number) > 0 ? asInt(v) : asInt(dflt);
}

/** RulesEngine._get_model_effective_bs (MA-10): stats_override.ballistic_skill, else the profile's `bs` (4). */
export function getModelEffectiveBs(model: Dict, unit: Dict, weaponProfile: Dict): number {
  return overrideOr(model, unit, 'ballistic_skill', get(weaponProfile, 'bs', 4));
}

/** RulesEngine._get_model_effective_ws (MA-11): stats_override.weapon_skill, else the profile's `ws` (4). */
export function getModelEffectiveWs(model: Dict, unit: Dict, weaponProfile: Dict): number {
  return overrideOr(model, unit, 'weapon_skill', get(weaponProfile, 'ws', 4));
}

/** RulesEngine._get_model_effective_save (MA-12): stats_override.save, else `defaultSave`. */
export function getModelEffectiveSave(model: Dict, unit: Dict, defaultSave: number): number {
  return overrideOr(model, unit, 'save', defaultSave);
}

/**
 * RulesEngine._get_model_effective_invuln (MA-12, T-014): stats_override.invuln,
 * else `defaultInvuln` if > 0, else meta.stats.invuln / invulnerable_save
 * (String or float accepted), else `defaultInvuln`.
 */
export function getModelEffectiveInvuln(model: Dict, unit: Dict, defaultInvuln: number): number {
  const ov = statsOverride(model, unit);
  if (ov !== null) {
    const v = get<unknown>(ov, 'invuln', -1);
    if ((v as number) > 0) return asInt(v);
  }
  if (defaultInvuln > 0) return defaultInvuln;
  const stats = dictOr(get(metaOf(unit), 'stats', {}));
  let si = get<unknown>(stats, 'invuln', get(stats, 'invulnerable_save', 0));
  if (typeof si === 'string') si = isValidInt(si) ? toInt(si) : 0;
  else if (typeof si === 'number') si = Math.trunc(si);
  if ((si as number) > 0) return asInt(si);
  return defaultInvuln;
}
