// Expected-damage math of the AI (AIDecisionMaker.gd): _estimate_weapon_damage
// (:18047), _estimate_melee_damage (:19639) and the pure helpers they use from
// the utility block (:24370-25839): weapon parsing, carrier counts, closest
// model distance, invulnerable save, Benefit of Cover, keyword modifiers
// (SHOOT-5), weapon-target efficiency (T7-7).
//
// Parity notes:
//  - Vector2 is float32 in Godot (positions, the closest-pair distance, the
//    cover centroid): built with @w40k/engine/compat f32 helpers; Vector2.angle()
//    is glibc atan2f, ported bit-exactly in src/f32math.ts.
//  - Probabilities come from the engine port of AttackSequence (ISS-014).
//  - get_param / get_param_int go through the resolver, so the reads land in
//    AiMemory exactly as in Godot (decision records list them).
//  - Regexes: Godot RegEx is PCRE2 without UCP, so \s is ASCII whitespace.
//  - 11th edition only (§10 decision 1): cover = +1 to the hit roll, and the 10e
//    WAAAGH! melee bonus never applies (FactionAbilityManager gates it to < 11).
//  - Codex effects inside EffectPrimitives.get_effect_invuln are reached through
//    the optional engine `effectEnv` (undefined = codex-free).
// Oracles: test/damage-goldens.test.ts (40k/tools/parity/export_ai_damage_goldens.gd)
// and test/damage-property.test.ts (tests/test_ai_combat_math_property.gd).

import { gunCopies, gunName } from '@w40k/engine/rules';
import { godotDefectOn } from '@w40k/engine/engine';
import { f, vec, sub, divS, dist, truthy as vTruthy, type V } from '@w40k/engine/compat';
import { isValidFloat, isValidInt, toFloat, toInt } from '@w40k/engine/compat';
import { hitProbability, woundProbability, saveProbability } from '@w40k/engine/attack';
import { getEffectInvuln, hasEffectCover, hasEffectIgnoresCover, type EffectEnv } from '@w40k/engine/effects';
import { isPointInPolygonPx, segmentIntersectsSegmentPx } from '@w40k/engine/geometry';
import type { AiMemory } from '../memory.ts';
import { atan2f } from '../f32math.ts';
import { getParam, getParamInt } from '../params.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { gdContains, gdFloat, gdInt, get, isEmpty, stripEdges, truthy, type Dict } from '../gd.ts';
import { getFnpDamageMultiplier, getOffensiveMultiplierRanged, getUnitFnp, type AbilityEffectsTable } from './abilities.ts';

/** What the damage math needs besides its arguments. */
export interface DamageCtx {
  mem: AiMemory;
  abilityEffects: AbilityEffectsTable;
  /** Engine codex hook env for EffectPrimitives queries; undefined = codex-free. */
  effectEnv?: EffectEnv;
}

type Unit = Dict;
type Weapon = Dict;

const C = AI_CONSTS;
const PIXELS_PER_INCH: number = C.PIXELS_PER_INCH.value;
const CRIT_PROBABILITY: number = C.CRIT_PROBABILITY.value;
const HALF_RANGE_FALLBACK_PROB: number = C.HALF_RANGE_FALLBACK_PROB.value;
const ANTI_TANK_DAMAGE_THRESHOLD: number = C.ANTI_TANK_DAMAGE_THRESHOLD.value;
const ANTI_INFANTRY_DAMAGE_THRESHOLD: number = C.ANTI_INFANTRY_DAMAGE_THRESHOLD.value;
const EFFICIENCY_NEUTRAL: number = C.EFFICIENCY_NEUTRAL.value;
const COVER_WITHIN_AND_BEHIND = C.COVER_TERRAIN_WITHIN_AND_BEHIND.value as readonly string[];
const COVER_WITHIN_ONLY = C.COVER_TERRAIN_WITHIN_ONLY.value as readonly string[];

/** enum WeaponRole / TargetType (AIDecisionMaker.gd:25583). */
export const WeaponRole = { ANTI_TANK: 0, ANTI_INFANTRY: 1, GENERAL_PURPOSE: 2 } as const;
export const TargetType = { VEHICLE_MONSTER: 0, ELITE: 1, HORDE: 2 } as const;

const lowerStr = (v: unknown) => String(v ?? '').toLowerCase();

// ------------------------------------------------------------- models / positions

/** _get_model_position: Vector2 (float32) or null for Vector2.INF (no position). */
export function getModelPosition(model: unknown): V | null {
  const pos = get(model, 'position', null);
  if (pos === null || pos === undefined) return null;
  return vec(gdFloat(get(pos, 'x', 0)), gdFloat(get(pos, 'y', 0)));
}

/** _get_alive_models */
export function getAliveModels(unit: Unit): Dict[] {
  return (get(unit, 'models', []) as Dict[]).filter((m) => truthy(get(m, 'alive', true)));
}

