// Applying and clearing effects (EffectPrimitives.gd:351-610, 960-1010):
// `effects` are the {type, value?, scope?, keyword?, target_weapon_names?}
// dictionaries of stratagem and ability definitions; persistent ones become
// `units.<id>.flags.<flag>` diffs, instant ones produce nothing.
//
// Godot clears flags IN PLACE (`unit_flags.erase`, port-inventory §5.3 "direct
// writes that must become diffs"). Each clear function here has two forms: the
// Godot one that mutates the passed flags dictionary (same erase order), and a
// `…Changes` one that returns the `remove` diffs instead, for the engine.

import type { Change } from '../core/diff.ts';
import {
  EFFECT_FLAG_MAP,
  FLAG_DEVASTATING_WOUNDS,
  FLAG_IGNORES_COVER,
  FLAG_IMPROVE_AP_MELEE,
  FLAG_IMPROVE_AP_RANGED,
  FLAG_LANCE,
  FLAG_LETHAL_HITS,
  FLAG_PRECISION_MELEE,
  FLAG_PRECISION_RANGED,
  FLAG_SUSTAINED_HITS,
  FLAG_TWIN_LINKED,
  GRANT_KEYWORD,
  GRANT_PRECISION,
  IMPROVE_AP,
  INSTANT_EFFECTS,
  WEAPON_FILTER_SUFFIX,
} from './vocabulary.ts';
import type { FlagDescriptor } from './vocabulary.ts';
import * as V from './vocabulary.ts';
import { arrayHas, get, isEmpty, vInt } from './variant.ts';
import type { Dict } from './variant.ts';

/** A stratagem/ability effect definition. */
export type Effect = Dict;

/** Optional sink for Godot's `print` lines (diagnostics only). */
export type EffectLog = (line: string) => void;

function setDiff(unitId: string, flag: string, value: unknown): Change {
  return { op: 'set', path: `units.${unitId}.flags.${flag}`, value };
}

function lower(v: unknown): string {
  if (typeof v !== 'string') throw new TypeError(`to_lower() on ${typeof v}`);
  return v.toLowerCase();
}

function upper(v: unknown): string {
  if (typeof v !== 'string') throw new TypeError(`to_upper() on ${typeof v}`);
  return v.toUpperCase();
}

/** EffectPrimitives.apply_effects: the diffs that set every persistent effect's flags on a unit. */
export function applyEffects(effects: readonly Effect[], targetUnitId: string, log?: EffectLog): Change[] {
  const diffs: Change[] = [];
  for (const effect of effects) diffs.push(...applySingleEffect(effect, targetUnitId, log));
  return diffs;
}

/** EffectPrimitives._apply_single_effect */
export function applySingleEffect(effect: Effect, targetUnitId: string, log?: EffectLog): Change[] {
  const effectType = get(effect, 'type', '');
  if (arrayHas(INSTANT_EFFECTS, effectType)) return [];
  if (effectType === GRANT_KEYWORD) return applyGrantKeyword(effect, targetUnitId, log);
  if (effectType === GRANT_PRECISION) return applyGrantPrecision(effect, targetUnitId);
  // improve_ap with an explicit melee/ranged scope (Umbral Prosecution): any
  // scope other than "all" that is not "melee" counts as ranged.
  if (effectType === IMPROVE_AP && lower(get(effect, 'scope', 'all')) !== 'all') {
    const apFlag = lower(get(effect, 'scope', 'all')) === 'melee' ? FLAG_IMPROVE_AP_MELEE : FLAG_IMPROVE_AP_RANGED;
    return [setDiff(targetUnitId, apFlag, vInt(get(effect, 'value', 1)))];
  }
  const mapping = typeof effectType === 'string' && Object.hasOwn(EFFECT_FLAG_MAP, effectType) ? EFFECT_FLAG_MAP[effectType] : null;
  if (mapping === null) {
    log?.(`EffectPrimitives: Unknown effect type '${String(effectType)}' — no flags to set`);
    return [];
  }
  if (mapping === 'use_scope') return [];
  const diffs: Change[] = [];
  for (const descriptor of mapping) {
    const flagName = descriptor.flag;
    diffs.push(setDiff(targetUnitId, flagName, resolveFlagValue(descriptor, effect)));
    // MA-29: a weapon filter stored beside the flag.
    const weaponNames = get(effect, 'target_weapon_names', []);
    if (!isEmpty(weaponNames)) {
      diffs.push(setDiff(targetUnitId, flagName + WEAPON_FILTER_SUFFIX, weaponNames));
      log?.(`EffectPrimitives: MA-29 weapon filter for ${flagName}`);
    }
  }
  return diffs;
}

function applyGrantKeyword(effect: Effect, targetUnitId: string, log?: EffectLog): Change[] {
  const keyword = upper(get(effect, 'keyword', ''));
  const scope = lower(get(effect, 'scope', 'all'));
  const flagName = keywordToFlag(keyword, scope);
  if (flagName === '') {
    log?.(`EffectPrimitives: Unknown keyword '${keyword}' for grant_keyword`);
    return [];
  }
  return [setDiff(targetUnitId, flagName, true)];
}

