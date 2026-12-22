// FightPhase.gd:2476-2762 — the fill-ins a fight activation's confirmed attack
// list gets before it is resolved (ports inventory N16: "AI decisions inside
// actions: melee auto-assign"). They run on every activation (AI and human)
// when ASSIGN_ATTACKS / CONFIRM_AND_RESOLVE_ATTACKS confirm the list:
//   _auto_inject_extra_attacks_weapons   T3-3: [EXTRA ATTACKS] weapons swing
//                                        IN ADDITION to the chosen weapon
//   _auto_assign_unassigned_models       MA-LOADOUT: a whole-unit assignment
//                                        gap-filled per model (unambiguous weapon)
//   _auto_assign_group_weapon_for_unit   19.03: an attached component nobody
//                                        assigned swings its best melee weapon
//   _melee_weapons_by_model_index, _best_melee_weapon_id
//
// Pure over the confirmed attack list. The FightPhase-local helpers
// (_fight_group_ids, reachable_melee_target_for: Fight phase port, session Y6)
// and the RulesEngine queries that need the phase's snapshot / loadout context
// are injected (AutoAssignDeps); the pure rules helpers are the engine's.
// log_phase_message -> deps.phaseLog, DebugLogger.info -> deps.debug (kept).

import { gdFormat, str } from '@w40k/engine/compat';
import { averageDiceNotation } from '@w40k/engine/attack';
import { generateWeaponId, weaponDataHasExtraAttacks } from '@w40k/engine/weapons';
import { get, isEmpty, type Dict } from '../gd.ts';

/** One confirmed attack: {attacker, weapon, target, models?} (FightPhase.confirmed_attacks entries). */
export type ConfirmedAttack = Dict;

export interface AutoAssignDeps {
  /** FightPhase.get_unit(unit_id) on the phase's snapshot ({} when missing). */
  getUnit(unitId: string): Dict;
  /** FightPhase._fight_group_ids(unit_id): the Attached unit's component ids ([] for ""). */
  fightGroupIds(unitId: string): string[];
  /** FightPhase.reachable_melee_target_for(component_id, preferred_target_id): "" when none. */
  reachableMeleeTargetFor(componentId: string, preferredTargetId: string): string;
  /** RulesEngine.has_extra_attacks(weapon_id, game_state_snapshot) */
  hasExtraAttacks(weaponId: string): boolean;
  /** RulesEngine.get_eligible_melee_model_indices(unit, game_state_snapshot) */
  eligibleMeleeModelIndices(unit: Dict): number[];
  /** RulesEngine.get_unit_melee_weapons(fighter_id, game_state_snapshot): "m<i>" -> weapon names */
  unitMeleeWeapons(fighterId: string): { [key: string]: unknown[] };
  /** log_phase_message */
  phaseLog(msg: string): void;
  /** DebugLogger.info */
  debug(msg: string): void;
}

/** _melee_weapons_by_model_index: "m3" / "3" keys -> int model index (insertion order kept). */
export function meleeWeaponsByModelIndex(perModel: { [key: string]: unknown[] }): Map<number, unknown[]> {
  const out = new Map<number, unknown[]>();
  for (const key of Object.keys(perModel)) {
    const k = str(key);
    let idx = -1;
    if (k.startsWith('m') && /^[+-]?\d+$/.test(k.substring(1))) idx = Number.parseInt(k.substring(1), 10);
    else if (/^[+-]?\d+$/.test(k)) idx = Number.parseInt(k, 10);
    if (idx >= 0) out.set(idx, perModel[key]);
  }
  return out;
}

/** _best_melee_weapon_id: highest avg attacks x damage x 100 + strength, [EXTRA ATTACKS] skipped. */
export function bestMeleeWeaponId(deps: AutoAssignDeps, unit: Dict, names: readonly unknown[]): string {
  let bestId = '';
  let best = -1.0;
  for (const wname of names) {
    const wid = generateWeaponId(str(wname), 'Melee');
    if (deps.hasExtraAttacks(wid)) continue;
    let profile: Dict = {};
    for (const w of get(get(unit, 'meta', {}), 'weapons', []) as Dict[]) {
      if (str(get(w, 'name', '')) === str(wname)) {
        profile = w;
        break;
      }
    }
    const score = averageDiceNotation(str(get(profile, 'attacks', '1'))) * averageDiceNotation(str(get(profile, 'damage', '1'))) * 100.0
      + averageDiceNotation(str(get(profile, 'strength', '0')));
    if (score > best) {
      best = score;
      bestId = wid;
    }
  }
  return bestId;
}