/**
 * _get_unit_centroid: float32 mean of alive positioned models, null when none. One pass with no
 * array or Vector2 allocated per model (speed only): the same models in the same order, the same
 * float32 adds as add(s, getModelPosition(m)), and an own `position: undefined` (getModelPosition
 * null) still adds Infinity.
 */
export function getUnitCentroid(unit: Unit): V | null {
  const models = get(unit, 'models', []) as Dict[];
  let n = 0;
  let sx = 0;
  let sy = 0;
  for (const m of models) {
    if (!truthy(get(m, 'alive', true))) continue;
    const pos = get(m, 'position', null);
    if (pos === null) continue;
    n += 1;
    if (pos === undefined) {
      sx = f(sx + Infinity);
      sy = f(sy + Infinity);
    } else {
      sx = f(sx + f(gdFloat(get(pos, 'x', 0))));
      sy = f(sy + f(gdFloat(get(pos, 'y', 0))));
    }
  }
  if (n === 0) return null;
  return divS({ x: sx, y: sy }, n);
}

/** _model_radius_toward_px: centre-to-edge distance along `direction` (circle / ellipse / box). */
export function modelRadiusTowardPx(baseMm: number, baseType: unknown, dims: unknown, direction: V, rotation = 0.0): number {
  const mmToPx = PIXELS_PER_INCH / 25.4;
  if (baseType === 'oval' || baseType === 'rectangular') {
    const lengthMm = gdFloat(get(dims, 'length', baseMm));
    const widthMm = gdFloat(get(dims, 'width', baseMm * 0.6));
    const angle = atan2f(direction.y, direction.x) - rotation; // Vector2.angle(): glibc atan2f
    if (baseType === 'oval') {
      const a = (lengthMm / 2.0) * mmToPx;
      const b = (widthMm / 2.0) * mmToPx;
      const cosA = Math.cos(angle), sinA = Math.sin(angle);
      const denom = Math.sqrt(a * a * sinA * sinA + b * b * cosA * cosA);
      if (denom < 0.001) return Math.min(a, b);
      return (a * b) / denom;
    }
    const halfL = (lengthMm / 2.0) * mmToPx;
    const halfW = (widthMm / 2.0) * mmToPx;
    const cosA = Math.abs(Math.cos(angle)), sinA = Math.abs(Math.sin(angle));
    if (cosA < 0.001) return halfW;
    if (sinA < 0.001) return halfL;
    return Math.min(halfL / cosA, halfW / sinA);
  }
  return (baseMm / 2.0) * mmToPx;
}

export interface ClosestPair { distance_inches: number; pos_a: V | null; pos_b: V | null }

/** _get_closest_model_pair_info: min edge-to-edge distance between alive positioned models. */
export function getClosestModelPairInfo(unitA: Unit, unitB: Unit): ClosestPair {
  let minDistPx = Infinity;
  let bestA: V | null = null, bestB: V | null = null;
  // Perf (not in Godot): unitB's per-model inputs read once (not per unitA model), and a pair whose
  // lower bound -- centre distance minus both models' largest radius toward ANY direction (maxRadiusPx)
  // -- is already past the running minimum by more than 0.01 px is not measured: its edge distance
  // cannot be < minDistPx, so neither the minimum nor the recorded pair changes (strict <, first wins).
  const bs: Array<{ pb: V; base: number; type: unknown; dims: unknown; rot: number; rmax: number }> = [];
  for (const mb of get(unitB, 'models', []) as Dict[]) {
    if (!truthy(get(mb, 'alive', true))) continue;
    const pb = getModelPosition(mb);
    if (pb === null) continue;
    const base = gdInt(get(mb, 'base_mm', 32)), type = get(mb, 'base_type', 'circular'), dims = get(mb, 'base_dimensions', {});
    bs.push({ pb, base, type, dims, rot: gdFloat(get(mb, 'rotation', 0.0)), rmax: maxRadiusPx(base, type, dims) });
  }
  for (const ma of get(unitA, 'models', []) as Dict[]) {
    if (!truthy(get(ma, 'alive', true))) continue;
    const pa = getModelPosition(ma);
    if (pa === null) continue;
    const baseA = gdInt(get(ma, 'base_mm', 32)), typeA = get(ma, 'base_type', 'circular'), dimsA = get(ma, 'base_dimensions', {});
    const rotA = gdFloat(get(ma, 'rotation', 0.0));
    const rmaxA = maxRadiusPx(baseA, typeA, dimsA);
    for (const b of bs) {
      const pb = b.pb;
      const d = dist(pa, pb);
      if (d - rmaxA - b.rmax > minDistPx + 0.01) continue;
      const direction = sub(pb, pa);
      const ra = modelRadiusTowardPx(baseA, typeA, dimsA, direction, rotA);
      const rb = modelRadiusTowardPx(b.base, b.type, b.dims, { x: -direction.x, y: -direction.y }, b.rot);
      const edge = d - ra - rb;
      if (edge < minDistPx) {
        minDistPx = edge;
        bestA = pa;
        bestB = pb;
      }
    }
  }
  if (minDistPx === Infinity) return { distance_inches: Infinity, pos_a: null, pos_b: null };
  return { distance_inches: Math.max(0.0, minDistPx) / PIXELS_PER_INCH, pos_a: bestA, pos_b: bestB };
}

