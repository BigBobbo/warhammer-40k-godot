// Shooting evaluation of the AI (AIDecisionMaker.gd): the targeting wrappers
// and the AIR-2 assignment sanitiser (:316-490), the focus-fire plan builder
// (:17086-17409), kill threshold / points-per-wound / trade (:17411-17448),
// macro target value (:17705-17954), micro marginal value (:17956-18045), the
// per-weapon greedy fallback (:18159-18244), _score_shooting_target (:25399),
// the A1 alternatives capture (:16983-17049) and the Hidden (13.09) helpers
// F002 / F003 (:28560-28700).
//
// Every rules question (eligibility, LoS, Hunter profiles, [BLAST], loadouts,
// one-shot, Hidden) goes through the AiContext ports (engine query API), never
// a copy of the rule. Godot's debug prints are kept as c.log lines.

import { gdFormat, str } from '@w40k/engine/compat';
import type { AiContext } from '../context.ts';
import { getParam, getParamInt } from '../params.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { tAdd, tMul } from '../records.ts';
import { gdFloat, gdInt, get, has, isEmpty, stableSort, truthy, type Dict } from '../gd.ts';
import { PIXELS_PER_INCH, dn, dnMeta, getEnemyUnits, getObjectives, unitHasRangedWeapons, statusOf } from '../util.ts';
import { UnitStatus } from '@w40k/engine/state';
import { godotDefect, godotDefectOn } from '@w40k/engine/engine';
import {
  applyWeaponKeywordModifiers,
  calculateEfficiencyMultiplier,
  classifyTargetType,
  classifyWeaponRole,
  estimateWeaponDamage,
  field,
  getAliveModels,
  getClosestModelDistanceInches,
  getTargetInvulnerableSave,
  getTargetWoundsPerModel,
  getUnitCentroid,
  getWeaponRangeInches,
  intOr,
  parseAp,
  parseAverageDamage,
  targetHasBenefitOfCover,
  weaponIgnoresCover,
  TargetType,
  WeaponRole,
  type DamageCtx,
} from './damage.ts';
import { hitProbability, saveProbability, woundProbability } from '@w40k/engine/attack';
import { getDefensiveMultiplier, getFnpDamageMultiplier, getOffensiveMultiplierRanged, getUnitFnp, hasStealth, isLoneOperativeProtected } from './abilities.ts';
import { unitGapToObjectivePx, unitHasModelInControlRange, unitObjectivePresence, unitOnAnyObjective, getPrimaryAwareness, getSecondaryAwareness } from './objectives.ts';
import { applyArmyArchetypeToStrategy, calculateTempoModifier, getArmyStrategyModifiers, getRoundStrategyModifiers } from './strategy.ts';
import { planHuntBonus } from '../plans/consume.ts';
import { hasEffectCover, hasEffectInvuln, hasEffectStealth } from '@w40k/engine/effects';

const C = AI_CONSTS;
/** SHOOTING_ALTERNATIVES_K (AIDecisionMaker.gd:360). */
export const SHOOTING_ALTERNATIVES_K = 6;
const OBJECTIVE_CONTROL_RANGE_PX: number = C.OBJECTIVE_CONTROL_RANGE_PX.value;

/** The damage math's context from the AI context (codex hooks through the engine). */
export function damageCtx(c: AiContext): DamageCtx {
  return { mem: c.mem, abilityEffects: c.abilityEffects, effectEnv: { ctx: c.engine, state: c.gameState.state } };
}

// ------------------------------------------------------------- small helpers

/** _generate_weapon_id(name, type) */
export function generateWeaponId(weaponName: string, weaponType = ''): string {
  let id = weaponName.toLowerCase();
  id = id.split(' ').join('_').split('-').join('_').split('–').join('_').split("'").join('');
  if (weaponType !== '') id += '_' + weaponType.toLowerCase();
  return id;
}

/** _is_weapon_dict_pistol */
export function isWeaponDictPistol(weapon: Dict): boolean {
  for (const kw of get(weapon, 'keywords', []) as unknown[]) if (str(kw).toUpperCase() === 'PISTOL') return true;
  return false;
}

/** _get_alive_model_ids */
export function getAliveModelIds(unit: Dict): unknown[] {
  const ids: unknown[] = [];
  for (const m of get(unit, 'models', []) as Dict[]) if (truthy(get(m, 'alive', true))) ids.push(get(m, 'id', ''));
  return ids;
}

/** _get_shootable_enemy_units: enemies minus attached characters (targeted through their bodyguard, 19.02). */
export function getShootableEnemyUnits(snapshot: Dict, player: number): Dict {
  const all = getEnemyUnits(snapshot, player);
  const out: Dict = {};
  for (const id of Object.keys(all)) {
    const a = get(all[id], 'attached_to', null);
    if (a !== null && a !== undefined) continue;
    out[id] = all[id];
  }
  return out;
}

/** _is_unit_monster_or_vehicle style keyword scan (upper-cased, as the shooting code does inline). */
function hasMonsterOrVehicleKw(unit: Dict): boolean {
  for (const kw of get(get(unit, 'meta', {}), 'keywords', []) as unknown[]) {
    const k = str(kw).toUpperCase();
    if (k === 'MONSTER' || k === 'VEHICLE') return true;
  }
  return false;
}

export function unitInEngagement(unit: Dict): boolean {
  return truthy(get(get(unit, 'flags', {}), 'in_engagement', false));
}

/** Ranged weapons of meta.weapons ("type".to_lower() == "ranged"). */
export function rangedWeaponsOf(unit: Dict): Dict[] {
  return (get(get(unit, 'meta', {}), 'weapons', []) as Dict[]).filter((w) => str(get(w, 'type', '')).toLowerCase() === 'ranged');
}

/** _weapon_role_name / _target_type_name */
export function weaponRoleName(role: number): string {
  return role === WeaponRole.ANTI_TANK ? 'Anti-Tank' : role === WeaponRole.ANTI_INFANTRY ? 'Anti-Infantry' : role === WeaponRole.GENERAL_PURPOSE ? 'General' : 'Unknown';
}
export function targetTypeName(t: number): string {
  return t === TargetType.VEHICLE_MONSTER ? 'Vehicle/Monster' : t === TargetType.ELITE ? 'Elite' : t === TargetType.HORDE ? 'Horde' : 'Unknown';
}

/** _is_charge_target(target_id, player = _current_player) */
export function isChargeTarget(c: AiContext, targetId: string, player = 0): boolean {
  const p = player > 0 ? player : c.mem.caches.currentPlayer;
  if (!truthy(c.mem.caches.phasePlanBuilt.get(p) ?? false)) return false;
  const ids = get(c.mem.caches.phasePlan.get(p) ?? {}, 'charge_target_ids', []) as unknown[];
  return ids.includes(targetId);
}