function applyGrantPrecision(effect: Effect, targetUnitId: string): Change[] {
  const scope = lower(get(effect, 'scope', 'all'));
  const diffs: Change[] = [];
  if (scope === 'melee' || scope === 'all') diffs.push(setDiff(targetUnitId, FLAG_PRECISION_MELEE, true));
  if (scope === 'ranged' || scope === 'all') diffs.push(setDiff(targetUnitId, FLAG_PRECISION_RANGED, true));
  return diffs;
}

/** EffectPrimitives._keyword_to_flag: weapon keyword + scope -> unit flag ("" if unknown). */
export function keywordToFlag(keyword: string, scope: string): string {
  switch (keyword) {
    case 'PRECISION':
      if (scope === 'melee') return FLAG_PRECISION_MELEE;
      if (scope === 'ranged') return FLAG_PRECISION_RANGED;
      return FLAG_PRECISION_MELEE; // "all": Godot defaults to melee here
    case 'LETHAL HITS':
    case 'LETHAL_HITS':
      return FLAG_LETHAL_HITS;
    case 'SUSTAINED HITS':
    case 'SUSTAINED_HITS':
      return FLAG_SUSTAINED_HITS;
    case 'DEVASTATING WOUNDS':
    case 'DEVASTATING_WOUNDS':
      return FLAG_DEVASTATING_WOUNDS;
    case 'IGNORES COVER':
    case 'IGNORES_COVER':
      return FLAG_IGNORES_COVER;
    case 'LANCE':
      return FLAG_LANCE;
    case 'TWIN-LINKED':
    case 'TWIN_LINKED':
      return FLAG_TWIN_LINKED;
  }
  return '';
}

/** EffectPrimitives._resolve_flag_value */
function resolveFlagValue(descriptor: FlagDescriptor, effect: Effect): unknown {
  if (descriptor.value_from !== undefined) return get(effect, descriptor.value_from, true);
  return descriptor.value === undefined ? true : descriptor.value;
}

// ── clearing ────────────────────────────────────────────────────────────────

/**
 * The flag keys EffectPrimitives.clear_effects erases from `unitFlags`, in
 * erase order (each key at most once: a second erase of the same key is a
 * no-op in Godot because `has` is false by then).
 */
export function clearedFlagKeys(effects: readonly Effect[], unitFlags: Dict): string[] {
  const present = new Set(Object.keys(unitFlags));
  const out: string[] = [];
  const erase = (k: string): void => {
    if (present.has(k)) {
      present.delete(k);
      out.push(k);
    }
  };
  for (const effect of effects) {
    const effectType = get(effect, 'type', '');
    if (arrayHas(INSTANT_EFFECTS, effectType)) continue;
    if (effectType === GRANT_KEYWORD) {
      const flagName = keywordToFlag(upper(get(effect, 'keyword', '')), lower(get(effect, 'scope', 'all')));
      if (flagName !== '') {
        erase(flagName);
        erase(flagName + WEAPON_FILTER_SUFFIX);
      }
      continue;
    }
    if (effectType === GRANT_PRECISION) {
      const scope = lower(get(effect, 'scope', 'all'));
      if (scope === 'melee' || scope === 'all') {
        erase(FLAG_PRECISION_MELEE);
        erase(FLAG_PRECISION_MELEE + WEAPON_FILTER_SUFFIX);
      }
      if (scope === 'ranged' || scope === 'all') {
        erase(FLAG_PRECISION_RANGED);
        erase(FLAG_PRECISION_RANGED + WEAPON_FILTER_SUFFIX);
      }
      continue;
    }
    const mapping = typeof effectType === 'string' && Object.hasOwn(EFFECT_FLAG_MAP, effectType) ? EFFECT_FLAG_MAP[effectType] : null;
    if (mapping === null || mapping === 'use_scope') continue;
    for (const descriptor of mapping) {
      erase(descriptor.flag);
      erase(descriptor.flag + WEAPON_FILTER_SUFFIX);
    }
  }
  return out;
}

/** EffectPrimitives.clear_effects: erase the effects' flags from `unitFlags` IN PLACE (Godot). Returns the erased keys. */
export function clearEffects(effects: readonly Effect[], _unitId: string, unitFlags: Dict): string[] {
  const keys = clearedFlagKeys(effects, unitFlags);
  for (const k of keys) delete unitFlags[k];
  return keys;
}

/** clear_effects as `remove` diffs on `units.<id>.flags.<flag>` (engine form; `unitFlags` is not changed). */
export function clearEffectsChanges(effects: readonly Effect[], unitId: string, unitFlags: Dict): Change[] {
  return clearedFlagKeys(effects, unitFlags).map((k) => ({ op: 'remove', path: `units.${unitId}.flags.${k}` }));
}

