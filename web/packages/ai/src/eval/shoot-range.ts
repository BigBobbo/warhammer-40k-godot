// Shooting-range / movement helpers of AIDecisionMaker.gd :13573-14236 (MOV-1,
// MOV-3 Heavy, T7-30 half range, T7-14 firing position, T7-11 Lone Operative,
// support objective pick). Already ported elsewhere and reused:
// _unit_has_ranged_weapons (util.ts), _get_max_weapon_range
// (phases/formations.ts getMaxWeaponRange), _get_weapon_range_inches
// (eval/damage.ts).
//
// Vector2.rotated(angle) is Godot's C++ float method (real_t = float: sinf /
// cosf of the float32 angle, float32 products): rotatedV below. sinf/cosf are
// taken as fround(Math.sin/cos(double(angle_f32))) — the correctly rounded
// float32 value; glibc's sinf/cosf are not guaranteed to round correctly in
// every case (not validated against Godot here).

import { add, dist, dot, f, gdFormat, gdInt, gdMax, gdMin, isValidInt, mulS, normalized, str, sub, toInt, vec, veq, type V } from '@w40k/engine/compat';
import { hitProbability } from '@w40k/engine/attack';
import type { AiContext } from '../context.ts';
import { gdFloat, gdInt as gdIntV, get, has, isEmpty, type Dict } from '../gd.ts';
import { getParam } from '../params.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { BOARD_HEIGHT_PX, BOARD_WIDTH_PX, PIXELS_PER_INCH, dn, isMeleeFocusedUnit, unitHasRangedWeapons } from '../util.ts';
import { getAliveModels, getUnitCentroid, getWeaponRangeInches, parseAverageDamage, parseMeltaValue, parseRapidFireValue } from './damage.ts';
import { unitHasModelInControlRange, unitOnObjective, type ObjectiveEvaluation } from './objectives.ts';
import { getChargeIntent } from './turn-plan.ts';

const BASE_MARGIN_PX = AI_CONSTS.BASE_MARGIN_PX.value as number;
const ZERO_V: V = { x: 0, y: 0 };

/** deg_to_rad (double). */
export function degToRad(deg: number): number {
  return deg * (Math.PI / 180.0);
}

/** Vector2.rotated(angle): float32 angle, sinf/cosf, float32 products and sums. */
export function rotatedV(v: V, angle: number): V {
  const a = f(angle);
  const s = f(Math.sin(a));
  const co = f(Math.cos(a));
  return { x: f(f(v.x * co) - f(v.y * s)), y: f(f(v.x * s) + f(v.y * co)) };
}

const lower = (v: unknown): string => str(v).toLowerCase();
/** GDScript `sub in s` on strings (find != -1; "" never matches). */
const contains = (s: string, sub: string): boolean => sub.length > 0 && s.includes(sub);

// ---------------------------------------------------------------- T7-26 Heavy

export interface HeavyWeaponEntry extends Dict { name: unknown; attacks: number; bs: number; hit_improvement: number; range_inches: number }
export interface HeavyWeaponData extends Dict {
  has_heavy: boolean;
  heavy_weapon_count: number;
  total_attacks: number;
  avg_hit_improvement: number;
  total_expected_extra_hits: number;
  max_range_inches: number;
  weapons: HeavyWeaponEntry[];
}

