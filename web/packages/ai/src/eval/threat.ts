// Threat, hidden and screen-geometry helpers of AIDecisionMaker.gd:
//   _get_faction_aggression / _get_player_faction_name / _is_melee_seeker (:2854-2968)
//   _estimate_unit_ranged_strength (:25929-25957)
//   _count_unit_ranged_shots / _estimate_unit_value (:28041-28090)
//   _get_player_cp_from_snapshot (:28401-28406)
//   screen gap geometry, deep-strike denial radius, 13.09 hidden wrappers,
//   overwatch exposure, enemy threat ranges, position threat, safer position
//   (:28429-29058).
// Not here: _is_melee_focused_unit / _unit_has_real_melee_weapon (util.ts),
// _get_max_weapon_range (phases/formations.ts), _nearest_objective_pos (eval/shoot-range.ts).
//
// Godot's TerrainManager reach-ins go through c.terrain (isModelHidden /
// detectionRangeBaseInches, the engine's 13.09 port). GameConstants is 11th
// edition: engagement range 2", reinforcement stand-off 8".

import { add, clamp, dist, dot, length, mulS, normalized, sub, vec, veq, gdMax, type V } from '@w40k/engine/compat';
import { gdFormat, isValidFloat, isValidInt, toFloat, toInt } from '@w40k/engine/compat';
import { godotDefect } from '@w40k/engine/engine';
import { UnitStatus } from '@w40k/engine/state';
import type { AiContext } from '../context.ts';
import { gdFloat, gdInt, get, isEmpty, truthy, type Dict } from '../gd.ts';
import { getParam } from '../params.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { BOARD_HEIGHT_PX, BOARD_WIDTH_PX, PIXELS_PER_INCH, dn, isMeleeFocusedUnit, unitHasMeleeWeapons, unitHasRangedWeapons } from '../util.ts';
import { getAliveModels, getUnitCentroid, parseAverageDamage } from './damage.ts';
import { getMaxWeaponRange } from '../phases/formations.ts';
import { nearestObjectivePos } from './shoot-range.ts';

const BASE_MARGIN_PX = AI_CONSTS.BASE_MARGIN_PX.value as number;
const THREAT_CLOSE_MELEE_DISTANCE_INCHES = AI_CONSTS.THREAT_CLOSE_MELEE_DISTANCE_INCHES.value as number;
/** GameConstants.engagement_range_inches() (11e). */
const ENGAGEMENT_RANGE_INCHES_11E = 2.0;
/** GameConstants.reinforcement_min_enemy_distance_inches() (11e). */
const REINFORCEMENT_MIN_ENEMY_DISTANCE_INCHES_11E = 8.0;

const lower = (v: unknown): string => String(v ?? '').toLowerCase();
const metaOf = (u: unknown): Dict => get(u, 'meta', {}) as Dict;
const statsOf = (u: unknown): Dict => get(metaOf(u), 'stats', {}) as Dict;
const weaponsOf = (u: unknown): Dict[] => get(metaOf(u), 'weapons', []) as Dict[];
const keywordsOf = (u: unknown): unknown[] => get(metaOf(u), 'keywords', []) as unknown[];
/** GDScript `w.get(k, d)` used as a String (the weapon data stores strings). */
const sField = (w: Dict, k: string, d: string): string => {
  const v = get(w, k, d);
  return typeof v === 'string' ? v : String(v);
};

// ---------------------------------------------------------------- faction / classifiers

/** AI5-ORK-AGGRESSION: the Orks' faction aggression in new games. */
export const ORK_AGGRESSION_FIXED = 2.2;