// ------------------------------------------------------------- engine wrappers

/** _can_shooter_see_target: RulesEngine._check_target_visibility(...).visible (optimistic default true). */
export function canShooterSeeTarget(c: AiContext, shooterId: string, targetId: string, weaponId: string, snapshot: Dict): boolean {
  return truthy(get(c.rules.checkTargetVisibility(shooterId, targetId, weaponId, snapshot), 'visible', true));
}

/** _ai_weapon_can_target (AIR-2: Hunter profiles only target their keyword units, 04.01.03). */
export function aiWeaponCanTarget(c: AiContext, weaponId: string, target: Dict, snapshot: Dict): boolean {
  return c.rules.weaponProfileCanTarget(weaponId, target, snapshot);
}

/** _ai_blast_target_allowed (LAST-1). */
export function aiBlastTargetAllowed(c: AiContext, unitId: string, weaponId: string, targetId: string, snapshot: Dict): boolean {
  if (unitId === '' || targetId === '') return true;
  return truthy(get(c.rules.validateBlastTargeting(unitId, targetId, weaponId, snapshot), 'valid', true));
}

/** _ai_weapon_dict: the meta.weapons entry whose generated id is weapon_id. */
export function aiWeaponDict(unit: Dict, weaponId: string): Dict {
  for (const w of get(get(unit, 'meta', {}), 'weapons', []) as Dict[]) {
    if (generateWeaponId(str(get(w, 'name', '')), str(get(w, 'type', ''))) === weaponId) return w;
  }
  return {};
}

/** _ai_weapon_base_name: profile name up to " – " / " — " / " - ". */
export function aiWeaponBaseName(c: AiContext, weaponId: string, snapshot: Dict): string {
  const wname = str(get(c.rules.getWeaponProfile(weaponId, snapshot), 'name', weaponId));
  for (const sep of [' – ', ' — ', ' - ']) {
    const idx = wname.indexOf(sep);
    if (idx > 0) return wname.slice(0, idx);
  }
  return wname;
}

/** _ai_is_close_quarters: Pistol keyword or [CLOSE-QUARTERS] / pistol ability (24.07). */
export function aiIsCloseQuarters(c: AiContext, weaponId: string, snapshot: Dict): boolean {
  if (c.rules.isPistolWeapon(weaponId, snapshot)) return true;
  return c.rules.weaponHasAbility(weaponId, snapshot, 'close_quarters') || c.rules.weaponHasAbility(weaponId, snapshot, 'pistol');
}

/** ONE SHOT: every alive model already fired this one-shot weapon. */
function oneShotSpent(c: AiContext, unit: Dict, weaponId: string, snapshot: Dict): boolean {
  if (!c.rules.isOneShotWeapon(weaponId, snapshot)) return false;
  for (const m of get(unit, 'models', []) as Dict[]) {
    if (truthy(get(m, 'alive', true))) {
      if (!c.rules.hasFiredOneShot(unit, str(get(m, 'id', '')), weaponId)) return false;
    }
  }
  return true;
}

/**
 * _sanitize_shoot_assignments (AIR-2 safety net): keep the assignments the
 * engine's eligibility accepts, give each the models that carry the weapon,
 * one profile per multi-profile weapon per model, and the per-model Pistol /
 * [CLOSE-QUARTERS] either/or (non MONSTER/VEHICLE).
 */