/**
 * An upper bound on modelRadiusTowardPx(baseMm, baseType, dims, any direction, any rotation): the
 * circle's radius; an oval's longer semi-axis (ab / sqrt(a^2 sin^2 + b^2 cos^2) <= max(a, b) for
 * a, b > 0); a box's half-diagonal (a ray from the centre leaves the box within it). Infinity
 * (no pruning) when the sizes are not finite and positive.
 */
function maxRadiusPx(baseMm: number, baseType: unknown, dims: unknown): number {
  const mmToPx = PIXELS_PER_INCH / 25.4;
  if (baseType === 'oval' || baseType === 'rectangular') {
    const lengthMm = gdFloat(get(dims, 'length', baseMm));
    const widthMm = gdFloat(get(dims, 'width', baseMm * 0.6));
    const hl = (lengthMm / 2.0) * mmToPx;
    const hw = (widthMm / 2.0) * mmToPx;
    if (!(Number.isFinite(hl) && Number.isFinite(hw) && hl > 0 && hw > 0)) return Infinity;
    return baseType === 'oval' ? Math.max(hl, hw) : Math.hypot(hl, hw);
  }
  const r = (baseMm / 2.0) * mmToPx;
  return Number.isFinite(r) ? r : Infinity;
}

/** _get_closest_model_distance_inches */
export function getClosestModelDistanceInches(a: Unit, b: Unit): number {
  return getClosestModelPairInfo(a, b).distance_inches;
}

/** _weapon_carrier_count: alive models that carry the weapon (loadouts, model_profiles, "Nx" wargear), >= 1. */
export function weaponCarrierCount(unit: Unit, weapon: Weapon): number {
  const alive = getAliveModels(unit);
  const aliveCount = alive.length;
  if (aliveCount <= 1) return Math.max(aliveCount, 1);
  const wname = String(get(weapon, 'name', ''));
  if (wname === '') return aliveCount;
  const loadoutKey = lowerStr(get(weapon, 'type', '')) === 'melee' ? 'melee_loadout' : 'ranged_loadout';
  let seen = false, count = 0;
  for (const m of alive) {
    const lo = get(m, loadoutKey, null);
    if (Array.isArray(lo)) {
      seen = true;
      if (lo.includes(wname)) count++;
    }
  }
  if (seen && count > 0) return Math.min(count, aliveCount);

  const profiles = get(get(unit, 'meta', {}), 'model_profiles', {});
  if (profiles !== null && typeof profiles === 'object' && !Array.isArray(profiles) && !isEmpty(profiles)) {
    let profCount = 0, profiled = 0;
    for (const m of alive) {
      const mt = String(get(m, 'model_type', ''));
      if (mt === '' || !Object.hasOwn(profiles, mt)) continue;
      profiled++;
      if ((get((profiles as Dict)[mt], 'weapons', []) as unknown[]).includes(wname)) profCount++;
    }
    if (profiled === aliveCount && profCount > 0) return profCount;
  }

  const wargear = get(get(unit, 'meta', {}), 'wargear', []);
  if (Array.isArray(wargear) && wargear.length > 0) {
    const wl = wname.toLowerCase();
    const wbase = stripEdges(wl.split(' – ')[0].split(' - ')[0]);
    let total = 0, counted = false;
    for (const entry of wargear) {
      const e = stripEdges(String(entry));
      const xi = e.indexOf('x ');
      if (xi <= 0 || !isValidInt(stripEdges(e.slice(0, xi)))) continue;
      counted = true;
      const eName = stripEdges(e.slice(xi + 2)).toLowerCase();
      if (eName === wbase || eName === wl) total += toInt(stripEdges(e.slice(0, xi)));
    }
    if (counted && total > 0) {
      const totalModels = (get(unit, 'models', []) as unknown[]).length;
      if (totalModels > aliveCount && totalModels > 0) total = gdInt(Math.ceil((total * aliveCount) / totalModels));
      return Math.min(Math.max(total, 1), aliveCount);
    }
  }
  return aliveCount;
}

// ------------------------------------------------------------- weapon parsing

/** _get_weapon_range_inches: 0 for melee or unparsable. */
export function getWeaponRangeInches(weapon: Weapon): number {
  let r = String(get(weapon, 'range', '0'));
  if (r.toLowerCase() === 'melee') return 0.0;
  r = stripEdges(r.split('"').join(''));
  if (isValidFloat(r)) return toFloat(r);
  if (isValidInt(r)) return toInt(r);
  return 0.0;
}