/** _get_faction_aggression */
export function getFactionAggression(c: AiContext, snapshot: Dict, player: number): number {
  const faction = getPlayerFactionName(c, snapshot, player).toUpperCase();
  if (faction.includes('ORK')) {
    const agg = getParam(c.mem, 'FACTION_AGGRESSION_ORKS');
    // GODOT DEFECT AI5-ORK-AGGRESSION (switch; AI quality, not a rule): Orks take more risks. Fixed = 2.2 in place of
    // Godot's 1.2 (a lower charge bar, ganging up from the first charge); a profile / config value still wins.
    return agg === AI_CONSTS.FACTION_AGGRESSION_ORKS.value && !godotDefect(c.engine, 'AI5-ORK-AGGRESSION') ? ORK_AGGRESSION_FIXED : agg;
  }
  else if (faction.includes('CUSTODES') || faction.includes('ADEPTUS CUSTODES')) return getParam(c.mem, 'FACTION_AGGRESSION_CUSTODES');
  else if (faction.includes('WORLD EATER')) return getParam(c.mem, 'FACTION_AGGRESSION_WORLD_EATERS');
  else if (faction.includes('KHORNE')) return getParam(c.mem, 'FACTION_AGGRESSION_KHORNE');
  return getParam(c.mem, 'FACTION_AGGRESSION_DEFAULT');
}

/** _get_player_faction_name */
export function getPlayerFactionName(_c: AiContext, snapshot: Dict, player: number): string {
  const config = get(get(snapshot, 'meta', {}), 'game_config', {});
  const armyName = get(config, `player${player}_army`, '');
  if (armyName !== '') return String(armyName);
  const units = get(snapshot, 'units', {}) as Dict;
  for (const uid of Object.keys(units)) {
    const unit = units[uid];
    if (gdInt(get(unit, 'owner', 0)) !== player) continue;
    for (const kw of keywordsOf(unit)) {
      const k = String(kw).toUpperCase();
      if (k === 'ORKS' || k === 'ORK') return 'Orks';
      if (k === 'WORLD EATERS') return 'World Eaters';
    }
    const faction = get(metaOf(unit), 'faction_keyword', '');
    if (faction !== '') return String(faction);
  }
  return '';
}

/** _is_melee_seeker (SOAK-5): only melee-FOCUSED units seek. */
export function isMeleeSeeker(_c: AiContext, unit: Dict): boolean {
  return isMeleeFocusedUnit(unit);
}

/** _get_player_cp_from_snapshot */
export function getPlayerCpFromSnapshot(_c: AiContext, snapshot: Dict, player: number): number {
  const players = get(snapshot, 'players', {});
  // players.get(str(player), players.get(player, {})): a JSON snapshot only has string keys.
  const pd = get(players, String(player), {});
  return gdInt(get(pd, 'cp', 0));
}

// ---------------------------------------------------------------- unit value / volume

/**
 * The BS the AI's ranged-strength heuristic (_estimate_unit_ranged_strength) rates a weapon at.
 * Godot reads `bs` ("4+" when absent) and takes 4 unless the text has a "+"; the army data carries
 * `ballistic_skill` ("2", no "+"), so every unit rated as BS 4+.
 * Fixed: `ballistic_skill`, then `bs`, with or without the "+"; a value that is not a number 1-6 (e.g. a
 * Torrent weapon's "N/A") keeps Godot's 4.
 */
// GODOT DEFECT AI1-2 (copied; fix plan .llm/defect-fix-plan.md): reads `bs`, but weapons carry `ballistic_skill`.
export function rangedStrengthBs(w: Dict, fixed: boolean): number {
  if (!fixed) {
    const bsStr = sField(w, 'bs', '4+');
    return bsStr.includes('+') ? toInt(bsStr.replaceAll('+', '')) : 4;
  }
  const raw = get(w, 'ballistic_skill', null) ?? get(w, 'bs', null);
  const n = Number.parseInt(String(raw ?? '').replaceAll('+', '').trim(), 10);
  return Number.isInteger(n) && n >= 1 && n <= 6 ? n : 4;
}

/** Is AI1-2 fixed for this AI (its engine context's switch)? A ctx-less caller (`undefined`) plays Godot's. */
export function ai12Fixed(c: AiContext | undefined): boolean {
  // GODOT DEFECT AI1-2: the switch of every _estimate_unit_ranged_strength copy (threat.ts, eval/melee.ts, reactive/window.ts).
  return c?.engine !== undefined && !godotDefect(c.engine, 'AI1-2');
}