export function sanitizeShootAssignments(c: AiContext, unitId: string, assignments: readonly Dict[], snapshot: Dict): Dict[] {
  const units = get(snapshot, 'units', {}) as Dict;
  const unit = get(units, unitId, {}) as Dict;
  const unitName = dn(unit, unitId);
  const eligible = c.rules.getEligibleTargets(unitId, snapshot);
  const unitWeapons = c.rules.getUnitWeapons(unitId, snapshot);
  let out: Dict[] = [];
  // an attached character's own weapon of that id ("<character>~<id>") shoots at the same target
  const ids = [...new Set(Object.values(unitWeapons).flat().map(str))];
  const withLeaders = assignments.flatMap((a) => [a, ...ids.filter((id) => id.endsWith(`~${str(get(a, 'weapon_id', ''))}`)).map((id) => ({ ...a, weapon_id: id }))]);
  for (const a of withLeaders) {
    const wid = str(get(a, 'weapon_id', ''));
    const tid = str(get(a, 'target_unit_id', ''));
    const target = get(units, tid, {}) as Dict;
    // GODOT DEFECT AI1-ADVANCED-ASSAULT (copied; fix plan .llm/defect-fix-plan.md): Godot's assignment never asks 10.05, so
    // a unit that Advanced is given its non-Assault weapons and validate_shoot refuses the SHOOT. Fixed: those weapons
    // are dropped (the engine's own rule); a unit left with none is skipped (SKIP_UNIT, as for no valid targets).
    if (!godotDefect(c.engine, 'AI1-ADVANCED-ASSAULT') && c.rules.advanceForbidsWeapon?.(unitId, wid, snapshot) === true) {
      c.log(`AIDecisionMaker: [AI1-ADVANCED-ASSAULT] ${unitName}: dropping ${wid} -> ${dn(target, tid)} (not [ASSAULT]; the unit Advanced, 10.05)`);
      continue;
    }
    if (!aiWeaponCanTarget(c, wid, target, snapshot)) {
      c.log(`AIDecisionMaker: [AIR-2] ${unitName}: dropping ${wid} -> ${dn(target, tid)} (Hunter profile cannot target it, 04.01.03)`);
      continue;
    }
    if (!has(eligible, tid) || !(get(get(eligible, tid, {}), 'weapons_in_range', []) as unknown[]).includes(wid)) {
      c.log(`AIDecisionMaker: [AIR-2] ${unitName}: dropping ${wid} -> ${dn(target, tid)} (not an eligible target for that weapon)`);
      continue;
    }
    if (!aiBlastTargetAllowed(c, unitId, wid, tid, snapshot)) {
      c.log(`AIDecisionMaker: [LAST-1] ${unitName}: dropping ${wid} -> ${dn(target, tid)} ([BLAST] at a unit in Engagement Range of a friendly unit)`);
      continue;
    }
    const bearers: string[] = [];
    const asked = get(a, 'model_ids', []) as unknown[];
    for (const mid of Object.keys(unitWeapons)) {
      if (unitWeapons[mid].includes(wid) && (asked.length === 0 || asked.includes(mid))) bearers.push(mid);
    }
    if (bearers.length === 0) {
      c.log(`AIDecisionMaker: [AIR-2] ${unitName}: dropping ${wid} -> ${dn(target, tid)} (no model carries it)`);
      continue;
    }
    // GODOT DEFECT Y4-19 (copied): weapons_in_range is the unit-level check (any model in range / LoS), so a weapon whose
    // bearers are all out of reach is kept and its attacks are dropped at resolution. Fixed: only the bearers that can
    // fire at the target (the engine's validate_shoot refuses an assignment with none), the assignment dropped if none.
    if (!godotDefectOn(snapshot, 'Y4-19') && c.rules.eligibleShooterModels) {
      const can = c.rules.eligibleShooterModels(unitId, wid, tid, snapshot);
      const reach = bearers.filter((mid) => can.includes(mid));
      if (reach.length === 0) {
        c.log(`AIDecisionMaker: [Y4-19] ${unitName}: dropping ${wid} -> ${dn(target, tid)} (no bearer in range / line of sight)`);
        continue;
      }
      bearers.splice(0, bearers.length, ...reach);
    }
    const clean = structuredClone(a) as Dict;
    clean.model_ids = bearers;
    out.push(clean);
  }
  // 04.01.03: one profile of a multi-profile weapon per model.
  const values: number[] = [];
  const dctx = damageCtx(c);
  for (const a of out) {
    const wd = aiWeaponDict(unit, str(a.weapon_id));
    const tgt = get(units, str(a.target_unit_id), {}) as Dict;
    values.push(!isEmpty(wd) ? estimateWeaponDamage(dctx, wd, tgt, snapshot, unit) : 0.0);
  }
  const bestFor = new Map<string, number>();
  for (let i = 0; i < out.length; i++) {
    const base = aiWeaponBaseName(c, str(out[i].weapon_id), snapshot);
    for (const mid of out[i].model_ids as unknown[]) {
      const key = `${str(mid)}|${base}`;
      if (!bestFor.has(key) || values[i] > values[bestFor.get(key)!]) bestFor.set(key, i);
    }
  }
  for (let i = 0; i < out.length; i++) {
    const base = aiWeaponBaseName(c, str(out[i].weapon_id), snapshot);
    const mids = out[i].model_ids as unknown[];
    const keep = mids.filter((m) => (bestFor.has(`${str(m)}|${base}`) ? bestFor.get(`${str(m)}|${base}`)! : i) === i);
    if (keep.length !== mids.length) {
      c.log(gdFormat('AIDecisionMaker: [AIR-2] %s: %d model(s) fire another profile of %s instead of %s (one profile per weapon)', [unitName, mids.length - keep.length, base, str(out[i].weapon_id)]));
    }
    out[i].model_ids = keep;
  }
  out = out.filter((a) => (a.model_ids as unknown[]).length > 0);
  if (c.rules.isMonsterOrVehicle(unit)) return out;
  const hasOther = new Set<string>();
  for (const a of out) {
    if (!aiIsCloseQuarters(c, str(a.weapon_id), snapshot)) for (const mid of a.model_ids as unknown[]) hasOther.add(str(mid));
  }
  const finalOut: Dict[] = [];
  for (const a of out) {
    if (aiIsCloseQuarters(c, str(a.weapon_id), snapshot)) {
      const mids = a.model_ids as unknown[];
      const keep = mids.filter((m) => !hasOther.has(str(m)));
      if (keep.length !== mids.length) {
        c.log(gdFormat('AIDecisionMaker: [AIR-2] %s: %d model(s) keep their other ranged weapons instead of %s (Pistol / [CLOSE-QUARTERS] either/or)', [unitName, mids.length - keep.length, str(a.weapon_id)]));
      }
      if (keep.length === 0) continue;
      a.model_ids = keep;
    }
    finalOut.push(a);
  }
  return finalOut;
}

// ------------------------------------------------------------- trade / value

/** _calculate_kill_threshold: remaining wounds of the alive models. */
export function calculateKillThreshold(unit: Dict): number {
  let total = 0.0;
  for (const m of get(unit, 'models', []) as Dict[]) {
    if (truthy(get(m, 'alive', true))) total += gdFloat(get(m, 'current_wounds', get(m, 'wounds', 1)));
  }
  return total;
}

/** _get_points_per_wound */
export function getPointsPerWound(unit: Dict): number {
  const meta = get(unit, 'meta', {});
  const points = gdInt(get(meta, 'points', 0));
  if (points <= 0) return 0.0;
  const wpm = gdInt(get(get(meta, 'stats', {}), 'wounds', 1));
  const alive = getAliveModels(unit).length;
  const total = wpm * Math.max(alive, 1);
  if (total <= 0) return 0.0;
  return points / total;
}

/** _get_trade_efficiency */
export function getTradeEfficiency(c: AiContext, attacker: Dict, target: Dict): number {
  const a = getPointsPerWound(attacker);
  const t = getPointsPerWound(target);
  if (a <= 0.0 || t <= 0.0) return 1.0;
  const lo = getParam(c.mem, 'TRADE_UNFAVORABLE_PENALTY');
  const hi = getParam(c.mem, 'TRADE_FAVORABLE_BONUS');
  return Math.min(Math.max(t / a, lo), hi);
}

/** One weapon's expected damage vs the T4 Sv3+ baseline used by _calculate_target_value. */
function baselineOutput(w: Dict, skillKey: 'ballistic_skill' | 'weapon_skill'): number {
  const attacksStr = field(w, 'attacks', '1');
  const attacks = parseAverageDamage(attacksStr);
  let skillRaw: unknown;
  if (skillKey === 'weapon_skill') skillRaw = get(w, 'weapon_skill', get(w, 'ballistic_skill', '4'));
  else skillRaw = get(w, 'ballistic_skill', '4');
  const skillStr = skillRaw === null ? '4' : str(skillRaw);
  const skill = intOr(skillStr, 4);
  const s = intOr(field(w, 'strength', '4'), 4);
  const ap = parseAp(field(w, 'ap', '0'));
  const dmg = parseAverageDamage(str(get(w, 'damage', '1')));
  return attacks * hitProbability(skill) * woundProbability(s, 4) * (1.0 - saveProbability(3, ap, 0)) * dmg;
}

/** _unit_hidden_eligible (11e: INFANTRY / BEASTS / SWARM). */
export function unitHiddenEligible(unit: Dict): boolean {
  const kw = get(get(unit, 'meta', {}), 'keywords', []) as unknown[];
  return kw.includes('INFANTRY') || kw.includes('BEASTS') || kw.includes('SWARM');
}

