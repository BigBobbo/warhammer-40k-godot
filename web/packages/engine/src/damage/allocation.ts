// 11e save-roll allocation groups and mortal / devastating wounds
// (checklist 2.4, rules/allocation). Port of scripts/rules/Allocation.gd (all,
// statement for statement; core rules 05.03-05.04, 06.02, 24.10).
//
// Pure: nothing here mutates its inputs. `remaining` maps are Godot
// Dictionaries keyed by int model index in insertion order: a JS Map keeps the
// same order (a plain object would sort the integer keys).

import { arrOf, dictOf, gdIntOf, get, truthy } from '../missions/util.ts';
import type { Dict } from '../missions/util.ts';
import { gdFormat } from '../compat/format.ts';

/** One 05.03 allocation group (Godot key order: id, character, model_indices, w, sv, insv, has_wounded). */
export interface AllocGroup {
  id: string;
  character: boolean;
  model_indices: number[];
  w: number;
  sv: number;
  insv: number;
  has_wounded: boolean;
}

export type Remaining = Map<number, number>;

/** One entry of Allocation.apply_save_rolls' `events`. Keys appear in Godot's insertion order per result kind. */
export type AllocEvent = Dict;

export interface SaveRollsOpts {
  /** ±1 dice modifier on the save roll (clamped). */
  save_modifier?: number;
  /** Ability-granted InSv, used when better than the group's own. */
  effect_invuln?: number;
  /** Per inflicting attack: the damage (0 = prevented). Replaces the flat `damage`. */
  damage_provider?: ((roll: number, modelIndex: number) => number) | null;
  /** The defender's casualty order (model indices). */
  preferred_targets?: readonly unknown[];
  /**
   * B-8 fixed (effect_reroll_saves): re-roll a save that fails against the model it is allocated to
   * ('ones': only an unmodified 1). The event keeps the re-rolled value as `roll` and the first as `reroll_from`.
   */
  reroll_saves?: { scope: string; roll: () => number } | null;
}

export interface SaveRollsResult {
  events: AllocEvent[];
  casualties: number;
  models_destroyed: number[];
  damage_total: number;
  remaining: Remaining;
}

export interface MortalResult {
  applied: number;
  lost: number;
  models_destroyed: number[];
  remaining: Remaining;
  events: Dict[];
}

const statsOf = (unit: Dict): Dict => dictOf(get(dictOf(get(unit, 'meta', {})), 'stats', {}));
const unitKeywordsOf = (unit: Dict): unknown[] => arrOf(get(dictOf(get(unit, 'meta', {})), 'keywords', []));
const arrHas = (arr: readonly unknown[], v: unknown): boolean => arr.some((x) => x === v);
/** `int(m.get("wounds", unit_stats.get("wounds", 1)))` */
const maxWoundsOf = (m: Dict, stats: Dict): number => gdIntOf(get(m, 'wounds', get(stats, 'wounds', 1)));
const clampi = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** Allocation.select_mortal_wound_target's CHARACTER test (also CasualtyPreference._is_character_model). */
export function isCharacterAllocModel(unit: Dict, m: Dict): boolean {
  const models = arrOf(get(unit, 'models', []));
  return truthy(get(m, 'is_character', false))
    || arrHas(arrOf(get(m, 'keywords', [])), 'CHARACTER')
    || (arrHas(unitKeywordsOf(unit), 'CHARACTER') && models.length === 1);
}

/**
 * Allocation.build_groups (05.03 step 1): one group per CHARACTER model, one
 * per W|Sv|InSv for the others; dead models and Fight-On-Death models (alive,
 * 0 wounds left, 05.04.05) are in no group.
 */