/** _estimate_unit_ranged_strength (`fixBs`: AI1-2 fixed, the BS from `ballistic_skill`; default: this context's switch) */
export function estimateUnitRangedStrength(c: AiContext | undefined, unit: Dict, fixBs = ai12Fixed(c)): number {
  let total = 0.0;
  const modelCount = getAliveModels(unit).length;
  if (modelCount === 0) return 0.0;
  for (const w of weaponsOf(unit)) {
    if (lower(get(w, 'type', '')) !== 'ranged') continue;
    const attacks = parseAverageDamage(String(get(w, 'attacks', '1')));
    const avgDamage = parseAverageDamage(sField(w, 'damage', '1'));
    const bs = rangedStrengthBs(w, fixBs);
    const hitProb = gdMax(0.0, (7.0 - bs) / 6.0);
    const woundProb = 0.5;
    const saveProb = 0.5;
    total += attacks * hitProb * woundProb * saveProb * avgDamage * modelCount;
  }
  return total;
}

/** _count_unit_ranged_shots */
export function countUnitRangedShots(_c: AiContext, unit: Dict): number {
  let total = 0.0;
  const modelCount = getAliveModels(unit).length;
  for (const w of weaponsOf(unit)) {
    if (lower(get(w, 'type', '')) !== 'ranged') continue;
    const a = sField(w, 'attacks', '1');
    let attacks = 0.0;
    if (isValidFloat(a)) attacks = toFloat(a);
    else if (isValidInt(a)) attacks = toFloat(a);
    else if (a.toLowerCase().includes('d')) attacks = parseAverageDamage(a);
    else attacks = 1.0;
    total += attacks * modelCount;
  }
  return total;
}

/** _estimate_unit_value */
export function estimateUnitValue(_c: AiContext, unit: Dict): number {
  const woundsPerModel = gdInt(get(statsOf(unit), 'wounds', 1));
  const aliveCount = getAliveModels(unit).length;
  let value = aliveCount * woundsPerModel * 0.5;
  for (const kw of keywordsOf(unit)) {
    const k = String(kw).toUpperCase();
    if (k === 'CHARACTER') value += 3.0;
    else if (k === 'VEHICLE') value += 2.0;
    else if (k === 'MONSTER') value += 2.0;
  }
  return value;
}

// ---------------------------------------------------------------- screen gap geometry (F006)

/** _widest_enemy_base_inches */
export function widestEnemyBaseInches(_c: AiContext, enemies: Dict): number {
  let widest = 0.0;
  for (const eid of Object.keys(enemies)) {
    for (const m of get(enemies[eid], 'models', []) as Dict[]) {
      if (!truthy(get(m, 'alive', true))) continue;
      const d = gdInt(get(m, 'base_mm', 32)) / 25.4;
      if (d > widest) widest = d;
    }
  }
  return widest > 0.0 ? widest : 32.0 / 25.4;
}

/** _unit_base_mm */
export function unitBaseMm(_c: AiContext, unit: Dict): number {
  for (const m of get(unit, 'models', []) as Dict[]) {
    if (truthy(get(m, 'alive', true))) return gdInt(get(m, 'base_mm', 32));
  }
  return 32;
}

/** _screen_max_model_spacing_px */
export function screenMaxModelSpacingPx(c: AiContext, unit: Dict, enemies: Dict): number {
  const screenerRadiusIn = unitBaseMm(c, unit) / 25.4 / 2.0;
  const moverDiameterIn = widestEnemyBaseInches(c, enemies);
  return (screenerRadiusIn * 2.0 + moverDiameterIn) * PIXELS_PER_INCH;
}

/** _screen_widest_passable_gap_inches: widest hole (inches) or -1.0 when the line seals. */
export function screenWidestPassableGapInches(c: AiContext, positions: readonly V[], unit: Dict, enemies: Dict): number {
  if (positions.length < 2) return -1.0;
  const maxSealPx = screenMaxModelSpacingPx(c, unit, enemies);
  let worst = -1.0;
  for (let i = 0; i < positions.length; i++) {
    let nearest = Infinity;
    for (let j = 0; j < positions.length; j++) {
      if (i === j) continue;
      const d = dist(positions[i], positions[j]);
      if (d < nearest) nearest = d;
    }
    if (nearest !== Infinity && nearest > maxSealPx) {
      const gapIn = (nearest - maxSealPx) / PIXELS_PER_INCH;
      if (gapIn > worst) worst = gapIn;
    }
  }
  return worst;
}