/** _unit_is_currently_hidden: any alive model Hidden right now. */
export function unitIsCurrentlyHidden(c: AiContext, unit: Dict): boolean {
  if (!unitHiddenEligible(unit)) return false;
  for (const m of get(unit, 'models', []) as Dict[]) {
    if (!truthy(get(m, 'alive', true))) continue;
    if (c.terrain.isModelHidden(m, unit)) return true;
  }
  return false;
}

/** _hidden_immunity_fraction: share of deployed enemy shooters whose centroid is beyond detection range of `pos`. */
export function hiddenImmunityFraction(c: AiContext, unit: Dict, pos: { x: number; y: number }, enemies: Dict): number {
  const detPx = c.terrain.detectionRangeBaseInches(unit) * PIXELS_PER_INCH;
  let total = 0, outside = 0;
  for (const eid of Object.keys(enemies)) {
    const enemy = enemies[eid] as Dict;
    const st = statusOf(enemy);
    if (st === UnitStatus.UNDEPLOYED || st === UnitStatus.IN_RESERVES) continue;
    if (!unitHasRangedWeapons(enemy)) continue;
    const ec = getUnitCentroid(enemy);
    if (ec === null) continue;
    total += 1;
    if (Math.fround(Math.hypot(pos.x - ec.x, pos.y - ec.y)) > detPx) outside += 1;
  }
  if (total === 0) return 0.0;
  return outside / total;
}

/** _hidden_forfeit_cost (F002): the price of shooting while Hidden. */
export function hiddenForfeitCost(c: AiContext, shooter: Dict, enemies: Dict): number {
  const p = getParam(c.mem, 'HIDDEN_FORFEIT_PENALTY');
  if (p <= 0.0) return 0.0;
  if (truthy(get(get(shooter, 'flags', {}), 'shot_recently', false))) return 0.0;
  if (!unitIsCurrentlyHidden(c, shooter)) return 0.0;
  const ctr = getUnitCentroid(shooter);
  if (ctr === null) return 0.0;
  const frac = hiddenImmunityFraction(c, shooter, ctr, enemies);
  if (frac <= 0.0) return 0.0;
  return p * frac;
}

/** _target_regains_hidden_soon (F003). */
export function targetRegainsHiddenSoon(c: AiContext, target: Dict): boolean {
  if (!unitHiddenEligible(target)) return false;
  if (truthy(get(get(target, 'flags', {}), 'shot_recently', false))) return false;
  for (const m of get(target, 'models', []) as Dict[]) {
    if (!truthy(get(m, 'alive', true))) continue;
    if (c.terrain.isModelHidden(m, target)) return true;
  }
  return false;
}

/** _calculate_target_value (T7-22 macro priority); `terms` receives the additive decomposition. */
export function calculateTargetValue(c: AiContext, target: Dict, snapshot: Dict, player: number, terms: Dict = {}): number {
  const m = c.mem;
  let value = 1.0;
  tAdd(terms, 'tv_base', 1.0);
  const meta = get(target, 'meta', {});
  const stats = get(meta, 'stats', {});
  const keywords = get(meta, 'keywords', []) as unknown[];
  const unitId = get(target, 'id', '') as string;
  const allUnits = get(snapshot, 'units', {});

  const points = gdInt(get(meta, 'points', 0));
  if (points > 0 && !keywords.includes('UNKNOWN')) value += tAdd(terms, 'tv_points', points * getParam(m, 'MACRO_POINTS_WEIGHT'));
  const ppw = getPointsPerWound(target);
  if (ppw > 0.0) value += tAdd(terms, 'tv_points_per_wound', (ppw / 25.0 - 1.0) * getParam(m, 'TRADE_PPW_WEIGHT'));

  const weapons = get(meta, 'weapons', []) as Dict[];
  const aliveCount = getAliveModels(target).length;
  const modelMult = Math.max(aliveCount, 1.0);
  let ranged = 0.0;
  for (const w of weapons) if (str(get(w, 'type', '')).toLowerCase() === 'ranged') ranged += baselineOutput(w, 'ballistic_skill');
  ranged *= modelMult;
  value += tAdd(terms, 'tv_ranged_threat', ranged * getParam(m, 'MACRO_RANGED_OUTPUT_WEIGHT'));
  let melee = 0.0;
  for (const w of weapons) if (str(get(w, 'type', '')).toLowerCase() === 'melee') melee += baselineOutput(w, 'weapon_skill');
  melee *= modelMult;
  value += tAdd(terms, 'tv_melee_threat', melee * getParam(m, 'MACRO_MELEE_OUTPUT_WEIGHT'));

  const om = getOffensiveMultiplierRanged(c.abilityEffects, unitId, target, allUnits);
  if (om > 1.0) value += tAdd(terms, 'tv_buffs', (om - 1.0) * getParam(m, 'MACRO_ABILITY_VALUE_WEIGHT'));
  const dm = getDefensiveMultiplier(c.abilityEffects, unitId, target, allUnits);
  if (dm > 1.0) value += tAdd(terms, 'tv_hard_to_kill', -((dm - 1.0) * getParam(m, 'MACRO_SURVIVABILITY_DISCOUNT')));

  if (keywords.includes('CHARACTER')) {
    const attachedTo = get(target, 'attached_to', null);
    const chars = get(get(target, 'attachment_data', {}), 'attached_characters', []) as unknown[];
    if ((attachedTo !== null && attachedTo !== undefined) || !isEmpty(chars)) value = tMul(terms, 'tv_character', value, getParam(m, 'MACRO_LEADER_BUFF_BONUS'));
    else value = tMul(terms, 'tv_character', value, 1.3);
  }
  if (keywords.includes('VEHICLE') || keywords.includes('MONSTER')) value = tMul(terms, 'tv_vehicle_monster', value, 1.2);
  const totalCount = (get(target, 'models', []) as unknown[]).length;
  if (totalCount > 0 && aliveCount * 2 < totalCount) value = tMul(terms, 'tv_wounded', value, getParam(m, 'LOW_HEALTH_BONUS'));

  const centroid = getUnitCentroid(target);
  let oc = gdInt(get(stats, 'objective_control', get(stats, 'oc', 0)));
  if (truthy(get(get(target, 'flags', {}), 'battle_shocked', false))) oc = 0;
  if (centroid !== null) {
    const objectives = getObjectives(snapshot);
    let onObj = false, nearObj = false;
    for (const op of objectives) {
      const gap = unitGapToObjectivePx(c, target, op);
      if (gap <= 0.0) {
        onObj = true;
        break;
      } else if (gap < OBJECTIVE_CONTROL_RANGE_PX) nearObj = true;
    }
    if (getParam(m, 'FIX_OBJ_AREA_ON_OBJ') >= 0.5) {
      const nw = unitObjectivePresence(c, target, snapshot, objectives);
      const old = onObj ? 2 : nearObj ? 1 : 0;
      if (nw !== old) {
        const names = ['off', 'near', 'on'];
        c.log(`AIDecisionMaker: [FIX_OBJ_AREA_ON_OBJ] ${dnMeta(meta, unitId)} target_value_objective old=${names[old]} new=${names[nw]}`);
      }
      onObj = nw === 2;
      nearObj = nw === 1;
    }
    if (onObj) {
      value = tMul(terms, 'tv_on_objective', value, 1.4);
      if (oc >= 1) value += tAdd(terms, 'tv_on_objective', oc * getParam(m, 'MACRO_OC_ON_OBJECTIVE_WEIGHT'));
      const r = get(get(snapshot, 'meta', {}), 'battle_round', get(snapshot, 'battle_round', 1)) as number;
      if (r >= 4) value = tMul(terms, 'tv_on_objective', value, getParam(m, 'STRATEGY_LATE_OBJ_TARGET_BONUS'));
    } else if (nearObj) {
      value = tMul(terms, 'tv_near_objective', value, 1.15);
      if (oc >= 1) value += tAdd(terms, 'tv_near_objective', oc * getParam(m, 'MACRO_OC_NEAR_OBJECTIVE_WEIGHT'));
    }
  }

  if (targetRegainsHiddenSoon(c, target)) {
    const hw = getParam(m, 'HIDDEN_WINDOW_BONUS');
    if (hw !== 1.0) {
      value = tMul(terms, 'tv_regains_hidden', value, hw);
      c.log(gdFormat('AIDecisionMaker: [F003-HIDDEN] x%.2f priority for %s (regains Hidden next turn)', [hw, dnMeta(meta, unitId)]));
    }
  }

  const sec = getSecondaryAwareness(c, player);
  const killKws = get(sec, 'kill_keywords', []) as unknown[];
  if (!isEmpty(killKws)) {
    for (const kw of killKws) {
      if (keywords.includes(kw)) {
        value = tMul(terms, 'tv_secondary_target', value, 1.4);
        c.log(`AIDecisionMaker: [SEC-TARGET] +40% priority for ${dnMeta(meta, unitId)} (matches kill keyword '${str(kw)}')`);
        break;
      }
    }
  }
  const marked = get(sec, 'marked_targets', []) as unknown[];
  if (marked.includes(unitId)) {
    value = tMul(terms, 'tv_secondary_target', value, 1.5);
    c.log(`AIDecisionMaker: [SEC-TARGET] +50% priority for ${dnMeta(meta, unitId)} (Marked for Death target)`);
  }
  const bigMin = gdInt(get(sec, 'kill_big_units_min', 0));
  if (bigMin > 0 && totalCount >= bigMin) {
    value = tMul(terms, 'tv_secondary_target', value, 1.4);
    c.log(`AIDecisionMaker: [SEC-TARGET] +40% priority for ${dnMeta(meta, unitId)} (Starting Strength ${totalCount} ≥ ${bigMin} — A Grievous Blow)`);
  }
  if (truthy(get(getPrimaryAwareness(c, player), 'kill_pressure', false))) value = tMul(terms, 'tv_primary_kills', value, 1.15);

  const round = get(get(snapshot, 'meta', {}), 'battle_round', get(snapshot, 'battle_round', 1)) as number;
  const strategy = applyArmyArchetypeToStrategy(getRoundStrategyModifiers(c, round), getArmyStrategyModifiers(c, snapshot, player));
  value = tMul(terms, 'tv_round_aggression', value, strategy.aggression);
  return value;
}