/** _auto_inject_extra_attacks_for_unit */
function autoInjectExtraAttacksForUnit(deps: AutoAssignDeps, confirmed: ConfirmedAttack[], activeFighterId: string, fighterId: string): void {
  const unit = deps.getUnit(fighterId);
  if (isEmpty(unit)) return;
  const ea: Dict[] = [];
  for (const w of get(get(unit, 'meta', {}), 'weapons', []) as Dict[]) {
    if (str(get(w, 'type', '')).toLowerCase() === 'melee' && weaponDataHasExtraAttacks(w)) ea.push(w);
  }
  if (ea.length === 0) return;
  const assigned = new Set<string>();
  for (const a of confirmed) {
    if (str(get(a, 'attacker', activeFighterId)) !== fighterId) continue;
    assigned.add(str(get(a, 'weapon', '')));
  }
  let target = '';
  for (const a of confirmed) {
    if (str(get(a, 'attacker', activeFighterId)) === fighterId && str(get(a, 'target', '')) !== '') {
      target = str(get(a, 'target', ''));
      break;
    }
  }
  if (target === '' && confirmed.length > 0) target = str(get(confirmed[0], 'target', ''));
  if (target !== '') {
    const eaTarget = deps.reachableMeleeTargetFor(fighterId, target);
    if (eaTarget !== target) {
      deps.phaseLog(gdFormat('[19.03] %s is not engaged with %s — its Extra Attacks swing at %s', [fighterId, target, eaTarget !== '' ? eaTarget : 'nothing']));
    }
    target = eaTarget;
  }
  for (const w of ea) {
    const name = get(w, 'name', 'Unknown');
    const wid = generateWeaponId(str(name), str(get(w, 'type', '')));
    if (assigned.has(wid)) {
      deps.debug(gdFormat("[FightPhase] T3-3: Extra Attacks weapon '%s' already assigned, skipping", [name]));
      continue;
    }
    if (target === '') {
      deps.debug(gdFormat("[FightPhase] T3-3: No target available for Extra Attacks weapon '%s'", [name]));
      continue;
    }
    confirmed.push({ attacker: fighterId, weapon: wid, target });
    deps.debug(gdFormat("[FightPhase] T3-3: Auto-injected Extra Attacks weapon '%s' → '%s'", [name, target]));
  }
  deps.phaseLog(`T3-3: Extra Attacks weapons auto-included for ${fighterId}`);
}

/** _auto_inject_extra_attacks_weapons: for every component of the activated Attached unit. Mutates `confirmed`. */
export function autoInjectExtraAttacksWeapons(deps: AutoAssignDeps, confirmed: ConfirmedAttack[], activeFighterId: string): void {
  if (activeFighterId === '') return;
  for (const member of deps.fightGroupIds(activeFighterId)) autoInjectExtraAttacksForUnit(deps, confirmed, activeFighterId, member);
}

/** _auto_assign_group_weapon_for_unit (19.03) */
function autoAssignGroupWeaponForUnit(deps: AutoAssignDeps, confirmed: ConfirmedAttack[], fighterId: string, targetId: string): void {
  const unit = deps.getUnit(fighterId);
  if (isEmpty(unit)) return;
  const eligible = deps.eligibleMeleeModelIndices(unit);
  if (eligible.length === 0) {
    deps.phaseLog(`[19.03] ${fighterId} (part of the Attached unit) has no model eligible to fight — no attacks from it`);
    return;
  }
  const byIndex = meleeWeaponsByModelIndex(deps.unitMeleeWeapons(fighterId));
  const byWeapon = new Map<string, string[]>();
  for (const idx of eligible) {
    if (!byIndex.has(idx)) continue;
    const wid = bestMeleeWeaponId(deps, unit, byIndex.get(idx)!);
    if (wid === '') continue;
    if (!byWeapon.has(wid)) byWeapon.set(wid, []);
    byWeapon.get(wid)!.push(String(idx));
  }
  for (const [wid, models] of byWeapon) {
    confirmed.push({ attacker: fighterId, weapon: wid, target: targetId, models });
    deps.phaseLog(gdFormat('[19.03] %s fights with the Attached unit: %s for %d model(s) → %s', [
      str(get(get(deps.getUnit(fighterId), 'meta', {}), 'name', fighterId)), wid, models.length, targetId]));
    deps.debug(gdFormat("[FightPhase] 19.03: attached component '%s' auto-assigned '%s' for models %s → %s", [fighterId, wid, models, targetId]));
  }
}