// ---------------------------------------------------------------- deep-strike denial (F007)

const WS = '[\\t\\n\\v\\f\\r ]';
// PCRE2 (Godot RegEx) on the lowered text; \s spelled out as ASCII whitespace (no UCP).
const RE_INGRESS = new RegExp(`(?:more than|further than|at least|greater than)${WS}*(\\d+(?:\\.\\d+)?)${WS}*(?:"|''|inch|in\\b)`);

/** _ability_ingress_distance_inches: advertised stand-off of an ingress/deep strike ability, -1.0 if none. */
export function abilityIngressDistanceInches(_c: AiContext, text: string): number {
  const t = text.toLowerCase();
  if (!(t.includes('deep strike') || t.includes('ingress') || t.includes('set up'))) return -1.0;
  const m = RE_INGRESS.exec(t);
  if (m === null) return -1.0;
  const v = toFloat(m[1]);
  if (v < 3.0 || v > 12.0) return -1.0;
  return v;
}

/** _deep_strike_denial_radius_px */
export function deepStrikeDenialRadiusPx(c: AiContext, snapshot: Dict, player: number): number {
  const pinned = getParam(c.mem, 'DEEP_STRIKE_DENIAL_RANGE_PX', -1.0);
  if (pinned > 0.0) return pinned;
  const coreInches = REINFORCEMENT_MIN_ENEMY_DISTANCE_INCHES_11E;
  let bestInches = coreInches;
  let advertiser = '';
  const units = get(snapshot, 'units', {}) as Dict;
  for (const uid of Object.keys(units)) {
    const u = units[uid];
    if (gdInt(get(u, 'owner', 0)) === player) continue;
    if (get(u, 'status', 0) !== UnitStatus.IN_RESERVES) continue;
    for (const ab of get(metaOf(u), 'abilities', []) as unknown[]) {
      let txt = '';
      if (typeof ab === 'string') txt = ab;
      else if (ab !== null && typeof ab === 'object' && !Array.isArray(ab)) txt = gdFormat('%s %s', [String(get(ab, 'name', '')), String(get(ab, 'description', ''))]);
      const d = abilityIngressDistanceInches(c, txt);
      if (d > 0.0 && d < bestInches) {
        bestInches = d;
        advertiser = dn(u, uid);
      }
    }
  }
  if (advertiser !== '') c.log(gdFormat('AIDecisionMaker: [F007-SCREEN] denial radius %.0f" -> %.0f" (%s can arrive closer)', [coreInches, bestInches, advertiser]));
  return bestInches * PIXELS_PER_INCH;
}

/** _screen_spacing_px: two denial bubbles of radius R touch at 2R. */
export function screenSpacingPx(c: AiContext, snapshot: Dict, player: number): number {
  return deepStrikeDenialRadiusPx(c, snapshot, player) * 2.0;
}

// ---------------------------------------------------------------- 13.09 hidden (F001-F003)

/** _unit_hidden_eligible (11e) */
export function unitHiddenEligible(_c: AiContext, unit: Dict): boolean {
  const kw = keywordsOf(unit);
  return kw.includes('INFANTRY') || kw.includes('BEASTS') || kw.includes('SWARM');
}

/** _position_would_be_hidden: a probe model of this unit at pos (TerrainManager.is_model_hidden). */
export function positionWouldBeHidden(c: AiContext, unit: Dict, pos: V, baseMm = -1): boolean {
  if (!unitHiddenEligible(c, unit)) return false;
  const probe: Dict = { position: { x: pos.x, y: pos.y }, base_mm: baseMm > 0 ? baseMm : unitBaseMm(c, unit), alive: true };
  return c.terrain.isModelHidden(probe, unit);
}

/** _unit_is_currently_hidden */
export function unitIsCurrentlyHidden(c: AiContext, unit: Dict): boolean {
  if (!unitHiddenEligible(c, unit)) return false;
  for (const m of get(unit, 'models', []) as Dict[]) {
    if (!truthy(get(m, 'alive', true))) continue;
    if (c.terrain.isModelHidden(m, unit)) return true;
  }
  return false;
}