/** _calculate_marginal_value (T7-22 micro): value of adding weapon_damage to enemy_id given the allocations so far. */
export function calculateMarginalValue(c: AiContext, weaponDamage: number, enemyId: string, targetValues: Map<string, number>,
  killThresholds: Map<string, number>, allocated: Map<string, number>, modelWounds: Map<string, number>, efficiency: number, enemies: Dict): number {
  const m = c.mem;
  const tv = targetValues.has(enemyId) ? targetValues.get(enemyId)! : 1.0;
  const threshold = killThresholds.has(enemyId) ? killThresholds.get(enemyId)! : 1.0;
  const cur = allocated.has(enemyId) ? allocated.get(enemyId)! : 0.0;
  const wpm = modelWounds.has(enemyId) ? modelWounds.get(enemyId)! : 1.0;
  if (threshold <= 0.0) return 0.0;
  let useful = 0.0, overkill = 0.0;
  const newTotal = cur + weaponDamage;
  if (cur >= threshold * getParam(m, 'OVERKILL_TOLERANCE')) overkill = weaponDamage;
  else if (newTotal <= threshold) useful = weaponDamage;
  else {
    useful = Math.max(threshold - cur, 0.0);
    overkill = weaponDamage - useful;
  }
  let vpw = tv / Math.max(threshold, 1.0);
  if (getParam(m, 'SHOOT_PER_WOUND_ENABLED', 1.0) < 0.5) vpw = tv;
  let marginal = useful * vpw;
  marginal += (useful / Math.max(threshold, 1.0)) * getParam(m, 'SHOOT_UNIT_REMOVAL_VALUE');
  if (wpm > 0.0) {
    const before = Math.floor(cur / wpm);
    const after = Math.floor(Math.min(newTotal, threshold) / wpm);
    const kills = after - before;
    if (kills >= 1.0) marginal += kills * wpm * vpw * getParam(m, 'MICRO_MODEL_KILL_VALUE');
    if (cur < threshold && newTotal >= threshold * 0.6) marginal *= getParam(m, 'MICRO_MARGINAL_KILL_BONUS');
  }
  marginal += overkill * vpw * getParam(m, 'MICRO_OVERKILL_DECAY');
  marginal *= efficiency;
  const enemy = get(enemies, enemyId, {}) as Dict;
  if (!isEmpty(enemy)) {
    const alive = getAliveModels(enemy).length;
    const total = (get(enemy, 'models', []) as unknown[]).length;
    if (total > 0 && alive * 2 < total) marginal *= getParam(m, 'LOW_HEALTH_BONUS');
  }
  return marginal;
}

