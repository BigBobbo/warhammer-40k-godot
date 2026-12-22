// ModifierStack (40k/scripts/rules/ModifierStack.gd, ISS-016): typed modifier
// entries; consumers query `net(type)`. The ±1 cap on DICE-ROLL modifiers
// lives here and nowhere else; CHARACTERISTIC modifiers ("bs"/"ws": positive
// worsens 3+ -> 4+) accumulate uncapped. Plus the 11e hit-context collector
// (cover 13.08, plunging fire 22.05, close-quarters 10.06 / engaged targets
// 17.03, [HEAVY] 24.16).
//
// Godot reaches TerrainManager and RulesEngine as optional autoload nodes; a
// missing node changes the result (no TerrainManager -> STEALTH still grants
// cover; no RulesEngine -> no engagement penalties, [HEAVY] needs no
// unengaged check). Here they are `HitContextDeps.terrain` / `.engagement`,
// null standing for "node absent".

import { gdFormat } from '../compat/format.ts';
import { clampi } from '../compat/math.ts';
import { modelDistancePx } from '../geometry/measure.ts';
import { inchesToPx } from '../geometry/bases.ts';
import type { GeomModel } from '../geometry/bases.ts';
import { FLAG_IGNORES_COVER } from '../effects/vocabulary.ts';
import { flagsOf, get, truthy, vInt } from '../effects/variant.ts';
import type { Dict } from '../effects/variant.ts';
import { hasAbility } from './deps.ts';
import type { EngagementDeps } from './deps.ts';

export const DICE_ROLL_TYPES: readonly string[] = Object.freeze(['hit_roll', 'wound_roll', 'save_roll', 'charge_roll', 'advance_roll']);

export interface StackEntry {
  type: string;
  value: number;
  source: string;
}

export class ModifierStack {
  entries: StackEntry[] = [];

  add(type: string, value: number, source: string): void {
    this.entries.push({ type, value, source });
  }

  rawSum(type: string): number {
    let total = 0;
    for (const e of this.entries) if (e.type === type) total += e.value;
    return total;
  }

  /** Dice-roll modifiers are summed then capped at ±1 (Modifying Dice Rolls); characteristic modifiers accumulate. */
  net(type: string): number {
    const total = this.rawSum(type);
    return DICE_ROLL_TYPES.includes(type) ? clampi(total, -1, 1) : total;
  }

  sources(type: string): string[] {
    return this.entries.filter((e) => e.type === type).map((e) => e.source);
  }

  /** "hit_roll+1 (heavy), bs+1 (benefit_of_cover)" */
  describe(): string {
    return this.entries.map((e) => gdFormat('%s%+d (%s)', [e.type, e.value, e.source])).join(', ');
  }
}

/** TerrainManager as collect_hit_context_11e uses it. */
export interface TerrainDeps {
  /** TerrainManager.unit_has_cover_11e(unit, attacker_model) */
  unitHasCover11e(unit: Dict, attackerModel: Dict): boolean;
  /** TerrainManager.plunging_fire_applies(attacker_model, attacker_unit, target_unit); `plungingFireApplies` below is the port. */
  plungingFireApplies(attackerModel: Dict, attackerUnit: Dict, targetUnit: Dict): boolean;
}

export interface HitContextDeps {
  /** AbilityRegistry.from_weapon */
  fromWeapon(profile: Dict): Dict[];
  /** UnitAbilities.unit_has */
  unitHas(unit: Dict, ability: string): boolean;
  /** TerrainManager, or null when Godot has no TerrainManager node. */
  terrain: TerrainDeps | null;
  /** RulesEngine engagement queries, or null when Godot has no RulesEngine node. */
  engagement: Pick<EngagementDeps, 'checkUnitsInEngagementRange' | 'isUnitEngaged' | 'isUnitUnengaged'> | null;
}

/** 13.08 / [IGNORES COVER]: does this attack disregard the benefit of cover? */
export function attackIgnoresCover(attackerUnit: Dict, weaponProfile: Dict, deps: Pick<HitContextDeps, 'fromWeapon'>, opts: Dict = {}): boolean {
  const abilities = deps.fromWeapon(weaponProfile);
  const flags = flagsOf(attackerUnit);
  return (
    truthy(get(opts, 'ignores_cover', false)) ||
    hasAbility(abilities, 'ignores_cover') ||
    truthy(get(flags, FLAG_IGNORES_COVER, false)) ||
    // Codex: Orks (11e) Unpredictable Genius — Lifted (WP-O34): a flag read Godot does inline.
    vInt(get(get(flags, 'ork11e_ug', {}), 'result', 0)) === 5
  );
}

function keywordsOf(unit: Dict): unknown[] {
  return get(get(unit, 'meta', {}), 'keywords', []) as unknown[];
}

/**
 * ModifierStack.collect_hit_context_11e: the 11e ranged hit context of one weapon batch.
 * opts: attacker_models (Array), ignores_cover (bool), per_attack_cover (bool).
 */