/** _get_unit_heavy_weapon_data (:13610) */
export function getUnitHeavyWeaponData(_c: AiContext, unit: Dict): HeavyWeaponData {
  const weapons = get(get(unit, 'meta', {}), 'weapons', []) as Dict[];
  const result: HeavyWeaponData = {
    has_heavy: false,
    heavy_weapon_count: 0,
    total_attacks: 0.0,
    avg_hit_improvement: 0.0,
    total_expected_extra_hits: 0.0,
    max_range_inches: 0.0,
    weapons: [],
  };
  let modelCount = getAliveModels(unit).length;
  if (modelCount < 1) modelCount = 1;
  for (const w of weapons) {
    if (lower(get(w, 'type', '')) !== 'ranged') continue;
    const specialRules = lower(get(w, 'special_rules', ''));
    if (!contains(specialRules, 'heavy')) continue;
    if (contains(specialRules, 'torrent')) continue;
    const weaponRange = getWeaponRangeInches(w);
    if (weaponRange <= 0.0) continue;
    const attacks = parseAverageDamage(str(get(w, 'attacks', '1')));
    const bsStr = str(get(w, 'ballistic_skill', '4'));
    const bs = isValidInt(bsStr) ? toInt(bsStr) : 4;
    const pHitNormal = hitProbability(bs);
    const pHitHeavy = hitProbability(gdMax(2, bs - 1));
    const hitImprovement = pHitHeavy - pHitNormal;
    if (hitImprovement <= 0.0) continue;
    const weaponTotalAttacks = attacks * modelCount;
    const extraHits = weaponTotalAttacks * hitImprovement;
    result.has_heavy = true;
    result.heavy_weapon_count += 1;
    result.total_attacks += weaponTotalAttacks;
    result.total_expected_extra_hits += extraHits;
    result.max_range_inches = gdMax(result.max_range_inches, weaponRange);
    result.weapons.push({ name: get(w, 'name', 'unknown'), attacks: weaponTotalAttacks, bs, hit_improvement: hitImprovement, range_inches: weaponRange });
  }
  if (result.total_attacks > 0.0) result.avg_hit_improvement = result.total_expected_extra_hits / result.total_attacks;
  return result;
}


/** _should_hold_for_heavy_bonus (:13681) */
export function shouldHoldForHeavyBonus(c: AiContext, unit: Dict, centroid: V, targetPos: V | null,
  enemies: Dict, moveInches: number, assignment: Dict, heavyData: HeavyWeaponData): boolean {
  if (!heavyData.has_heavy) return false;
  if (heavyData.total_expected_extra_hits < getParam(c.mem, 'HEAVY_STATIONARY_MIN_BENEFIT')) return false;
  const inHeavyRange = getEnemiesInWeaponRange(c, centroid, heavyData.max_range_inches, enemies);
  if (inHeavyRange.length === 0) return false;
  const distToObj = targetPos !== null ? dist(centroid, targetPos) : Infinity;
  const distToObjInches = distToObj / PIXELS_PER_INCH;
  if (distToObjInches <= moveInches) return false;
  const objPriority = gdFloat(get(assignment, 'score', 0.0));
  if (objPriority >= getParam(c.mem, 'HEAVY_STATIONARY_OBJ_OVERRIDE_SCORE') && distToObjInches <= moveInches * 2) return false;
  const unitId = str(get(unit, 'id', get(get(unit, 'meta', {}), 'id', '')));
  if (unitId !== '' && !isEmpty(getChargeIntent(c, unitId))) return false;
  const unitName = dn(unit, 'unit');
  c.log(gdFormat('AIDecisionMaker: [T7-26] %s has Heavy weapons (%.1f extra expected hits from +1 to hit) — holding stationary (%d targets in %.0f" range, obj %.1f" away)', [
    unitName, heavyData.total_expected_extra_hits, inHeavyRange.length, heavyData.max_range_inches, distToObjInches]));
  for (const w of heavyData.weapons) {
    c.log(gdFormat('  Heavy weapon: %s (%.0f attacks, BS%d+ -> %d+, +%.0f%% hit rate)', [
      w.name, w.attacks, w.bs, gdMax(2, w.bs - 1), w.hit_improvement * 100.0]));
  }
  return true;
}

// ---------------------------------------------------------------- T7-30 half range

export interface HalfRangeWeapon extends Dict { name: unknown; rapid_fire: number; melta: number; half_range_inches: number; full_range_inches: number }
export interface HalfRangeData extends Dict { has_bonus: boolean; best_half_range_inches: number; total_benefit: number; weapons: HalfRangeWeapon[] }

/** _get_unit_half_range_data (:13732) */
export function getUnitHalfRangeData(_c: AiContext, unit: Dict): HalfRangeData {
  const weapons = get(get(unit, 'meta', {}), 'weapons', []) as Dict[];
  const result: HalfRangeData = { has_bonus: false, best_half_range_inches: 0.0, total_benefit: 0.0, weapons: [] };
  let modelCount = getAliveModels(unit).length;
  if (modelCount < 1) modelCount = 1;
  for (const w of weapons) {
    if (lower(get(w, 'type', '')) !== 'ranged') continue;
    const specialRules = lower(get(w, 'special_rules', ''));
    const weaponRange = getWeaponRangeInches(w);
    if (weaponRange <= 0.0) continue;
    const halfRange = weaponRange / 2.0;
    const rf = parseRapidFireValue(specialRules);
    const melta = parseMeltaValue(specialRules);
    if (rf > 0 || melta > 0) {
      result.has_bonus = true;
      result.best_half_range_inches = gdMax(result.best_half_range_inches, halfRange);
      result.total_benefit += (rf + melta) * modelCount;
      result.weapons.push({ name: get(w, 'name', ''), rapid_fire: rf, melta, half_range_inches: halfRange, full_range_inches: weaponRange });
    }
  }
  return result;
}