/** _parse_average_damage: "1", "D3", "D6+1", "2D6", ... -> mean. */
export function parseAverageDamage(s: string): number {
  if (isValidFloat(s)) return toFloat(s);
  if (isValidInt(s)) return toFloat(s);
  const lower = stripEdges(s.toLowerCase());
  const plus = lower.split('+');
  let base = 0.0, bonus = 0.0;
  if (plus.length >= 2) {
    const b = stripEdges(plus[1]);
    bonus = isValidFloat(b) ? toFloat(b) : 0.0;
  }
  const baseStr = stripEdges(plus[0]);
  let mult = 1.0;
  if (baseStr.indexOf('d') > 0) {
    const d = baseStr.split('d');
    if (d.length === 2) {
      const m = stripEdges(d[0]);
      mult = isValidFloat(m) ? toFloat(m) : 1.0;
      const die = stripEdges(d[1]);
      if (die === '3') base = 2.0;
      else if (die === '6') base = 3.5;
      else base = isValidFloat(die) ? (toFloat(die) + 1.0) / 2.0 : 1.0;
    }
  } else if (baseStr === 'd3') base = 2.0;
  else if (baseStr === 'd6') base = 3.5;
  else base = isValidFloat(baseStr) ? toFloat(baseStr) : 1.0;
  return base * mult + bonus;
}

/** "str(weapon.get(k, d))" with Godot's null -> default fallback used by the estimators. */
export function field(w: Weapon, key: string, dflt: string): string {
  const v = get(w, key, dflt);
  return v === null ? dflt : typeof v === 'string' ? v : String(v);
}

export function parseAp(apStr: string): number {
  if (apStr.startsWith('-')) {
    const n = apStr.slice(1);
    return isValidInt(n) ? toInt(n) : 0;
  }
  return isValidInt(apStr) ? toInt(apStr) : 0;
}

export const intOr = (s: string, d: number): number => (isValidInt(s) ? toInt(s) : d);

const WS = '[\\t\\n\\v\\f\\r ]';
const RE_RAPID = new RegExp(`rapid${WS}*fire${WS}*(\\d+)`);
const RE_MELTA = new RegExp(`melta${WS}*(\\d+)`);
const RE_ANTI = new RegExp(`anti-(\\w+)${WS}+(\\d+)\\+?`, 'g');
const RE_SUSTAINED = new RegExp(`sustained${WS}*hits${WS}*(d?)(\\d+)`);

export function parseRapidFireValue(rulesLower: string): number {
  const m = RE_RAPID.exec(rulesLower);
  return m ? toInt(m[1]) : 0;
}

export function parseMeltaValue(rulesLower: string): number {
  const m = RE_MELTA.exec(rulesLower);
  return m ? toInt(m[1]) : 0;
}

export function parseAntiKeywordData(rulesLower: string): { keyword: string; threshold: number }[] {
  return [...rulesLower.matchAll(RE_ANTI)].map((m) => ({ keyword: m[1].toUpperCase(), threshold: toInt(m[2]) }));
}

export function parseSustainedHitsValue(rulesLower: string): number {
  const m = RE_SUSTAINED.exec(rulesLower);
  if (!m) return 0.0;
  const val = toInt(m[2]);
  if (m[1] === 'd') {
    if (val === 3) return 2.0;
    if (val === 6) return 3.5;
    return (val + 1.0) / 2.0;
  }
  return val;
}

/** _is_within_half_range: 1 inside, -1 outside, 0 unknown. */
export function isWithinHalfRange(distInches: number, rangeInches: number): number {
  if (distInches <= 0.0 || rangeInches <= 0.0) return 0;
  return distInches <= rangeInches / 2.0 ? 1 : -1;
}

// ------------------------------------------------------------- target defences

/** _get_target_invulnerable_save: first alive model's invuln, else meta.stats.invuln, improved by effects. */
export function getTargetInvulnerableSave(ctx: DamageCtx, target: Unit): number {
  let best: number = 0;
  for (const m of get(target, 'models', []) as Dict[]) {
    if (truthy(get(m, 'alive', true))) {
      let inv = get(m, 'invuln', 0);
      if (typeof inv === 'string') inv = isValidInt(inv) ? toInt(inv) : 0;
      if (inv > 0) best = inv;
      break;
    }
  }
  if (best === 0) {
    let s = get(get(get(target, 'meta', {}), 'stats', {}), 'invuln', 0);
    if (typeof s === 'string') s = isValidInt(s) ? toInt(s) : 0;
    if (s > 0) best = s;
  }
  const eff = getEffectInvuln(target, ctx.effectEnv);
  if (eff > 0 && (best === 0 || eff < best)) best = eff;
  return gdInt(best);
}

/** _get_target_wounds_per_model */
export function getTargetWoundsPerModel(target: Unit): number {
  return gdInt(get(get(get(target, 'meta', {}), 'stats', {}), 'wounds', 1));
}

function polygonPx(piece: unknown): V[] {
  let poly = get(piece, 'polygon', []);
  if (poly !== null && typeof poly === 'object' && !Array.isArray(poly) && Array.isArray(get(poly, 'data', null))) poly = get(poly, 'data', []);
  if (!Array.isArray(poly)) return [];
  return poly.map((p) => vec(gdFloat(get(p, 'x', 0)), gdFloat(get(p, 'y', 0))));
}