/** _auto_assign_unassigned_models_for_unit (MA-LOADOUT gap fill) */
function autoAssignUnassignedModelsForUnit(deps: AutoAssignDeps, confirmed: ConfirmedAttack[], activeFighterId: string, fighterId: string): void {
  const unit = deps.getUnit(fighterId);
  if (isEmpty(unit)) return;
  const regular: ConfirmedAttack[] = [];
  for (const a of confirmed) {
    if (str(get(a, 'attacker', activeFighterId)) !== fighterId) continue;
    if (deps.hasExtraAttacks(str(get(a, 'weapon', '')))) continue;
    if (!isEmpty(get(a, 'models', []))) return;
    regular.push(a);
  }
  let target = '';
  for (const a of regular) {
    if (str(get(a, 'target', '')) !== '') {
      target = str(get(a, 'target', ''));
      break;
    }
  }
  if (target === '') {
    for (const a of confirmed) {
      if (str(get(a, 'target', '')) !== '') {
        target = str(get(a, 'target', ''));
        break;
      }
    }
  }
  if (target === '') return;
  const comp = deps.reachableMeleeTargetFor(fighterId, target);
  if (comp === '') {
    deps.phaseLog(`[19.03] ${fighterId} is in no enemy's Engagement Range — no auto-assigned attacks for it`);
    return;
  }
  if (comp !== target) deps.phaseLog(`[19.03] ${fighterId} is not engaged with ${target} — its models swing at ${comp} instead`);
  target = comp;
  if (regular.length === 0) {
    if (fighterId === activeFighterId) return;
    autoAssignGroupWeaponForUnit(deps, confirmed, fighterId, target);
    return;
  }
  const eligible = deps.eligibleMeleeModelIndices(unit);
  if (eligible.length === 0) return;
  const byIndex = meleeWeaponsByModelIndex(deps.unitMeleeWeapons(fighterId));
  const covered = new Set<number>();
  for (const a of regular) {
    const wid = str(get(a, 'weapon', ''));
    for (const [idx, names] of byIndex) {
      for (const wn of names) {
        if (generateWeaponId(str(wn), 'Melee') === wid) {
          covered.add(idx);
          break;
        }
      }
    }
  }
  const extra = new Map<string, string[]>();
  for (const idx of eligible) {
    if (covered.has(idx) || !byIndex.has(idx)) continue;
    const names = byIndex.get(idx)!;
    if (names.length !== 1) continue;
    const wid = generateWeaponId(str(names[0]), 'Melee');
    if (deps.hasExtraAttacks(wid)) continue;
    if (!extra.has(wid)) extra.set(wid, []);
    extra.get(wid)!.push(String(idx));
  }
  for (const [wid, models] of extra) {
    confirmed.push({ attacker: fighterId, weapon: wid, target, models });
    deps.phaseLog(gdFormat("Auto-assigned %s for %d model(s) the unit's weapon pick left out → %s", [wid, models.length, target]));
    deps.debug(gdFormat("[FightPhase] MA-LOADOUT: gap-filled '%s' for models %s of %s → %s", [wid, models, fighterId, target]));
  }
}

/** _auto_assign_unassigned_models: for every component of the activated Attached unit. Mutates `confirmed`. */
export function autoAssignUnassignedModels(deps: AutoAssignDeps, confirmed: ConfirmedAttack[], activeFighterId: string): void {
  if (activeFighterId === '') return;
  for (const member of deps.fightGroupIds(activeFighterId)) autoAssignUnassignedModelsForUnit(deps, confirmed, activeFighterId, member);
}