/** _find_best_half_range_position (:13765) */
export function findBestHalfRangePosition(c: AiContext, centroid: V, enemies: Dict, halfRangeData: HalfRangeData,
  snapshot: Dict = {}, _shooterUnit: Dict = {}): V | null {
  void snapshot; void _shooterUnit; // Godot parameters the body never reads
  if (!halfRangeData.has_bonus) return null;
  let bestTarget: V | null = null;
  let bestScore = 0.0;
  for (const enemyId of Object.keys(enemies)) {
    const enemy = enemies[enemyId] as Dict;
    const enemyCentroid = getUnitCentroid(enemy);
    if (enemyCentroid === null) continue;
    const distPx = dist(centroid, enemyCentroid);
    const distInches = distPx / PIXELS_PER_INCH;
    let benefit = 0.0;
    let applicableHalfRangePx = 0.0;
    for (const w of halfRangeData.weapons) {
      if (distInches <= w.full_range_inches && distInches > w.half_range_inches) {
        benefit += w.rapid_fire + w.melta;
        applicableHalfRangePx = gdMax(applicableHalfRangePx, w.half_range_inches * PIXELS_PER_INCH);
      }
    }
    if (benefit <= 0.0 || applicableHalfRangePx <= 0.0) continue;
    let enemyValue = 1.0;
    if (!isEmpty(snapshot)) {
      const aliveModels = getAliveModels(enemy).length;
      const totalModels = (get(enemy, 'models', []) as unknown[]).length;
      if (totalModels > 0 && aliveModels * 2 < totalModels) enemyValue = 1.5;
    }
    const score = benefit * enemyValue;
    if (score > bestScore) {
      bestScore = score;
      const dir = normalized(sub(enemyCentroid, centroid));
      const marginPx = getParam(c.mem, 'HALF_RANGE_APPROACH_MARGIN_INCHES') * PIXELS_PER_INCH;
      const desiredDistPx = applicableHalfRangePx - marginPx;
      const moveDistancePx = gdMax(0.0, distPx - desiredDistPx);
      bestTarget = add(centroid, mulS(dir, moveDistancePx));
    }
  }
  return bestScore >= getParam(c.mem, 'HALF_RANGE_MIN_BENEFIT') ? bestTarget : null;
}

// ---------------------------------------------------------------- MOV-1 range

export interface EnemyInRange extends Dict { enemy_id: string; enemy_centroid: V; distance_inches: number }

/** _get_enemies_in_weapon_range (:13823) */
export function getEnemiesInWeaponRange(_c: AiContext, centroid: V, maxWeaponRange: number, enemies: Dict): EnemyInRange[] {
  const inRange: EnemyInRange[] = [];
  if (maxWeaponRange <= 0.0) return inRange;
  const rangePx = maxWeaponRange * PIXELS_PER_INCH;
  for (const enemyId of Object.keys(enemies)) {
    const enemyCentroid = getUnitCentroid(enemies[enemyId] as Dict);
    if (enemyCentroid === null) continue;
    const d = dist(centroid, enemyCentroid);
    if (d <= rangePx) inRange.push({ enemy_id: enemyId, enemy_centroid: enemyCentroid, distance_inches: d / PIXELS_PER_INCH });
  }
  return inRange;
}