const notDeployedYet = (status: unknown): boolean => status === UnitStatus.UNDEPLOYED || status === UnitStatus.IN_RESERVES;

/** _hidden_immunity_fraction: share of deployed enemy shooters outside detection range of pos. */
export function hiddenImmunityFraction(c: AiContext, unit: Dict, pos: V, enemies: Dict): number {
  const detInches = c.terrain.detectionRangeBaseInches(unit);
  const detPx = detInches * PIXELS_PER_INCH;
  let total = 0;
  let outside = 0;
  for (const eid of Object.keys(enemies)) {
    const enemy = enemies[eid] as Dict;
    if (notDeployedYet(get(enemy, 'status', 0))) continue;
    if (!unitHasRangedWeapons(enemy)) continue;
    const ec = getUnitCentroid(enemy);
    if (ec === null) continue;
    total += 1;
    if (dist(pos, ec) > detPx) outside += 1;
  }
  if (total === 0) return 0.0;
  return outside / total;
}

/** _hidden_gain_value (F001) */
export function hiddenGainValue(c: AiContext, unit: Dict, dest: V, enemies: Dict): number {
  const w = getParam(c.mem, 'WEIGHT_HIDDEN_GAINED');
  if (w <= 0.0) return 0.0;
  if (!positionWouldBeHidden(c, unit, dest)) return 0.0;
  const frac = hiddenImmunityFraction(c, unit, dest, enemies);
  if (frac <= 0.0) return 0.0;
  return w * frac;
}

/** _hidden_forfeit_cost (F002) */
export function hiddenForfeitCost(c: AiContext, shooterUnit: Dict, enemies: Dict): number {
  const p = getParam(c.mem, 'HIDDEN_FORFEIT_PENALTY');
  if (p <= 0.0) return 0.0;
  if (truthy(get(get(shooterUnit, 'flags', {}), 'shot_recently', false))) return 0.0;
  if (!unitIsCurrentlyHidden(c, shooterUnit)) return 0.0;
  const ctr = getUnitCentroid(shooterUnit);
  if (ctr === null) return 0.0;
  const frac = hiddenImmunityFraction(c, shooterUnit, ctr, enemies);
  if (frac <= 0.0) return 0.0;
  return p * frac;
}

/** _target_regains_hidden_soon (F003) */
export function targetRegainsHiddenSoon(c: AiContext, targetUnit: Dict): boolean {
  if (!unitHiddenEligible(c, targetUnit)) return false;
  if (truthy(get(get(targetUnit, 'flags', {}), 'shot_recently', false))) return false;
  for (const m of get(targetUnit, 'models', []) as Dict[]) {
    if (!truthy(get(m, 'alive', true))) continue;
    if (c.terrain.isModelHidden(m, targetUnit)) return true;
  }
  return false;
}

// ---------------------------------------------------------------- overwatch exposure (F004)

/** _unit_ranged_shot_volume */
export function unitRangedShotVolume(_c: AiContext, unit: Dict): number {
  let shots = 0.0;
  for (const w of weaponsOf(unit)) {
    if (lower(get(w, 'type', '')) !== 'ranged') continue;
    let a = get(w, 'attacks', '1');
    if (a === null) a = '1';
    shots += parseAverageDamage(typeof a === 'string' ? a : String(a));
  }
  const alive = getAliveModels(unit).length;
  return shots * (alive > 1.0 ? alive : 1.0);
}