/** EffectPrimitives.get_flag_names_for_effects: every flag the effects would set (first-seen order, no duplicates). */
export function getFlagNamesForEffects(effects: readonly Effect[]): string[] {
  const flags: string[] = [];
  const add = (f: string): void => {
    if (!flags.includes(f)) flags.push(f);
  };
  for (const effect of effects) {
    const effectType = get(effect, 'type', '');
    if (arrayHas(INSTANT_EFFECTS, effectType)) continue;
    if (effectType === GRANT_KEYWORD) {
      const flagName = keywordToFlag(upper(get(effect, 'keyword', '')), lower(get(effect, 'scope', 'all')));
      if (flagName !== '') add(flagName);
      continue;
    }
    if (effectType === GRANT_PRECISION) {
      const scope = lower(get(effect, 'scope', 'all'));
      if (scope === 'melee' || scope === 'all') add(FLAG_PRECISION_MELEE);
      if (scope === 'ranged' || scope === 'all') add(FLAG_PRECISION_RANGED);
      continue;
    }
    const mapping = typeof effectType === 'string' && Object.hasOwn(EFFECT_FLAG_MAP, effectType) ? EFFECT_FLAG_MAP[effectType] : null;
    if (mapping === null || mapping === 'use_scope') continue;
    for (const descriptor of mapping) {
      add(descriptor.flag);
      if (!isEmpty(get(effect, 'target_weapon_names', []))) add(descriptor.flag + WEAPON_FILTER_SUFFIX);
    }
  }
  return flags;
}

/** The keys clear_all_effect_flags erases: every `effect_*` key, in dictionary order. */
export function effectFlagKeys(unitFlags: Dict): string[] {
  return Object.keys(unitFlags).filter((k) => k.startsWith('effect_'));
}

/** EffectPrimitives.clear_all_effect_flags: erase every `effect_*` flag IN PLACE (Godot). Returns the erased keys. */
export function clearAllEffectFlags(unitFlags: Dict): string[] {
  const keys = effectFlagKeys(unitFlags);
  for (const k of keys) delete unitFlags[k];
  return keys;
}

/** clear_all_effect_flags as `remove` diffs (engine form). */
export function clearAllEffectFlagsChanges(unitId: string, unitFlags: Dict): Change[] {
  return effectFlagKeys(unitFlags).map((k) => ({ op: 'remove', path: `units.${unitId}.flags.${k}` }));
}

// ── classification (EffectPrimitives.gd:975-1010) ─────────────────────────────

/** EffectPrimitives.is_instant_effect */
export function isInstantEffect(effectType: string): boolean {
  return arrayHas(INSTANT_EFFECTS, effectType);
}

/** EffectPrimitives.is_persistent_effect */
export function isPersistentEffect(effectType: string): boolean {
  return !isInstantEffect(effectType) && (Object.hasOwn(EFFECT_FLAG_MAP, effectType) || effectType === GRANT_KEYWORD || effectType === GRANT_PRECISION);
}

/** EffectPrimitives.get_all_persistent_flag_names (a fixed list; Godot's own order). */
export function getAllPersistentFlagNames(): string[] {
  return [V.FLAG_INVULN, V.FLAG_COVER, V.FLAG_STEALTH, V.FLAG_FNP, V.FLAG_FNP_PSYCHIC_MORTAL, V.FLAG_PRECISION_MELEE, V.FLAG_PRECISION_RANGED, V.FLAG_LETHAL_HITS, V.FLAG_SUSTAINED_HITS, V.FLAG_DEVASTATING_WOUNDS, V.FLAG_IGNORES_COVER, V.FLAG_LANCE, V.FLAG_TWIN_LINKED, V.FLAG_GRANT_RAPID_FIRE, V.FLAG_GRANT_BLAST, V.FLAG_PLUS_ONE_HIT, V.FLAG_MINUS_ONE_HIT, V.FLAG_PLUS_ONE_WOUND, V.FLAG_MINUS_ONE_WOUND, V.FLAG_REROLL_HITS, V.FLAG_REROLL_WOUNDS, V.FLAG_REROLL_SAVES, V.FLAG_IMPROVE_AP, V.FLAG_IMPROVE_AP_MELEE, V.FLAG_IMPROVE_AP_RANGED, V.FLAG_WORSEN_AP, V.FLAG_PLUS_DAMAGE, V.FLAG_MINUS_DAMAGE, V.FLAG_CRIT_HIT_ON, V.FLAG_CRIT_WOUND_ON, V.FLAG_FALL_BACK_AND_SHOOT, V.FLAG_FALL_BACK_AND_CHARGE, V.FLAG_ADVANCE_AND_CHARGE, V.FLAG_ADVANCE_AND_SHOOT, V.FLAG_REROLL_CHARGE, V.FLAG_FLAT_ADVANCE, V.FLAG_AUTO_ADVANCE_6, V.FLAG_PLUS_ATTACKS, V.FLAG_PLUS_CHARGE, V.FLAG_PLUS_ATTACKS_BELOW_HALF, V.FLAG_PLUS_ATTACKS_VS_PSYKER];
}