/** _clamp_move_for_weapon_range (:13843). Appends to _move_shape_notes (c.mem.persist.moveShapeNotes). */
export function clampMoveForWeaponRange(c: AiContext, centroid: V, moveVector: V, maxWeaponRange: number,
  enemies: Dict, unitName: string): V {
  if (maxWeaponRange <= 0.0) return moveVector;
  const rangePx = maxWeaponRange * PIXELS_PER_INCH;
  const proposedPos = add(centroid, moveVector);
  const enemiesInRange = getEnemiesInWeaponRange(c, centroid, maxWeaponRange, enemies);
  if (enemiesInRange.length === 0) return moveVector;
  let keeps = false;
  for (const e of enemiesInRange) {
    if (dist(proposedPos, e.enemy_centroid) <= rangePx) {
      keeps = true;
      break;
    }
  }
  if (keeps) return moveVector;
  let nearestEnemyPos: V | null = null;
  let nearestDist = Infinity;
  for (const e of enemiesInRange) {
    const d = dist(centroid, e.enemy_centroid);
    if (d < nearestDist) {
      nearestDist = d;
      nearestEnemyPos = e.enemy_centroid;
    }
  }
  if (nearestEnemyPos === null) return moveVector;
  let low = 0.0;
  let high = 1.0;
  let bestFraction = 0.0;
  for (let i = 0; i < 8; i++) {
    const mid = (low + high) / 2.0;
    const testPos = add(centroid, mulS(moveVector, mid));
    if (dist(testPos, nearestEnemyPos) <= rangePx) {
      bestFraction = mid;
      low = mid;
    } else high = mid;
  }
  if (bestFraction <= 0.05) {
    c.log(gdFormat('AIDecisionMaker: %s would lose all shooting targets — clamping to zero movement', [unitName]));
    return { x: 0, y: 0 };
  }
  const clamped = mulS(moveVector, bestFraction);
  c.log(gdFormat('AIDecisionMaker: %s movement clamped to %.0f%% to stay within %.0f" weapon range of nearest enemy', [unitName, bestFraction * 100.0, maxWeaponRange]));
  c.mem.persist.moveShapeNotes.push(gdFormat('Shortened to %.0f%% so an enemy stays within its %.0f" weapon range', [bestFraction * 100.0, maxWeaponRange]));
  return clamped;
}

/** _find_firing_position_toward_objective (:13911) */
export function findFiringPositionTowardObjective(_c: AiContext, centroid: V, objectivePos: V, maxWeaponRange: number,
  enemiesInRange: readonly EnemyInRange[], moveInches: number): V | null {
  if (enemiesInRange.length === 0 || maxWeaponRange <= 0.0) return null;
  const rangePx = maxWeaponRange * PIXELS_PER_INCH;
  const movePx = moveInches * PIXELS_PER_INCH;
  const dirToObj = dist(centroid, objectivePos) > 1.0 ? normalized(sub(objectivePos, centroid)) : ZERO_V;
  if (veq(dirToObj, ZERO_V)) return null;
  let nearestEnemyPos: V | null = null;
  let nearestDist = Infinity;
  for (const e of enemiesInRange) {
    const d = dist(centroid, e.enemy_centroid);
    if (d < nearestDist) {
      nearestDist = d;
      nearestEnemyPos = e.enemy_centroid;
    }
  }
  if (nearestEnemyPos === null) return null;
  let bestPos: V | null = null;
  let bestProgress = -Infinity;
  for (let i = 0; i < 9; i++) {
    const angleOffset = degToRad(-90.0 + i * 22.5);
    const rotatedDir = rotatedV(dirToObj, angleOffset);
    const candidatePos = add(centroid, mulS(rotatedDir, gdMin(movePx, dist(centroid, objectivePos))));
    let keeps = false;
    for (const e of enemiesInRange) {
      if (dist(candidatePos, e.enemy_centroid) <= rangePx) {
        keeps = true;
        break;
      }
    }
    if (keeps) {
      const progress = dot(sub(candidatePos, centroid), dirToObj);
      if (progress > bestProgress) {
        bestProgress = progress;
        bestPos = candidatePos;
      }
    }
  }
  return bestPos;
}