export function buildGroups(unit: Dict): AllocGroup[] {
  const groups: AllocGroup[] = [];
  const pool = new Map<string, AllocGroup>();
  const stats = statsOf(unit);
  const unitKeywords = unitKeywordsOf(unit);
  const models = arrOf(get(unit, 'models', [])) as Dict[];
  for (let i = 0; i < models.length; i++) {
    const m = dictOf(models[i]);
    if (!truthy(get(m, 'alive', true))) continue;
    const w = maxWoundsOf(m, stats);
    const curW = gdIntOf(get(m, 'current_wounds', w));
    if (curW <= 0) continue;
    const sv = gdIntOf(get(m, 'save', get(stats, 'save', 7)));
    const insv = gdIntOf(get(m, 'invuln', get(stats, 'invuln', 0)));
    let isChar = arrHas(arrOf(get(m, 'keywords', [])), 'CHARACTER') || (arrHas(unitKeywords, 'CHARACTER') && models.length === 1);
    if (truthy(get(m, 'is_character', false))) isChar = true;
    if (isChar) {
      groups.push({ id: `char_${i}`, character: true, model_indices: [i], w, sv, insv, has_wounded: curW < w });
    } else {
      const key = `${w}|${sv}|${insv}`;
      let g = pool.get(key);
      if (g === undefined) {
        g = { id: `grp_${key.replaceAll('|', '_')}`, character: false, model_indices: [], w, sv, insv, has_wounded: false };
        pool.set(key, g);
      }
      g.model_indices.push(i);
      if (curW < w) g.has_wounded = true;
    }
  }
  for (const g of pool.values()) groups.push(g);
  return groups;
}