/** _overwatch_exposure_penalty (F004): only the INCREASE in overwatch exposure is charged. */
export function overwatchExposurePenalty(c: AiContext, unit: Dict, fromPos: V, toPos: V, enemies: Dict): number {
  void unit;
  const w = getParam(c.mem, 'OVERWATCH_EXPOSURE_PENALTY');
  if (w <= 0.0) return 0.0;
  const bandPx = getParam(c.mem, 'OVERWATCH_RANGE_INCHES') * PIXELS_PER_INCH;
  const refRaw = getParam(c.mem, 'OVERWATCH_SHOTS_REFERENCE');
  const reference = refRaw > 1.0 ? refRaw : 1.0;
  let newlyExposedShots = 0.0;
  for (const eid of Object.keys(enemies)) {
    const enemy = enemies[eid] as Dict;
    if (notDeployedYet(get(enemy, 'status', 0))) continue;
    if (truthy(get(get(enemy, 'flags', {}), 'battle_shocked', false))) continue;
    if (!unitHasRangedWeapons(enemy)) continue;
    const ec = getUnitCentroid(enemy);
    if (ec === null) continue;
    const wasInBand = dist(fromPos, ec) <= bandPx;
    const willBeInBand = dist(toPos, ec) <= bandPx;
    if (willBeInBand && !wasInBand) newlyExposedShots += unitRangedShotVolume(c, enemy);
  }
  if (newlyExposedShots <= 0.0) return 0.0;
  return w * (newlyExposedShots / reference);
}

// ---------------------------------------------------------------- enemy threat ranges (AI-TACTIC-4)

export interface ThreatEntry extends Dict {
  unit_id: string;
  centroid: V;
  charge_threat_px: number;
  shoot_threat_px: number;
  has_melee: boolean;
  has_ranged: boolean;
  unit_value: number;
}

/** _calculate_enemy_threat_data */
export function calculateEnemyThreatData(c: AiContext, enemies: Dict): ThreatEntry[] {
  const out: ThreatEntry[] = [];
  for (const enemyId of Object.keys(enemies)) {
    const enemy = enemies[enemyId] as Dict;
    const ecentroid = getUnitCentroid(enemy);
    if (ecentroid === null) continue;
    const enemyMove = gdFloat(get(statsOf(enemy), 'move', 6));
    const hasMelee = unitHasMeleeWeapons(enemy);
    const hasRanged = unitHasRangedWeapons(enemy);
    const maxShootRange = getMaxWeaponRange(enemy);
    const chargeThreatInches = enemyMove + 12.0 + ENGAGEMENT_RANGE_INCHES_11E;
    out.push({
      unit_id: enemyId,
      centroid: ecentroid,
      charge_threat_px: chargeThreatInches * PIXELS_PER_INCH,
      shoot_threat_px: maxShootRange * PIXELS_PER_INCH,
      has_melee: hasMelee,
      has_ranged: hasRanged,
      unit_value: estimateEnemyThreatLevel(c, enemy),
    });
  }
  return out;
}

/** _estimate_enemy_threat_level (0.3 .. 3.0) */
export function estimateEnemyThreatLevel(_c: AiContext, enemy: Dict): number {
  let value = 1.0;
  const keywords = keywordsOf(enemy);
  const stats = statsOf(enemy);
  let aliveCount = 0;
  for (const model of get(enemy, 'models', []) as Dict[]) if (truthy(get(model, 'alive', true))) aliveCount += 1;
  if (aliveCount >= 10) value += 0.5;
  else if (aliveCount <= 2) value -= 0.2;
  const toughness = gdInt(get(stats, 'toughness', 4));
  const wounds = gdInt(get(stats, 'wounds', 1));
  if (toughness >= 8 || wounds >= 8) value += 0.5;
  if (wounds >= 4) value += 0.3;
  if (keywords.includes('CHARACTER') || keywords.includes('VEHICLE') || keywords.includes('MONSTER')) value += 0.3;
  let bestMeleeScore = 0.0;
  for (const w of weaponsOf(enemy)) {
    if (lower(get(w, 'type', '')) !== 'melee') continue;
    const wAttacks = parseAverageDamage(String(get(w, 'attacks', '1')));
    const sStr = sField(w, 'strength', '4');
    const wStrength = isValidInt(sStr) ? toInt(sStr) : 4;
    const apStr = sField(w, 'ap', '0');
    const apNoDash = apStr.replaceAll('-', '');
    const wAp = isValidInt(apNoDash) ? Math.abs(toInt(apNoDash)) : 0;
    const wDamage = parseAverageDamage(String(get(w, 'damage', '1')));
    const sFactor = 1.0 + (wStrength - 4) * 0.1;
    const apFactor = 1.0 + wAp * 0.15;
    const meleeScore = wAttacks * sFactor * apFactor * wDamage;
    bestMeleeScore = gdMax(bestMeleeScore, meleeScore);
  }
  if (bestMeleeScore >= 10.0) value += 0.5;
  else if (bestMeleeScore >= 6.0) value += 0.3;
  else if (bestMeleeScore >= 3.0) value += 0.2;
  return clamp(value, 0.3, 3.0);
}