export function collectHitContext11e(attackerUnit: Dict, targetUnit: Dict, weaponProfile: Dict, board: Dict, deps: HitContextDeps, opts: Dict = {}): ModifierStack {
  const stack = new ModifierStack();
  const terrain = deps.terrain;
  const abilities = deps.fromWeapon(weaponProfile);

  // Benefit of cover (13.08; STEALTH 24.33 grants it): worsen BS by 1.
  const ignoresCover = attackIgnoresCover(attackerUnit, weaponProfile, deps, opts);
  if (!ignoresCover && !truthy(get(opts, 'per_attack_cover', false))) {
    let hasCover = false;
    if (terrain !== null) {
      let coverAttacker: Dict = {};
      for (const fm of get(opts, 'attacker_models', []) as unknown[]) {
        if (fm !== null && typeof fm === 'object' && !Array.isArray(fm) && truthy(get(fm, 'alive', true))) {
          coverAttacker = fm as Dict;
          break;
        }
      }
      hasCover = terrain.unitHasCover11e(targetUnit, coverAttacker);
    }
    if (!hasCover && truthy(get(flagsOf(targetUnit), 'stratagem_cover', false))) hasCover = true;
    if (!hasCover && terrain === null && deps.unitHas(targetUnit, 'stealth')) hasCover = true;
    if (hasCover) stack.add('bs', 1, 'benefit_of_cover');
  }

  // Plunging fire (22.05): improve BS by 1 when EVERY firing model qualifies.
  if (terrain !== null) {
    const attackerModels = get(opts, 'attacker_models', []) as Dict[];
    if (attackerModels.length > 0) {
      let allQualify = true;
      for (const m of attackerModels) {
        if (!terrain.plungingFireApplies(m, attackerUnit, targetUnit)) {
          allQualify = false;
          break;
        }
      }
      if (allQualify) stack.add('bs', -1, 'plunging_fire');
    }
  }

  // Close-quarters shooting (10.06) + engaged MONSTER/VEHICLE targets (17.03).
  const rules = deps.engagement;
  if (rules !== null) {
    const attackerId = String(get(attackerUnit, 'id', ''));
    const targetId = String(get(targetUnit, 'id', ''));
    const isCq = hasAbility(abilities, 'close_quarters') || hasAbility(abilities, 'pistol');
    const engagedWithTarget = rules.checkUnitsInEngagementRange(attackerUnit, targetUnit, board);
    const atk = keywordsOf(attackerUnit);
    if ((atk.includes('MONSTER') || atk.includes('VEHICLE')) && rules.isUnitEngaged(attackerId, board) && !(isCq && engagedWithTarget)) {
      stack.add('hit_roll', -1, 'close_quarters_monster_vehicle');
    }
    const tgt = keywordsOf(targetUnit);
    if ((tgt.includes('MONSTER') || tgt.includes('VEHICLE')) && rules.isUnitEngaged(targetId, board) && !(isCq && engagedWithTarget)) {
      stack.add('hit_roll', -1, 'engaged_monster_vehicle_target');
    }
  }

  // [HEAVY] (24.16): +1 to the hit roll.
  if (hasAbility(abilities, 'heavy') && heavyApplies11e(attackerUnit, board, rules)) stack.add('hit_roll', 1, 'heavy');
  return stack;
}

/** ModifierStack.heavy_applies_11e: unengaged, not set up this turn, remained stationary or moved <= 3". */
export function heavyApplies11e(unit: Dict, board: Dict, rules: Pick<EngagementDeps, 'isUnitUnengaged'> | null): boolean {
  const flags = flagsOf(unit);
  if (truthy(get(flags, 'set_up_this_turn', false)) || truthy(get(flags, 'arrived_from_reserves', false)) || truthy(get(flags, 'deep_struck', false))) return false;
  let qualifies = false;
  if (truthy(get(flags, 'remained_stationary', false))) qualifies = true;
  else if (Object.hasOwn(flags, 'moved_max_inches')) qualifies = Number(get(flags, 'moved_max_inches', 999.0)) <= 3.0;
  if (!qualifies) return false;
  if (rules !== null) return rules.isUnitUnengaged(String(get(unit, 'id', '')), board);
  return true;
}

/**
 * TerrainManager.plunging_fire_applies (TerrainManager.gd:1425, 22.05): a target
 * model on ground level, and an attacking model 3"+ up or TOWERING within 12".
 */
export function plungingFireApplies(attackerModel: Dict, attackerUnit: Dict, targetUnit: Dict): boolean {
  let targetOnGround = false;
  for (const m of get(targetUnit, 'models', []) as Dict[]) {
    if (truthy(get(m, 'alive', true)) && Number(get(m, 'elevation_inches', 0.0)) <= 0.0) {
      targetOnGround = true;
      break;
    }
  }
  if (!targetOnGround) return false;
  if (Number(get(attackerModel, 'elevation_inches', 0.0)) >= 3.0) return true;
  if (keywordsOf(attackerUnit).includes('TOWERING')) {
    const detPx = inchesToPx(12.0);
    for (const m of get(targetUnit, 'models', []) as Dict[]) {
      if (truthy(get(m, 'alive', true)) && modelDistancePx(attackerModel as GeomModel, m as GeomModel) <= detPx) return true;
    }
  }
  return false;
}