/** _line_intersects_polygon (:15375) */
export function lineIntersectsPolygon(from: V, to: V, poly: readonly V[]): boolean {
  if (poly.length < 3) return false;
  for (let i = 0; i < poly.length; i++) {
    if (vTruthy(segmentIntersectsSegmentPx(from, to, poly[i], poly[(i + 1) % poly.length]))) return true;
  }
  return isPointInPolygonPx(to, poly as V[]);
}

/**
 * Perf (not in Godot): terrain polygons converted once per piece. A polygon is a pure
 * function of its piece dict, which nothing writes while the AI evaluates cover, and each
 * piece is still converted at its first use (same order, same errors as Godot's per-call
 * conversion). Shared arrays are only read (isPointInPolygonPx / lineIntersectsPolygon).
 */
let polyMemo: Map<object, V[]> | null = null;

function polygonPxMemo(piece: unknown, memo: Map<object, V[]>): V[] {
  if (piece === null || typeof piece !== 'object') return polygonPx(piece);
  let r = memo.get(piece);
  if (r === undefined) memo.set(piece, (r = polygonPx(piece)));
  return r;
}

/** _check_position_has_terrain_cover */
export function checkPositionHasTerrainCover(target: V, shooter: V, features: readonly unknown[], polys: Map<object, V[]> | null = null): boolean {
  for (const piece of features) {
    const type = get(piece, 'type', '');
    const poly = polys === null ? polygonPx(piece) : polygonPxMemo(piece, polys);
    if (poly.length < 3) continue;
    if (COVER_WITHIN_AND_BEHIND.includes(type)) {
      if (isPointInPolygonPx(target, poly)) return true;
      if (lineIntersectsPolygon(shooter, target, poly) && !isPointInPolygonPx(shooter, poly)) return true;
    } else if (COVER_WITHIN_ONLY.includes(type)) {
      if (isPointInPolygonPx(target, poly)) return true;
    }
  }
  return false;
}

const INF_V: V = { x: Infinity, y: Infinity };

/** _target_has_benefit_of_cover: effect / flag cover, else a majority of alive models covered by terrain. */
/**
 * Perf (not in Godot): targetHasBenefitOfCover answers kept for one AI decision (withCoverMemo).
 * Within a decision nothing writes the snapshot (driver/snapshot.ts: decisions are proven
 * write-free), and the answer reads only the target / shooter dicts and the snapshot's terrain,
 * so it is keyed on those objects.
 */
let coverMemo: Map<object, Map<object, Map<object, boolean>>> | null = null;

/** Run one AI decision with targetHasBenefitOfCover answers shared across its calls. */
export function withCoverMemo<T>(fn: () => T): T {
  const prev = coverMemo;
  const prevPoly = polyMemo;
  coverMemo = new Map();
  polyMemo = new Map();
  try {
    return fn();
  } finally {
    coverMemo = prev;
    polyMemo = prevPoly;
  }
}

export function targetHasBenefitOfCover(target: Unit, shooter: Unit, snapshot: Dict): boolean {
  const memo = coverMemo;
  if (memo === null || !isObj(target) || !isObj(shooter) || !isObj(snapshot)) return targetHasBenefitOfCoverUncached(target, shooter, snapshot);
  let bySnap = memo.get(snapshot);
  if (bySnap === undefined) memo.set(snapshot, (bySnap = new Map()));
  let byTarget = bySnap.get(target);
  if (byTarget === undefined) bySnap.set(target, (byTarget = new Map()));
  let r = byTarget.get(shooter);
  if (r === undefined) byTarget.set(shooter, (r = targetHasBenefitOfCoverUncached(target, shooter, snapshot)));
  return r;
}
const isObj = (v: unknown): v is object => v !== null && typeof v === 'object';

function targetHasBenefitOfCoverUncached(target: Unit, shooter: Unit, snapshot: Dict): boolean {
  if (hasEffectCover(target)) return true;
  if (truthy(get(get(target, 'flags', {}), 'in_cover', false))) return true;
  if (isEmpty(shooter)) return false;
  const features = get(get(snapshot, 'board', {}), 'terrain_features', []) as unknown[];
  if (isEmpty(features)) return false;
  const centroid = getUnitCentroid(shooter);
  if (centroid === null) return false;
  let covered = 0, total = 0;
  const polys = polyMemo ?? new Map<object, V[]>();
  for (const m of get(target, 'models', []) as Dict[]) {
    if (!truthy(get(m, 'alive', true))) continue;
    total++;
    const p = getModelPosition(m) ?? INF_V;
    if (p.x === 0 && p.y === 0) continue;
    if (checkPositionHasTerrainCover(p, centroid, features, polys)) covered++;
  }
  if (total === 0) return false;
  return covered > total / 2.0;
}

/** _weapon_ignores_cover */
export function weaponIgnoresCover(weapon: Weapon, shooter: Unit = {}): boolean {
  if (gdContains(lowerStr(get(weapon, 'special_rules', '')), 'ignores cover')) return true;
  return !isEmpty(shooter) && hasEffectIgnoresCover(shooter);
}