/** _score_shooting_target: the fallback scorer (expected damage with range band, secondaries, defensive buffs, bonuses). */
export function scoreShootingTarget(c: AiContext, weapon: Dict, target: Dict, snapshot: Dict, shooter: Dict = {}): number {
  const dctx = damageCtx(c);
  const rangeIn = getWeaponRangeInches(weapon);
  let distIn = -1.0;
  if (rangeIn > 0.0 && !isEmpty(shooter)) {
    distIn = getClosestModelDistanceInches(shooter, target);
    if (distIn > rangeIn) return 0.0;
  }
  let attacks = parseAverageDamage(field(weapon, 'attacks', '1'));
  const bsRaw = get(weapon, 'ballistic_skill', get(weapon, 'weapon_skill', '4'));
  const bs = intOr(bsRaw === null ? '4' : str(bsRaw), 4);
  const strength = intOr(field(weapon, 'strength', '4'), 4);
  const ap = parseAp(field(weapon, 'ap', '0'));
  let damage = parseAverageDamage(field(weapon, 'damage', '1'));
  const stats = get(get(target, 'meta', {}), 'stats', {});
  const toughness = get(stats, 'toughness', 4);
  const save = get(stats, 'save', 4);
  const invuln = getTargetInvulnerableSave(dctx, target);
  let effBs = bs;
  if (targetHasBenefitOfCover(target, shooter, snapshot) && !weaponIgnoresCover(weapon, shooter)) {
    effBs = bs + 1;
    c.log(gdFormat('AIDecisionMaker: Target has cover (11e), hit roll %d+ -> %d+', [bs, effBs]));
  }
  let pHit = hitProbability(effBs);
  let pWound = woundProbability(strength, gdInt(toughness));
  let pUnsaved = 1.0 - saveProbability(gdInt(save), ap, invuln);
  const k = applyWeaponKeywordModifiers(weapon, target, attacks, pHit, pWound, pUnsaved, damage, distIn, rangeIn);
  attacks = k.attacks; pHit = k.p_hit; pWound = k.p_wound; pUnsaved = k.p_unsaved; damage = k.damage;
  const wpm = getTargetWoundsPerModel(target);
  if (wpm > 0) damage = Math.min(damage, wpm);
  let expected = attacks * pHit * pWound * pUnsaved * damage;
  if (distIn > 0.0 && rangeIn > 0.0) {
    const ratio = distIn / rangeIn;
    expected *= ratio <= 0.5 ? 1.10 : ratio <= 0.75 ? 1.0 : 0.85;
  }
  if (!isEmpty(shooter)) {
    const owner = gdInt(get(shooter, 'owner', 0));
    if (owner > 0) {
      // SecondaryMissionManager._player_state (the live manager = state.secondary_missions.player_state).
      const ps = get(get(c.gameState.state as unknown as Dict, 'secondary_missions', {}), 'player_state', null);
      if (ps !== null && typeof ps === 'object' && !Array.isArray(ps)) {
        const active = get(get(ps, str(owner), {}), 'active', []) as Dict[];
        const tkw = get(get(target, 'meta', {}), 'keywords', []) as unknown[];
        for (const mission of active) {
          const mid = str(get(mission, 'mission_id', get(mission, 'id', '')));
          if (mid === 'bring_it_down') {
            if (tkw.includes('VEHICLE') || tkw.includes('MONSTER')) expected *= 1.20;
          } else if (mid === 'assassination') {
            if (tkw.includes('CHARACTER')) expected *= 1.25;
          } else if (mid === 'cull_the_horde') {
            let ac = 0;
            for (const mm of get(target, 'models', []) as Dict[]) if (truthy(get(mm, 'alive', true))) ac += 1;
            if (ac >= 6) expected *= 1.15;
          } else if (mid === 'no_prisoners') {
            if (tkw.includes('INFANTRY')) expected *= 1.10;
          } else if (mid === 'overwhelming_force') {
            expected *= 1.05;
          }
        }
      }
    }
  }
  const fnp = getUnitFnp(target);
  if (fnp > 0) expected *= getFnpDamageMultiplier(fnp);
  if (hasStealth(target)) expected *= 0.85;
  let buff = false;
  if (hasEffectCover(target) || hasEffectStealth(target)) buff = true;
  if (hasEffectInvuln(target)) buff = true;
  if (buff) {
    expected *= 0.80;
    c.log('AIDecisionMaker: T7-49 target has active defensive buff, penalizing score (x0.80)');
  }
  const alive = getAliveModels(target).length;
  const total = (get(target, 'models', []) as unknown[]).length;
  if (total > 0 && alive * 2 < total) expected *= 1.5;
  if ((get(get(target, 'meta', {}), 'keywords', []) as unknown[]).includes('CHARACTER')) expected *= 1.2;
  expected += planHuntBonus(c, shooter, target, snapshot, gdInt(get(shooter, 'owner', 0)));
  expected *= calculateEfficiencyMultiplier(dctx, weapon, target);
  return expected;
}

// ------------------------------------------------------------- A1 alternatives

/** _stash_shooting_alternatives */
export function stashShootingAlternatives(c: AiContext, unitId: string, weaponId: string, candidates: Dict[], chosenIndex: number, source: string): void {
  if (candidates.length === 0 || chosenIndex < 0) return;
  const alts = c.mem.persist.shootingAlternatives;
  if (!alts.has(unitId)) alts.set(unitId, {});
  (alts.get(unitId) as Dict)[weaponId] = { candidates, chosen_index: chosenIndex, source };
}

/** Keep the top K scored rows plus the winner's row (shared by the focus-fire capture and the fallback). */
function topWithChosen(scored: Dict[], chosenId: string): { top: Dict[]; chosen: number } {
  const top: Dict[] = [];
  let chosen = -1;
  for (let i = 0; i < scored.length; i++) {
    if (top.length >= SHOOTING_ALTERNATIVES_K && chosen >= 0) break;
    if (top.length >= SHOOTING_ALTERNATIVES_K && str(scored[i].target_unit_id) !== chosenId) continue;
    top.push(scored[i]);
    if (str(scored[i].target_unit_id) === chosenId) chosen = top.length - 1;
  }
  return { top, chosen };
}

export interface WeaponEntry {
  unit_id: string;
  weapon: Dict;
  weapon_id: string;
  unit: Dict;
  in_engagement: boolean;
}