/** _should_hold_for_shooting (:13969) */
export function shouldHoldForShooting(c: AiContext, unit: Dict, centroid: V, targetPos: V | null,
  maxWeaponRange: number, enemies: Dict, moveInches: number, assignment: Dict): boolean {
  if (maxWeaponRange <= 0.0) return false;
  if (isMeleeFocusedUnit(unit)) return false;
  const enemiesInRange = getEnemiesInWeaponRange(c, centroid, maxWeaponRange, enemies);
  if (enemiesInRange.length === 0) return false;
  const distToObj = targetPos !== null ? dist(centroid, targetPos) : Infinity;
  const distToObjInches = distToObj / PIXELS_PER_INCH;
  if (distToObjInches <= moveInches) return false;
  const objPriority = gdFloat(get(assignment, 'score', 0.0));
  const turnsToReach = moveInches > 0 ? gdMax(1.0, Math.ceil(distToObjInches / moveInches)) : 99.0;
  if (objPriority >= 10.0 && turnsToReach <= 2) return false;
  const direction = targetPos !== null ? normalized(sub(targetPos, centroid)) : ZERO_V;
  const moveVector = mulS(mulS(direction, moveInches), PIXELS_PER_INCH);
  const proposedPos = add(centroid, moveVector);
  const rangePx = maxWeaponRange * PIXELS_PER_INCH;
  let keeps = false;
  for (const e of enemiesInRange) {
    if (dist(proposedPos, e.enemy_centroid) <= rangePx) {
      keeps = true;
      break;
    }
  }
  if (keeps) return false;
  const hr = getUnitHalfRangeData(c, unit);
  if (hr.has_bonus && hr.total_benefit >= getParam(c.mem, 'HALF_RANGE_MIN_BENEFIT')) {
    let wouldBenefit = false;
    for (const e of enemiesInRange) {
      for (const w of hr.weapons) {
        if (e.distance_inches > w.half_range_inches && e.distance_inches <= w.full_range_inches) {
          wouldBenefit = true;
          break;
        }
      }
      if (wouldBenefit) break;
    }
    if (wouldBenefit) {
      c.log(gdFormat('AIDecisionMaker: [T7-30] %s has Rapid Fire/Melta weapons (benefit=%.1f) — not holding, advancing toward half range', [dn(unit, 'unit'), hr.total_benefit]));
      return false;
    }
  }
  c.log(gdFormat('AIDecisionMaker: %s has %d enemies in weapon range (max %.0f") — holding for shooting rather than moving to distant objective (%.1f" away, %d turns)', [
    dn(unit, 'unit'), enemiesInRange.length, maxWeaponRange, distToObjInches, gdInt(turnsToReach)]));
  return true;
}

/** _nearest_objective_pos (:14048). `pos` null (Vector2.INF) finds nothing. */
export function nearestObjectivePos(_c: AiContext, pos: V | null, objectives: readonly V[]): V | null {
  let best: V | null = null;
  let bestDist = Infinity;
  if (pos === null) return null;
  for (const objPos of objectives) {
    const d = dist(pos, objPos);
    if (d < bestDist) {
      bestDist = d;
      best = objPos;
    }
  }
  return best;
}

// ---------------------------------------------------------------- T7-11

/** _get_closest_enemy_distance_inches (:14062): -1.0 when there is no enemy. */
export function getClosestEnemyDistanceInches(_c: AiContext, pos: V, enemies: Dict): number {
  let minDist = Infinity;
  for (const eid of Object.keys(enemies)) {
    const ec = getUnitCentroid(enemies[eid] as Dict);
    if (ec !== null) {
      const d = dist(pos, ec) / PIXELS_PER_INCH;
      minDist = gdMin(minDist, d);
    }
  }
  return minDist !== Infinity ? minDist : -1.0;
}

/** _get_lone_operative_safe_position (:14073) */
export function getLoneOperativeSafePosition(_c: AiContext, centroid: V, moveInches: number, enemies: Dict,
  _objectives: readonly V[], preferredTarget: V | null): V | null {
  const safeDistPx = 12.5 * PIXELS_PER_INCH;
  const movePx = moveInches * PIXELS_PER_INCH;
  const enemyPositions: V[] = [];
  for (const eid of Object.keys(enemies)) {
    const ec = getUnitCentroid(enemies[eid] as Dict);
    if (ec !== null) enemyPositions.push(ec);
  }
  if (enemyPositions.length === 0) return null;
  let closestEnemyPos: V | null = null;
  let closestDist = Infinity;
  for (const ep of enemyPositions) {
    const d = dist(centroid, ep);
    if (d < closestDist) {
      closestDist = d;
      closestEnemyPos = ep;
    }
  }
  if (closestEnemyPos === null) return null;
  const retreatDir = normalized(sub(centroid, closestEnemyPos));
  const candidates: V[] = [];
  const angles = [0.0, degToRad(30), degToRad(-30), degToRad(60), degToRad(-60)];
  for (const angle of angles) {
    const dir = rotatedV(retreatDir, angle);
    const cand = add(centroid, mulS(dir, movePx));
    const candidate = vec(clampD(cand.x, BASE_MARGIN_PX, BOARD_WIDTH_PX - BASE_MARGIN_PX), clampD(cand.y, BASE_MARGIN_PX, BOARD_HEIGHT_PX - BASE_MARGIN_PX));
    let isSafe = true;
    for (const ep of enemyPositions) {
      if (dist(candidate, ep) < safeDistPx) {
        isSafe = false;
        break;
      }
    }
    if (isSafe) candidates.push(candidate);
  }
  if (candidates.length === 0) return null;
  if (preferredTarget !== null) {
    let best = candidates[0];
    let bestObjDist = dist(candidates[0], preferredTarget);
    for (const cnd of candidates) {
      const d = dist(cnd, preferredTarget);
      if (d < bestObjDist) {
        bestObjDist = d;
        best = cnd;
      }
    }
    return best;
  }
  return candidates[0];
}