/** Allocation.validate_order (05.03 step 2 constraints). */
export function validateOrder(groups: readonly AllocGroup[], order: readonly unknown[]): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  const byId = new Map<unknown, AllocGroup>();
  for (const g of groups) byId.set(g.id, g);
  if (order.length !== groups.length) {
    errors.push('order must include every group exactly once');
    return { valid: false, errors };
  }
  for (const gid of order) {
    if (!byId.has(gid)) {
      errors.push(gdFormat("unknown group id '%s'", [gid]));
      return { valid: false, errors };
    }
  }
  const seq = order.map((gid) => byId.get(gid) as AllocGroup);
  for (const g of groups) {
    if (!g.character && g.has_wounded && seq[0].id !== g.id) {
      errors.push('the wounded non-CHARACTER group must be first in the allocation order');
      break;
    }
  }
  let seenCharacter = false;
  for (const g of seq) {
    if (g.character) seenCharacter = true;
    else if (seenCharacter) {
      errors.push('no CHARACTER group may come before a non-CHARACTER group');
      break;
    }
  }
  let seenUnwoundedChar = false;
  for (const g of seq) {
    if (!g.character) continue;
    if (!g.has_wounded) seenUnwoundedChar = true;
    else if (seenUnwoundedChar) {
      errors.push('wounded CHARACTER groups must come before unwounded CHARACTER groups');
      break;
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Allocation.default_order: wounded non-CHARACTER, non-CHARACTER, wounded CHARACTER, CHARACTER. */
export function defaultOrder(groups: readonly AllocGroup[]): string[] {
  const woundedNc: string[] = [];
  const nc: string[] = [];
  const woundedC: string[] = [];
  const c: string[] = [];
  for (const g of groups) {
    if (g.character) (g.has_wounded ? woundedC : c).push(g.id);
    else (g.has_wounded ? woundedNc : nc).push(g.id);
  }
  return [...woundedNc, ...nc, ...woundedC, ...c];
}

/**
 * Allocation.apply_save_rolls (05.04 Inflict Damage): the batch's save rolls,
 * lowest first, against the current group; wounded model first, then the
 * defender's preferred model, then the lowest index. Non-mutating.
 */
export function applySaveRolls(unit: Dict, groups: readonly AllocGroup[], order: readonly string[], saveRolls: readonly number[], ap: number, damage: number, opts: SaveRollsOpts = {}): SaveRollsResult {
  const byId = new Map<string, AllocGroup>();
  for (const g of groups) byId.set(g.id, g);
  const models = arrOf(get(unit, 'models', [])) as Dict[];
  const stats = statsOf(unit);
  const remaining: Remaining = new Map();
  for (const g of groups) {
    for (const i of g.model_indices) {
      const w = maxWoundsOf(dictOf(models[i]), stats);
      remaining.set(i, gdIntOf(get(dictOf(models[i]), 'current_wounds', w)));
    }
  }
  const saveModifier = clampi(gdIntOf(opts.save_modifier ?? 0), -1, 1);
  const effectInvuln = gdIntOf(opts.effect_invuln ?? 0);
  const damageProvider = opts.damage_provider ?? null;
  const preferredTargets = opts.preferred_targets ?? [];

  const sortedRolls = [...saveRolls].sort((a, b) => a - b);
  const events: AllocEvent[] = [];
  const destroyed: number[] = [];
  let damageTotal = 0;
  let groupCursor = 0;
  const rem = (i: number): number => remaining.get(i) ?? 0;

  const rerollSaves = opts.reroll_saves ?? null;
  for (let roll of sortedRolls) {
    while (groupCursor < order.length) {
      const g = byId.get(order[groupCursor]) as AllocGroup;
      if (g.model_indices.some((i) => rem(i) > 0)) break;
      groupCursor++;
    }
    if (groupCursor >= order.length) {
      events.push({ roll, result: 'lost', reason: 'unit destroyed — excess attacks are lost' });
      continue;
    }
    const group = byId.get(order[groupCursor]) as AllocGroup;
    let targetI = -1;
    for (const i of group.model_indices) {
      const w = maxWoundsOf(dictOf(models[i]), stats);
      if (rem(i) > 0 && (remaining.get(i) as number) < w) {
        targetI = i;
        break;
      }
    }
    if (targetI === -1 && preferredTargets.length > 0) {
      for (const p of preferredTargets) {
        const pi = gdIntOf(p);
        if (group.model_indices.includes(pi) && rem(pi) > 0) {
          targetI = pi;
          break;
        }
      }
    }
    if (targetI === -1) {
      for (const i of group.model_indices) {
        if (rem(i) > 0) {
          targetI = i;
          break;
        }
      }
    }
    let insv = group.insv;
    if (effectInvuln > 0 && (insv === 0 || effectInvuln < insv)) insv = effectInvuln;
    const armourNeeded = clampi(group.sv - ap - saveModifier, 2, 7);
    let saveNeeded = armourNeeded;
    let saveIsInvuln = false;
    if (insv > 0) {
      const invulnNeeded = clampi(insv - saveModifier, 2, 7);
      if (invulnNeeded < saveNeeded) {
        saveNeeded = invulnNeeded;
        saveIsInvuln = true;
      }
    }
    const failsSave = (r: number): boolean => {
      if (r === 1) return true;
      const effRoll = r + saveModifier;
      if (insv > 0 && effRoll >= insv) return false;
      return !(effRoll + ap >= group.sv);
    };
    let inflicts = failsSave(roll);
    let rerollFrom = 0;
    if (inflicts && rerollSaves !== null && (rerollSaves.scope !== 'ones' || roll === 1)) {
      rerollFrom = roll;
      roll = rerollSaves.roll();
      inflicts = failsSave(roll);
    }
    const rr = rerollFrom > 0 ? { reroll_from: rerollFrom } : {};
    if (inflicts) {
      let attackDamage = damage;
      if (damageProvider !== null) attackDamage = gdIntOf(damageProvider(roll, targetI));
      if (attackDamage <= 0) {
        events.push({ roll, result: 'prevented', model_index: targetI, group: group.id, needed: saveNeeded, using_invuln: saveIsInvuln, ...rr });
        continue;
      }
      const cur = remaining.get(targetI) as number;
      const dealt = Math.min(attackDamage, cur);
      remaining.set(targetI, cur - attackDamage);
      damageTotal += dealt;
      if ((remaining.get(targetI) as number) <= 0) {
        remaining.set(targetI, 0);
        destroyed.push(targetI);
      }
      events.push({ roll, result: 'damage', model_index: targetI, damage: dealt, destroyed: remaining.get(targetI) === 0, needed: saveNeeded, using_invuln: saveIsInvuln, ...rr });
    } else {
      events.push({ roll, result: 'saved', model_index: targetI, group: group.id, needed: saveNeeded, using_invuln: saveIsInvuln, ...rr });
    }
  }
  return { events, casualties: destroyed.length, models_destroyed: destroyed, damage_total: damageTotal, remaining };
}

/**
 * Allocation.select_mortal_wound_target (06.02): wounded non-CHARACTER, any
 * non-CHARACTER, wounded CHARACTER, any CHARACTER; within the winning class
 * the first alive preferred model of that class. -1 when the unit is destroyed.
 */
export function selectMortalWoundTarget(unit: Dict, remaining: Remaining, preferred: readonly unknown[] = []): number {
  const models = arrOf(get(unit, 'models', [])) as Dict[];
  const stats = statsOf(unit);
  const cand: { [k: string]: number } = { wnc: -1, nc: -1, wc: -1, c: -1 };
  const rem = (i: number): number => remaining.get(i) ?? 0;
  for (let i = 0; i < models.length; i++) {
    if (rem(i) <= 0) continue;
    const m = dictOf(models[i]);
    const w = maxWoundsOf(m, stats);
    const wounded = (remaining.get(i) as number) < w;
    const isChar = isCharacterAllocModel(unit, m);
    if (!isChar && wounded && cand.wnc === -1) cand.wnc = i;
    else if (!isChar && cand.nc === -1) cand.nc = i;
    else if (isChar && wounded && cand.wc === -1) cand.wc = i;
    else if (isChar && cand.c === -1) cand.c = i;
  }
  for (const key of ['wnc', 'nc', 'wc', 'c']) {
    if (cand[key] === -1) continue;
    if (preferred.length === 0) return cand[key];
    for (const p of preferred) {
      const pi = gdIntOf(p);
      // Godot reads remaining[pi] first: a missing key is 0, so the bounds test after it is moot.
      if (rem(pi) <= 0 || pi < 0 || pi >= models.length) continue;
      const pm = dictOf(models[pi]);
      const pw = maxWoundsOf(pm, stats);
      const pWounded = (remaining.get(pi) as number) < pw;
      const pChar = isCharacterAllocModel(unit, pm);
      const pKey = pChar ? (pWounded ? 'wc' : 'c') : (pWounded ? 'wnc' : 'nc');
      if (pKey === key) return pi;
    }
    return cand[key];
  }
  return -1;
}

function aliveRemaining(unit: Dict): Remaining {
  const models = arrOf(get(unit, 'models', [])) as Dict[];
  const stats = statsOf(unit);
  const remaining: Remaining = new Map();
  for (let i = 0; i < models.length; i++) {
    const m = dictOf(models[i]);
    if (truthy(get(m, 'alive', true))) {
      const w = maxWoundsOf(m, stats);
      remaining.set(i, gdIntOf(get(m, 'current_wounds', w)));
    }
  }
  return remaining;
}

/** Allocation.apply_mortal_wounds_11e (06.02): one wound at a time, re-selecting per wound. Non-mutating. */
export function applyMortalWounds11e(unit: Dict, count: number, preferred: readonly unknown[] = []): MortalResult {
  const remaining = aliveRemaining(unit);
  const out: MortalResult = { applied: 0, lost: 0, models_destroyed: [], remaining, events: [] };
  for (let n = 0; n < count; n++) {
    const target = selectMortalWoundTarget(unit, remaining, preferred);
    if (target === -1) {
      out.lost = count - out.applied;
      break;
    }
    remaining.set(target, (remaining.get(target) as number) - 1);
    out.applied += 1;
    out.events.push({ model_index: target, destroyed: (remaining.get(target) as number) <= 0 });
    if ((remaining.get(target) as number) <= 0) {
      remaining.set(target, 0);
      out.models_destroyed.push(target);
    }
  }
  return out;
}

/** Allocation.apply_devastating_wounds_11e (24.10): each crit's D mortal wounds hit at most one model; the excess is lost. */
export function applyDevastatingWounds11e(unit: Dict, critCount: number, damagePerCrit: number, preferred: readonly unknown[] = []): MortalResult {
  const remaining = aliveRemaining(unit);
  const out: MortalResult = { applied: 0, lost: 0, models_destroyed: [], remaining, events: [] };
  for (let c = 0; c < critCount; c++) {
    const target = selectMortalWoundTarget(unit, remaining, preferred);
    if (target === -1) {
      out.lost += damagePerCrit;
      continue;
    }
    const cur = remaining.get(target) as number;
    const dealt = Math.min(damagePerCrit, cur);
    remaining.set(target, cur - dealt);
    out.applied += dealt;
    out.lost += damagePerCrit - dealt;
    out.events.push({ model_index: target, damage: dealt, lost: damagePerCrit - dealt, destroyed: (remaining.get(target) as number) <= 0 });
    if ((remaining.get(target) as number) <= 0) {
      remaining.set(target, 0);
      out.models_destroyed.push(target);
    }
  }
  return out;
}