/** _capture_shooting_alternatives */
function captureShootingAlternatives(c: AiContext, entry: WeaponEntry, chosenEnemyId: string, dmgRow: Map<string, number>, enemies: Dict,
  targetValues: Map<string, number>, killThresholds: Map<string, number>, allocated: Map<string, number>,
  modelWounds: Map<string, number>, eff: Map<string, number>, wi: number): void {
  const wname = str(get(entry.weapon, 'name', 'weapon'));
  const scored: Dict[] = [];
  for (const eid of Object.keys(enemies)) {
    const d = dmgRow.get(eid) ?? 0.0;
    if (d <= 0.0) continue;
    const e = eff.get(`${wi}:${eid}`) ?? 1.0;
    const mv = calculateMarginalValue(c, d, eid, targetValues, killThresholds, allocated, modelWounds, e, enemies);
    const enemy = enemies[eid] as Dict;
    const th = killThresholds.get(eid) ?? 0.0;
    scored.push({
      description: gdFormat('%s → enemy %s (P%d)', [wname, dn(enemy, eid), gdInt(get(enemy, 'owner', 0))]),
      score: mv,
      target_unit_id: eid,
      sub_breakdowns: { target_value: structuredClone(c.mem.persist.targetValueTerms.get(eid) ?? {}) },
      score_breakdown: {
        marginal_value: mv,
        expected_damage: d,
        target_value: targetValues.get(eid) ?? 0.0,
        kill_threshold: th,
        already_allocated: allocated.get(eid) ?? 0.0,
        efficiency: e,
        kill_fraction: th > 0.0 ? d / th : 0.0,
      },
    });
  }
  if (scored.length === 0) return;
  stableSort(scored, (a, b) => gdFloat(a.score) > gdFloat(b.score));
  const { top, chosen } = topWithChosen(scored, chosenEnemyId);
  if (chosen < 0) return;
  stashShootingAlternatives(c, entry.unit_id, entry.weapon_id, top, chosen, 'focus_fire');
}

// ------------------------------------------------------------- planners

/** _build_unit_assignments_fallback: per-weapon greedy target by _score_shooting_target. */
export function buildUnitAssignmentsFallback(c: AiContext, unit: Dict, rangedWeapons: readonly Dict[], enemies: Dict, snapshot: Dict, unitIdHint = ''): Dict[] {
  const dctx = damageCtx(c);
  const out: Dict[] = [];
  const actorId = unitIdHint !== '' ? unitIdHint : str(get(unit, 'id', ''));
  for (const weapon of rangedWeapons) {
    const wname = str(get(weapon, 'name', ''));
    const wid = generateWeaponId(wname, str(get(weapon, 'type', '')));
    if (oneShotSpent(c, unit, wid, snapshot)) continue;
    let bestId = '';
    let bestScore = -1.0;
    const scored: Dict[] = [];
    for (const eid of Object.keys(enemies)) {
      const enemy = enemies[eid] as Dict;
      if (!aiWeaponCanTarget(c, wid, enemy, snapshot)) continue;
      if (!aiBlastTargetAllowed(c, actorId, wid, eid, snapshot)) continue;
      const score = scoreShootingTarget(c, weapon, enemy, snapshot, unit);
      if (score > 0.0) {
        scored.push({
          description: gdFormat('%s → enemy %s (P%d)', [wname, dn(enemy, eid), gdInt(get(enemy, 'owner', 0))]),
          score,
          target_unit_id: eid,
          score_breakdown: { expected_damage: score, kill_threshold: calculateKillThreshold(enemy), efficiency: calculateEfficiencyMultiplier(dctx, weapon, enemy) },
        });
      }
      if (score > bestScore) {
        bestScore = score;
        bestId = eid;
      }
    }
    if (bestId !== '' && bestScore > 0) {
      stableSort(scored, (a, b) => gdFloat(a.score) > gdFloat(b.score));
      const { top, chosen } = topWithChosen(scored, bestId);
      if (chosen >= 0) stashShootingAlternatives(c, actorId, wid, top, chosen, 'fallback');
      out.push({ weapon_id: wid, target_unit_id: bestId, model_ids: getAliveModelIds(unit) });
      const target = get(enemies, bestId, {}) as Dict;
      c.log(gdFormat('AIDecisionMaker: Fallback assign %s [%s] -> %s [%s] (efficiency: %.2f, score: %.2f)', [
        wname, weaponRoleName(classifyWeaponRole(dctx, weapon)), dn(target, bestId), targetTypeName(classifyTargetType(target)),
        calculateEfficiencyMultiplier(dctx, weapon, target), bestScore]));
    }
  }
  return out;
}