/** GDScript clamp() (Variant: float). */
function clampD(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** _get_nearest_enemy_centroid (:14141) */
export function getNearestEnemyCentroid(_c: AiContext, pos: V, enemies: Dict): V | null {
  let bestPos: V | null = null;
  let bestDist = Infinity;
  for (const eid of Object.keys(enemies)) {
    const ec = getUnitCentroid(enemies[eid] as Dict);
    if (ec !== null) {
      const d = dist(pos, ec);
      if (d < bestDist) {
        bestDist = d;
        bestPos = ec;
      }
    }
  }
  return bestPos;
}

/** _get_obj_eval_by_id (:14155) */
export function getObjEvalById(_c: AiContext, evaluations: readonly Dict[], objId: string): Dict {
  for (const ev of evaluations) if (ev.id === objId) return ev;
  return {};
}

/** _find_best_remaining_objective (:14161). `supportCounts` / `allowedIds`: plain objects or Maps keyed by objective id. */
export function findBestRemainingObjective(c: AiContext, centroid: V, objEvaluations: readonly ObjectiveEvaluation[], _enemies: Dict,
  unit: Dict, snapshot: Dict, _player: number, supportCounts: Dict | Map<string, unknown> = {},
  allowedIds: Dict | Map<string, unknown> = {}): Dict {
  let bestScore = -Infinity;
  let best: Dict = {};
  const unitOc = gdIntV(get(get(get(unit, 'meta', {}), 'stats', {}), 'objective_control', 1));
  const hasRanged = unitHasRangedWeapons(unit);
  const stackPenalty = getParam(c.mem, 'SUPPORT_STACK_PENALTY');
  for (const ev of objEvaluations) {
    if (!isEmpty(allowedIds) && !has(allowedIds, ev.id)) continue;
    const d = dist(centroid, ev.position);
    const distInches = d / PIXELS_PER_INCH;
    let score = gdFloat(ev.priority);
    score -= distInches * 0.5;
    if (['contested', 'held_threatened', 'enemy_weak'].includes(ev.state)) score += 3.0;
    if (ev.state === 'held_safe' && gdFloat(get(ev, 'enemy_nearby', 0)) > 0) score += 2.0;
    if (hasRanged && gdFloat(get(ev, 'enemy_nearby', 0)) > 0) score += 1.5;
    const committed = gdIntV(get(supportCounts, ev.id, 0));
    if (committed > 0) score -= committed * stackPenalty;
    if (score > bestScore) {
      bestScore = score;
      let action = 'move';
      let reason = 'supporting nearby objective';
      if (committed > 0) reason = gdFormat('reinforcing %s (%d unit%s already committed)', [ev.id, committed, committed === 1 ? '' : 's']);
      let atObjective = unitHasModelInControlRange(c, unit, ev.position);
      if (getParam(c.mem, 'FIX_OBJ_AREA_HOLD') >= 0.5) {
        const oahAt = unitOnObjective(c, unit, ev.position, snapshot);
        if (oahAt !== atObjective) {
          c.log(gdFormat('AIDecisionMaker: [FIX_OBJ_AREA_HOLD] %s support_hold %s old=%s new=%s', [
            dn(unit, str(get(unit, 'id', ''))), str(ev.id), str(atObjective), str(oahAt)]));
        }
        atObjective = oahAt;
      }
      if (atObjective) {
        action = 'hold';
        reason = 'already at objective';
      }
      best = { objective_id: ev.id, objective_pos: ev.position, action, score, reason, distance: d, unit_oc: unitOc };
    }
  }
  return best;
}