export interface PositionThreat extends Dict {
  charge_threat: number;
  shoot_threat: number;
  total_threat: number;
  threats: Dict[];
}

/** _evaluate_position_threat */
export function evaluatePositionThreat(c: AiContext, pos: V, threatData: readonly Dict[], ownUnit: Dict): PositionThreat {
  let chargeThreat = 0.0;
  let shootThreat = 0.0;
  const threats: Dict[] = [];
  const isMeleeFocused = unitHasMeleeWeapons(ownUnit) && !unitHasRangedWeapons(ownUnit);
  const ownKw = keywordsOf(ownUnit);
  const isCharacter = ownKw.includes('CHARACTER') && !ownKw.includes('VEHICLE');
  const characterThreatMult = isCharacter ? 1.5 : 1.0;
  const closeMeleeRangePx = THREAT_CLOSE_MELEE_DISTANCE_INCHES * PIXELS_PER_INCH;
  for (const td of threatData) {
    const d = dist(pos, td.centroid as V);
    const chargePx = td.charge_threat_px as number;
    const shootPx = td.shoot_threat_px as number;
    const unitValue = td.unit_value as number;
    if (truthy(td.has_melee) && d < chargePx) {
      const depth = 1.0 - d / chargePx;
      let chargePenalty = depth * unitValue * getParam(c.mem, 'THREAT_CHARGE_PENALTY');
      if (isMeleeFocused) chargePenalty *= getParam(c.mem, 'THREAT_MELEE_UNIT_IGNORE');
      chargeThreat += chargePenalty;
      threats.push({ enemy_id: td.unit_id, type: 'charge', distance_inches: d / PIXELS_PER_INCH, threat_range_inches: chargePx / PIXELS_PER_INCH, penalty: chargePenalty });
      if (d < closeMeleeRangePx) {
        const closeDepth = 1.0 - d / closeMeleeRangePx;
        let closePenalty = closeDepth * unitValue * getParam(c.mem, 'THREAT_CLOSE_MELEE_PENALTY');
        if (isMeleeFocused) closePenalty *= getParam(c.mem, 'THREAT_MELEE_UNIT_IGNORE');
        chargeThreat += closePenalty;
        threats.push({ enemy_id: td.unit_id, type: 'close_melee', distance_inches: d / PIXELS_PER_INCH, threat_range_inches: THREAT_CLOSE_MELEE_DISTANCE_INCHES, penalty: closePenalty });
      }
    }
    if (truthy(td.has_ranged) && shootPx > 0 && d < shootPx) {
      const depth = 1.0 - d / shootPx;
      const shootPenalty = depth * unitValue * getParam(c.mem, 'THREAT_SHOOTING_PENALTY');
      shootThreat += shootPenalty;
      threats.push({ enemy_id: td.unit_id, type: 'shooting', distance_inches: d / PIXELS_PER_INCH, threat_range_inches: shootPx / PIXELS_PER_INCH, penalty: shootPenalty });
    }
  }
  let totalThreat = chargeThreat + shootThreat;
  totalThreat *= characterThreatMult;
  const ownStats = statsOf(ownUnit);
  const ownToughness = gdInt(get(ownStats, 'toughness', 4));
  const ownWounds = gdInt(get(ownStats, 'wounds', 1));
  if (ownToughness <= 3 || ownWounds <= 1) totalThreat *= getParam(c.mem, 'THREAT_FRAGILE_BONUS');
  return { charge_threat: chargeThreat, shoot_threat: shootThreat, total_threat: totalThreat, threats };
}

/** _is_position_in_charge_threat */
export function isPositionInChargeThreat(_c: AiContext, pos: V, threatData: readonly Dict[]): boolean {
  for (const td of threatData) {
    if (!truthy(td.has_melee)) continue;
    if (dist(pos, td.centroid as V) < (td.charge_threat_px as number)) return true;
  }
  return false;
}