// ------------------------------------------------------------- keyword modifiers (SHOOT-5)

export interface KeywordMods { attacks: number; p_hit: number; p_wound: number; p_unsaved: number; damage: number }

/** _apply_weapon_keyword_modifiers: TORRENT, BLAST, RAPID FIRE, MELTA, ANTI, SUSTAINED, LETHAL, DEVASTATING. */
export function applyWeaponKeywordModifiers(weapon: Weapon, target: Unit, attacks: number, pHit: number, pWound: number,
  pUnsaved: number, damage: number, distInches: number, rangeInches: number): KeywordMods {
  const rules = lowerStr(get(weapon, 'special_rules', ''));
  if (gdContains(rules, 'torrent')) pHit = 1.0;
  if (gdContains(rules, 'blast')) {
    const bonus = Math.trunc(getAliveModels(target).length / 5);
    if (bonus > 0) attacks += bonus;
  }
  const rf = parseRapidFireValue(rules);
  if (rf > 0) {
    const h = isWithinHalfRange(distInches, rangeInches);
    if (h === 1) attacks += rf;
    else if (h === 0) attacks += rf * HALF_RANGE_FALLBACK_PROB;
  }
  const melta = parseMeltaValue(rules);
  if (melta > 0) {
    const h = isWithinHalfRange(distInches, rangeInches);
    if (h === 1) damage += melta;
    else if (h === 0) damage += melta * HALF_RANGE_FALLBACK_PROB;
  }
  const keywords = get(get(target, 'meta', {}), 'keywords', []) as unknown[];
  for (const entry of parseAntiKeywordData(rules)) {
    for (const kw of keywords) {
      if (String(kw).toUpperCase() === entry.keyword) {
        const pCrit = (7.0 - entry.threshold) / 6.0;
        const np = (1.0 - pCrit) * pWound + pCrit;
        if (np > pWound) pWound = np;
        break;
      }
    }
  }
  const sustained = parseSustainedHitsValue(rules);
  if (sustained > 0.0 && pHit > 0) attacks *= (pHit + CRIT_PROBABILITY * sustained) / pHit;
  if (gdContains(rules, 'lethal hits') && pHit > 0) pWound = (CRIT_PROBABILITY + (pHit - CRIT_PROBABILITY) * pWound) / pHit;
  if (gdContains(rules, 'devastating wounds') && pWound > 0) pUnsaved = (CRIT_PROBABILITY + (pWound - CRIT_PROBABILITY) * pUnsaved) / pWound;
  return { attacks, p_hit: pHit, p_wound: pWound, p_unsaved: pUnsaved, damage };
}

// ------------------------------------------------------------- efficiency (T7-7)

export function hasAntiVehicleRule(rules: string): boolean {
  return gdContains(rules, 'anti-vehicle') || gdContains(rules, 'anti-monster');
}

export function hasAntiInfantryRule(rules: string): boolean {
  return gdContains(rules, 'anti-infantry');
}

export function weaponAntiKeywordMatchesTarget(rules: string, keywords: readonly unknown[]): boolean {
  return keywords.some((kw) => gdContains(rules, 'anti-' + String(kw).toLowerCase()));
}

/** _classify_weapon_role */
export function classifyWeaponRole(ctx: DamageCtx, weapon: Weapon): number {
  const strengthStr = get(weapon, 'strength', '4') as string;
  const strength = intOr(strengthStr, 4);
  const ap = parseAp(get(weapon, 'ap', '0') as string);
  const damage = parseAverageDamage(get(weapon, 'damage', '1') as string);
  const rules = lowerStr(get(weapon, 'special_rules', ''));
  if (hasAntiVehicleRule(rules)) return WeaponRole.ANTI_TANK;
  if (hasAntiInfantryRule(rules)) return WeaponRole.ANTI_INFANTRY;
  let at = 0;
  if (strength >= getParamInt(ctx.mem, 'ANTI_TANK_STRENGTH_THRESHOLD', C.ANTI_TANK_STRENGTH_THRESHOLD.value)) at += 2;
  if (ap >= getParamInt(ctx.mem, 'ANTI_TANK_AP_THRESHOLD', C.ANTI_TANK_AP_THRESHOLD.value)) at += 1;
  if (damage >= ANTI_TANK_DAMAGE_THRESHOLD) at += 2;
  let ai = 0;
  if (strength <= getParamInt(ctx.mem, 'ANTI_INFANTRY_STRENGTH_CAP', C.ANTI_INFANTRY_STRENGTH_CAP.value)) ai += 1;
  if (damage <= ANTI_INFANTRY_DAMAGE_THRESHOLD) ai += 2;
  if (ap <= 1) ai += 1;
  const attacks = parseAverageDamage(String(get(weapon, 'attacks', '1')));
  if (attacks >= 4 && damage <= 1.5) ai += 1;
  if (gdContains(rules, 'blast')) ai += 1;
  if (gdContains(rules, 'torrent')) ai += 1;
  if (at >= 3) return WeaponRole.ANTI_TANK;
  if (ai >= 3) return WeaponRole.ANTI_INFANTRY;
  return WeaponRole.GENERAL_PURPOSE;
}