/** _build_focus_fire_plan (T7-22): unit id -> [{weapon_id, target_unit_id, model_ids}], weapons in shooter/weapon order. */
export function buildFocusFirePlan(c: AiContext, snapshot: Dict, shooterIds: readonly string[], player: number): Map<string, Dict[]> {
  const m = c.mem;
  const dctx = damageCtx(c);
  const plan = new Map<string, Dict[]>();
  const enemies = getShootableEnemyUnits(snapshot, player);
  if (isEmpty(enemies)) return plan;
  const enemyIds = Object.keys(enemies);

  const all: WeaponEntry[] = [];
  for (const uid of shooterIds) {
    const unit = get(get(snapshot, 'units', {}), uid, {}) as Dict;
    if (isEmpty(unit)) continue;
    const engaged = unitInEngagement(unit);
    const mv = engaged ? hasMonsterOrVehicleKw(unit) : false;
    for (const w of get(get(unit, 'meta', {}), 'weapons', []) as Dict[]) {
      if (str(get(w, 'type', '')).toLowerCase() !== 'ranged') continue;
      if (engaged && !mv && !isWeaponDictPistol(w)) continue;
      const wid = generateWeaponId(str(get(w, 'name', '')), str(get(w, 'type', '')));
      if (oneShotSpent(c, unit, wid, snapshot)) continue;
      all.push({ unit_id: uid, weapon: w, weapon_id: wid, unit, in_engagement: engaged });
    }
  }
  if (all.length === 0) return plan;

  const killThresholds = new Map<string, number>();
  const targetValues = new Map<string, number>();
  const tempo = calculateTempoModifier(c, snapshot, player);
  for (const eid of enemyIds) {
    const enemy = enemies[eid] as Dict;
    killThresholds.set(eid, calculateKillThreshold(enemy));
    const terms: Dict = {};
    let base = calculateTargetValue(c, enemy, snapshot, player, terms);
    if (tempo > 1.0) {
      if (getUnitCentroid(enemy) !== null) {
        const objs = getObjectives(snapshot);
        let onObj = false;
        for (const op of objs) {
          if (unitHasModelInControlRange(c, enemy, op)) {
            onObj = true;
            break;
          }
        }
        if (getParam(m, 'FIX_OBJ_AREA_ON_OBJ') >= 0.5) {
          const nw = unitOnAnyObjective(c, enemy, snapshot, objs);
          if (nw !== onObj) c.log(`AIDecisionMaker: [FIX_OBJ_AREA_ON_OBJ] ${dn(enemy, eid)} focus_fire_target_on_objective old=${onObj} new=${nw}`);
          onObj = nw;
        }
        if (onObj) base = tMul(terms, 'tv_behind_on_vp', base, tempo);
      }
    }
    const maxW = (get(enemy, 'models', []) as unknown[]).length * gdFloat(get(get(get(enemy, 'meta', {}), 'stats', {}), 'wounds', 1));
    const badlyHurt = maxW > 0.0 && killThresholds.get(eid)! <= 0.5 * maxW;
    if (isChargeTarget(c, eid) && badlyHurt) {
      c.log(gdFormat('AIDecisionMaker: [SHOOT-FINISH] %s is a planned charge target but below half its wounds (%.0f of %.0f) — shooting may finish it', [dn(enemy, eid), killThresholds.get(eid)!, maxW]));
    } else if (isChargeTarget(c, eid)) {
      const f = getParam(m, 'PHASE_PLAN_DONT_SHOOT_CHARGE_TARGET');
      c.log(gdFormat('AIDecisionMaker: [PHASE-PLAN] Suppressing shooting priority for %s (planned charge target, %.2f -> %.2f)', [dn(enemy, eid), base, base * f]));
      base = tMul(terms, 'tv_planned_charge_target', base, getParam(m, 'PHASE_PLAN_DONT_SHOOT_CHARGE_TARGET'));
    }
    targetValues.set(eid, base);
    m.persist.targetValueTerms.set(eid, terms);
  }

  const los = new Map<string, boolean>();
  const matrix: Map<string, number>[] = [];
  for (let wi = 0; wi < all.length; wi++) {
    const e = all[wi];
    const row = new Map<string, number>();
    for (const eid of enemyIds) {
      const enemy = enemies[eid] as Dict;
      if (e.in_engagement && isWeaponDictPistol(e.weapon)) {
        if (getClosestModelDistanceInches(e.unit, enemy) > 1.0) {
          row.set(eid, 0.0);
          continue;
        }
      }
      if (!aiWeaponCanTarget(c, e.weapon_id, enemy, snapshot)) {
        row.set(eid, 0.0);
        continue;
      }
      if (isLoneOperativeProtected(enemy)) {
        if (getClosestModelDistanceInches(e.unit, enemy) > 12.0) {
          row.set(eid, 0.0);
          continue;
        }
      }
      const key = `${e.unit_id}::${eid}::${e.weapon_id}`;
      if (!los.has(key)) los.set(key, canShooterSeeTarget(c, e.unit_id, eid, e.weapon_id, snapshot));
      if (!los.get(key)) {
        row.set(eid, 0.0);
        continue;
      }
      row.set(eid, estimateWeaponDamage(dctx, e.weapon, enemy, snapshot, e.unit));
    }
    matrix.push(row);
  }

  const allocated = new Map<string, number>();
  for (const eid of enemyIds) allocated.set(eid, 0.0);
  const weaponTarget: string[] = all.map(() => '');
  const modelWounds = new Map<string, number>();
  for (const eid of enemyIds) modelWounds.set(eid, getTargetWoundsPerModel(enemies[eid] as Dict));
  const eff = new Map<string, number>();
  for (let wi = 0; wi < all.length; wi++) {
    for (const eid of enemyIds) eff.set(`${wi}:${eid}`, calculateEfficiencyMultiplier(dctx, all[wi].weapon, enemies[eid] as Dict));
  }
  let unassigned = all.length;
  const maxIter = all.length;
  let iter = 0;
  while (unassigned > 0 && iter < maxIter) {
    iter += 1;
    let bestWi = -1;
    let bestEid = '';
    let bestMv = 0.0;
    for (let wi = 0; wi < all.length; wi++) {
      if (weaponTarget[wi] !== '') continue;
      for (const eid of enemyIds) {
        const d = matrix[wi].get(eid) ?? 0.0;
        if (d <= 0.0) continue;
        const mv = calculateMarginalValue(c, d, eid, targetValues, killThresholds, allocated, modelWounds, eff.get(`${wi}:${eid}`) ?? 1.0, enemies);
        if (mv > bestMv) {
          bestMv = mv;
          bestWi = wi;
          bestEid = eid;
        }
      }
    }
    if (bestWi < 0 || bestEid === '') break;
    captureShootingAlternatives(c, all[bestWi], bestEid, matrix[bestWi], enemies, targetValues, killThresholds, allocated, modelWounds, eff, bestWi);
    weaponTarget[bestWi] = bestEid;
    allocated.set(bestEid, allocated.get(bestEid)! + (matrix[bestWi].get(bestEid) ?? 0.0));
    unassigned -= 1;
  }

  for (let wi = 0; wi < all.length; wi++) {
    const tid = weaponTarget[wi];
    if (tid === '') continue;
    const e = all[wi];
    if (!plan.has(e.unit_id)) plan.set(e.unit_id, []);
    plan.get(e.unit_id)!.push({ weapon_id: e.weapon_id, target_unit_id: tid, model_ids: getAliveModelIds(e.unit) });
  }

  const ranked = enemyIds.slice();
  stableSort(ranked, (a, b) => (targetValues.get(a) ?? 0) > (targetValues.get(b) ?? 0));
  c.log('AIDecisionMaker: T7-22 Macro target priority ranking:');
  for (const eid of ranked) {
    const enemy = enemies[eid] as Dict;
    c.log(gdFormat('  #%d %s [%s, %dpts]: priority=%.2f, HP=%.0f', [ranked.indexOf(eid) + 1, dn(enemy, eid), targetTypeName(classifyTargetType(enemy)),
      gdInt(get(get(enemy, 'meta', {}), 'points', 0)), targetValues.get(eid) ?? 0.0, killThresholds.get(eid) ?? 0]));
  }
  for (const eid of allocated.keys()) {
    const alloc = allocated.get(eid)!;
    if (alloc > 0) {
      const th = killThresholds.get(eid) ?? 0;
      const enemy = enemies[eid] as Dict;
      c.log(gdFormat('AIDecisionMaker: Focus fire -> %s [%s]: %.1f eff-adjusted dmg vs %.1f HP (%.0f%% kill, marginal alloc)', [
        dn(enemy, eid), targetTypeName(classifyTargetType(enemy)), alloc, th, th > 0 ? (alloc / th) * 100.0 : 0.0]));
    }
  }
  for (let wi = 0; wi < all.length; wi++) {
    const tid = weaponTarget[wi];
    if (tid === '') continue;
    const w = all[wi].weapon;
    const target = get(enemies, tid, {}) as Dict;
    c.log(gdFormat('AIDecisionMaker:   %s [%s] -> %s (efficiency: %.2f)', [str(get(w, 'name', '?')), weaponRoleName(classifyWeaponRole(dctx, w)), dn(target, tid),
      calculateEfficiencyMultiplier(dctx, w, target)]));
  }
  return plan;
}

/** Re-exported for the decider: the trade helper's sibling the shooting log uses. */
export { getParamInt };