const clampBoard = (p: V): V => vec(clamp(p.x, BASE_MARGIN_PX, BOARD_WIDTH_PX - BASE_MARGIN_PX), clamp(p.y, BASE_MARGIN_PX, BOARD_HEIGHT_PX - BASE_MARGIN_PX));

/** _find_safer_position: a nearby less-threatened destination that still makes progress, else desired. */
export function findSaferPosition(c: AiContext, currentPos: V, desiredPos: V, movePx: number, threatData: readonly Dict[], ownUnit: Dict, objectives: readonly V[], enemies: Dict = {}): V {
  const desiredThreat = evaluatePositionThreat(c, desiredPos, threatData, ownUnit);
  const currentThreat = evaluatePositionThreat(c, currentPos, threatData, ownUnit);
  if (desiredThreat.total_threat <= 0.5 || desiredThreat.total_threat <= currentThreat.total_threat) return desiredPos;
  if (desiredThreat.total_threat - currentThreat.total_threat < 1.0) return desiredPos;
  let moveDir = sub(desiredPos, currentPos);
  const moveDist = length(moveDir);
  if (moveDist < 1.0) return desiredPos;
  moveDir = normalized(moveDir);
  let bestPos = desiredPos;
  let bestScore = -Infinity;
  const perp = vec(-moveDir.y, moveDir.x);
  const candidates: V[] = [desiredPos];
  for (const offsetMult of [1.0, -1.0, 2.0, -2.0]) {
    const offset = mulS(mulS(perp, PIXELS_PER_INCH * 2.0), offsetMult);
    const candidate = clampBoard(add(desiredPos, offset));
    if (dist(currentPos, candidate) <= movePx) candidates.push(candidate);
  }
  for (const fraction of [0.75, 0.5]) {
    const shorter = clampBoard(add(currentPos, mulS(mulS(moveDir, moveDist), fraction)));
    candidates.push(shorter);
    for (const offsetMult of [1.0, -1.0]) {
      const offset = mulS(mulS(perp, PIXELS_PER_INCH * 2.0), offsetMult);
      const combo = clampBoard(add(shorter, offset));
      if (dist(currentPos, combo) <= movePx) candidates.push(combo);
    }
  }
  const targetObj = nearestObjectivePos(c, desiredPos, objectives);
  for (const candidate of candidates) {
    const candThreat = evaluatePositionThreat(c, candidate, threatData, ownUnit);
    let progress = 0.0;
    if (targetObj !== null) {
      const currentDistToObj = dist(currentPos, targetObj);
      const candDistToObj = dist(candidate, targetObj);
      progress = (currentDistToObj - candDistToObj) / PIXELS_PER_INCH;
    }
    let score = progress * 1.5 - candThreat.total_threat;
    if (!isEmpty(enemies)) score += hiddenGainValue(c, ownUnit, candidate, enemies);
    if (score > bestScore) {
      bestScore = score;
      bestPos = candidate;
    }
  }
  if (!veq(bestPos, desiredPos)) {
    const bestThreat = evaluatePositionThreat(c, bestPos, threatData, ownUnit).total_threat;
    c.log(gdFormat('AIDecisionMaker: Threat-adjusted position from (%.0f, %.0f) to (%.0f, %.0f) — threat %.1f -> %.1f', [desiredPos.x, desiredPos.y, bestPos.x, bestPos.y, desiredThreat.total_threat, bestThreat]));
    let shape = 'shifted sideways';
    const along = dot(sub(bestPos, currentPos), moveDir) / moveDist;
    if (along < 0.9 && dist(bestPos, add(currentPos, mulS(mulS(moveDir, moveDist), along))) > PIXELS_PER_INCH) shape = gdFormat('cut to %.0f%% and shifted sideways', [along * 100.0]);
    else if (along < 0.9) shape = gdFormat('cut to %.0f%%', [along * 100.0]);
    c.mem.persist.moveShapeNotes.push(gdFormat('Move %s to stay out of enemy charge/shooting reach (danger %.1f → %.1f)', [shape, desiredThreat.total_threat, bestThreat]));
  }
  return bestPos;
}