/** _classify_target_type */
export function classifyTargetType(target: Unit): number {
  const meta = get(target, 'meta', {});
  const stats = get(meta, 'stats', {});
  const wpm = gdInt(get(stats, 'wounds', 1));
  const t = gdInt(get(stats, 'toughness', 4));
  const n = getAliveModels(target).length;
  for (const kw of get(meta, 'keywords', []) as unknown[]) {
    const k = String(kw).toUpperCase();
    if (k === 'VEHICLE' || k === 'MONSTER') return TargetType.VEHICLE_MONSTER;
  }
  if (t >= 8 && wpm >= 8) return TargetType.VEHICLE_MONSTER;
  if (n >= 5 && wpm <= 1) return TargetType.HORDE;
  if (n >= 8 && wpm <= 2) return TargetType.HORDE;
  if (wpm >= 2) return TargetType.ELITE;
  return TargetType.HORDE;
}

/** _calculate_efficiency_multiplier: role vs target type, damage waste, anti-keyword bonus. */
export function calculateEfficiencyMultiplier(ctx: DamageCtx, weapon: Weapon, target: Unit): number {
  const role = classifyWeaponRole(ctx, weapon);
  const type = classifyTargetType(target);
  const m = ctx.mem;
  const perfect = () => getParam(m, 'EFFICIENCY_PERFECT_MATCH', C.EFFICIENCY_PERFECT_MATCH.value);
  const good = () => getParam(m, 'EFFICIENCY_GOOD_MATCH', C.EFFICIENCY_GOOD_MATCH.value);
  const poor = () => getParam(m, 'EFFICIENCY_POOR_MATCH', C.EFFICIENCY_POOR_MATCH.value);
  let mult: number = EFFICIENCY_NEUTRAL;
  if (role === WeaponRole.ANTI_TANK) {
    mult = type === TargetType.VEHICLE_MONSTER ? perfect() : type === TargetType.ELITE ? good() : poor();
  } else if (role === WeaponRole.ANTI_INFANTRY) {
    mult = type === TargetType.HORDE ? perfect() : type === TargetType.ELITE ? good() : poor();
  }
  const avg = parseAverageDamage(get(weapon, 'damage', '1') as string);
  const wpm = getTargetWoundsPerModel(target);
  if (wpm <= 1.0 && avg > 1.0) {
    if (avg >= ANTI_TANK_DAMAGE_THRESHOLD) mult *= getParam(m, 'DAMAGE_WASTE_PENALTY_HEAVY', C.DAMAGE_WASTE_PENALTY_HEAVY.value);
    else mult *= getParam(m, 'DAMAGE_WASTE_PENALTY_MODERATE', C.DAMAGE_WASTE_PENALTY_MODERATE.value);
  }
  const rules = lowerStr(get(weapon, 'special_rules', ''));
  if (weaponAntiKeywordMatchesTarget(rules, get(get(target, 'meta', {}), 'keywords', []) as unknown[])) {
    mult *= getParam(m, 'ANTI_KEYWORD_BONUS', C.ANTI_KEYWORD_BONUS.value);
  }
  return mult;
}

// ------------------------------------------------------------- estimators

/**
 * _estimate_weapon_damage: expected damage of one weapon profile against a target,
 * range-checked, with cover (11e: +1 to hit), keyword modifiers, the per-model
 * overflow cap, carriers, target FNP, leader offence, times the efficiency multiplier.
 */
export function estimateWeaponDamage(ctx: DamageCtx, weapon: Weapon, target: Unit, snapshot: Dict, shooter: Unit): number {
  const rangeIn = getWeaponRangeInches(weapon);
  let distIn = -1.0;
  if (rangeIn > 0.0 && !isEmpty(shooter)) {
    distIn = getClosestModelDistanceInches(shooter, target);
    if (distIn > rangeIn) return 0.0;
  }
  let attacks = parseAverageDamage(field(weapon, 'attacks', '1'));
  const bsRaw = get(weapon, 'ballistic_skill', get(weapon, 'weapon_skill', '4'));
  const bsStr = bsRaw === null ? '4' : String(bsRaw);
  const bs = intOr(bsStr, 4);
  const strength = intOr(field(weapon, 'strength', '4'), 4);
  const ap = parseAp(field(weapon, 'ap', '0'));
  let damage = parseAverageDamage(field(weapon, 'damage', '1'));
  const stats = get(get(target, 'meta', {}), 'stats', {});
  const toughness = get(stats, 'toughness', 4);
  const save = get(stats, 'save', 4);
  const invuln = getTargetInvulnerableSave(ctx, target);
  let effBs = bs;
  if (targetHasBenefitOfCover(target, shooter, snapshot) && !weaponIgnoresCover(weapon, shooter)) effBs = bs + 1;
  let pHit = hitProbability(effBs);
  let pWound = woundProbability(strength, gdInt(toughness));
  let pUnsaved = 1.0 - saveProbability(gdInt(save), ap, invuln);
  const k = applyWeaponKeywordModifiers(weapon, target, attacks, pHit, pWound, pUnsaved, damage, distIn, rangeIn);
  attacks = k.attacks; pHit = k.p_hit; pWound = k.p_wound; pUnsaved = k.p_unsaved; damage = k.damage;
  const wpm = getTargetWoundsPerModel(target);
  if (wpm > 0) damage = Math.min(damage, wpm);
  let carriers = isEmpty(shooter) ? 1 : weaponCarrierCount(shooter, weapon);
  // GODOT DEFECT GUN-COPIES (copied): one gun of a kind per model. Fixed: a model fires every copy it carries.
  if (!isEmpty(shooter) && !godotDefectOn(snapshot, 'GUN-COPIES')) {
    const first = getAliveModels(shooter)[0];
    if (first !== undefined && lowerStr(get(weapon, 'type', '')) !== 'melee') carriers *= gunCopies(shooter as Dict, String(get(first, 'id', '')), gunName(String(get(weapon, 'name', ''))));
  }
  let raw = attacks * pHit * pWound * pUnsaved * damage * carriers;
  const fnp = getUnitFnp(target);
  if (fnp > 0) raw *= getFnpDamageMultiplier(fnp);
  if (!isEmpty(shooter)) {
    const sid = get(shooter, 'id', '');
    if (sid !== '') {
      const om = getOffensiveMultiplierRanged(ctx.abilityEffects, sid, shooter, get(snapshot, 'units', {}));
      if (om > 1.0) raw *= om;
    }
  }
  return raw * calculateEfficiencyMultiplier(ctx, weapon, target);
}

/**
 * _estimate_melee_damage: the attacker's best melee weapon (keyword modifiers and
 * the overflow cap behind their parameters), else a S-user AP0 D1 fallback, times target FNP.
 */
export function estimateMeleeDamage(ctx: DamageCtx, attacker: Unit, defender: Unit, _snapshot: Dict = {}): number {
  void _snapshot; // Godot's signature takes the snapshot; the melee estimate never reads it
  const weapons = get(get(attacker, 'meta', {}), 'weapons', []) as Weapon[];
  let best = 0.0;
  const aliveAttackers = getAliveModels(attacker).length;
  const dstats = get(get(defender, 'meta', {}), 'stats', {});
  const tT = gdInt(get(dstats, 'toughness', 4));
  const tSave = gdInt(get(dstats, 'save', 4));
  const tInv = getTargetInvulnerableSave(ctx, defender);
  // 11e: the 10e WAAAGH! +1 S / +1 A never applies (waaagh_melee_bonus_applies is edition < 11).
  for (const w of weapons) {
    if (lowerStr(get(w, 'type', '')) !== 'melee') continue;
    let attacks = parseAverageDamage(String(get(w, 'attacks', '1')));
    const ws = intOr(get(w, 'weapon_skill', get(w, 'ballistic_skill', '4')) as string, 4);
    const strength = intOr(get(w, 'strength', '4') as string, 4);
    const ap = parseAp(get(w, 'ap', '0') as string);
    let damage = parseAverageDamage(String(get(w, 'damage', '1')));
    let pHit = hitProbability(ws);
    let pWound = woundProbability(strength, tT);
    let pUnsaved = 1.0 - saveProbability(tSave, ap, tInv);
    if (getParam(ctx.mem, 'MELEE_KEYWORD_MODIFIERS', C.MELEE_KEYWORD_MODIFIERS.value) > 0.0) {
      const k = applyWeaponKeywordModifiers(w, defender, attacks, pHit, pWound, pUnsaved, damage, -1.0, 0.0);
      attacks = k.attacks; pHit = k.p_hit; pWound = k.p_wound; pUnsaved = k.p_unsaved; damage = k.damage;
    }
    const wpm = getTargetWoundsPerModel(defender);
    if (wpm > 0 && getParam(ctx.mem, 'MELEE_WOUND_OVERFLOW_CAP', C.MELEE_WOUND_OVERFLOW_CAP.value) > 0.0) damage = Math.min(damage, wpm);
    const carriers = weaponCarrierCount(attacker, w);
    const wd = attacks * carriers * pHit * pWound * pUnsaved * damage;
    best = Math.max(best, wd);
  }
  if (best === 0.0 && aliveAttackers > 0) {
    const s = gdInt(get(get(get(attacker, 'meta', {}), 'stats', {}), 'strength', 4));
    const pHit = hitProbability(4);
    const pWound = woundProbability(s, tT);
    const pUnsaved = 1.0 - saveProbability(tSave, 0, tInv);
    best = aliveAttackers * 1.0 * pHit * pWound * pUnsaved * 1.0;
  }
  const fnp = getUnitFnp(defender);
  if (fnp > 0) best *= getFnpDamageMultiplier(fnp);
  return best;
}
