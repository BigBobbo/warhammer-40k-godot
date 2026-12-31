// MovementPhase.gd movement geometry (lines 1025-1073, 7026-7751): engagement
// at a position, the 13.06 dense-terrain path gate, difficult ground and
// vertical climb, path crossing of enemy / MONSTER / VEHICLE / TITANIC bases,
// model overlap (staged destinations included), board bounds, impassable
// terrain. Statement order and Godot quirks kept:
//   * GODOT DEFECT Y3-1: `if pos:` on a Vector2 is false for (0, 0): a model
//     standing exactly at the board origin is skipped by the engagement /
//     base-crossing checks (the unplaced() callers; fixed behind ifPosFaithful:
//     only a model with no position is skipped);
//   * path sampling: max(2, int(|from-to| / 10)) + 1 float32 lerp samples.
// State positions are float32 px; the geometry kernels are src/geometry's
// bit-exact ports (inch wrappers round-trip px exactly, placement.ts).

import type { EngineContext, State } from '../../core/registry.ts';
import { godotDefect, godotDefectOn } from '../../engine/defects.ts';
import { dist, f, lerp, vec, ZERO, polyToPx } from '../../compat/f32.ts';
import type { V } from '../../compat/f32.ts';
import { baseRadiusPx, makeShape, shapeBoundRadiusPx, shapeBounds } from '../../geometry/bases.ts';
import type { GeomModel } from '../../geometry/bases.ts';
import { canMoveThrough11e, isStableTerrain, movementTerrainPenalty, solidEndpointBlocker11e } from '../../geometry/terrain.ts';
import type { TerrainPiece } from '../../geometry/terrain.ts';
import { isPointInPolygonPx } from '../../geometry/godot2d.ts';
import { ENGAGEMENT_RANGE_VERTICAL_INCHES } from '../../geometry/measure.ts';
import { modelDistancePxCached, modelDistancePxState, pxModelCache } from '../../rules/state-geometry.ts';
import type { PxOf } from '../../rules/state-geometry.ts';
import { attachedApart, attachedGroupOf, ER_INCHES } from '../../rules/engagement.ts';
import { isSuperHeavyWalker } from '../../rules/unit-abilities.ts';
import { checkUnitCoherency, geomModel, modelsOverlapPx, prepStateModelPx, preppedModelsOverlapPx, pxToPoint } from '../setup/placement.ts';
import type { PxModel } from '../../geometry/bases.ts';
import { modelOverlapsAnyWallMemo, terrainFeaturesMemo } from '../../rules/wall-overlap.ts';
import { unitSkipsCollision } from '../setup/queries.ts';
import { currentPlayer, getUnit, isUnitDestroyedCheck } from '../base.ts';
import { activeMoves, ml } from './local.ts';
import type { Dict } from './local.ts';

/** MovementPhase.MOVEMENT_CAP_EPSILON (< 1 px). */
export const MOVEMENT_CAP_EPSILON = 0.02;
/** MovementPhase.OVERLAP_TOLERANCE_PX. */
export const OVERLAP_TOLERANCE_PX = 0.5;

const truthy = (v: unknown): boolean => v !== null && v !== undefined && v !== false && v !== 0 && v !== '';
export const alive = (m: Dict): boolean => (m?.alive ?? true) !== false;
export const keywordsOf = (u: Dict): unknown[] => (u?.meta?.keywords ?? []) as unknown[];
export const isZeroV = (v: V): boolean => v.x === 0 && v.y === 0;

/**
 * GODOT DEFECT Y3-1 switch for the `if pos:` sites (read once per call: the board's rules profile). True: Godot's
 * `if pos:`, false on a Vector2 at (0, 0), so a model standing exactly at the board origin is skipped as unplaced.
 * Fixed: only a model with no position is unplaced (03.02: every model on the battlefield has a position).
 */
export function ifPosFaithful(state: State): boolean {
  // GODOT DEFECT Y3-1
  return godotDefectOn(state, 'Y3-1');
}

/** The model counts as unplaced (skipped): Godot `not pos` (GODOT DEFECT Y3-1) or, fixed, no position at all. */
export function unplaced(faithful: boolean, model: Dict, p: V): boolean {
  return faithful ? isZeroV(p) : model?.position === null || model?.position === undefined;
}

/** Vector2(pos) from a state position (dict / Vector2-like), float32. */
export function toV(p: unknown): V {
  if (p === null || p === undefined) return ZERO;
  if (Array.isArray(p)) return vec(Number(p[0]), Number(p[1]));
  const d = p as Dict;
  return vec(Number(d.x ?? 0), Number(d.y ?? 0));
}

/** MovementPhase._get_model_position: ZERO for a null position. */
export function modelPos(model: Dict): V {
  return toV(model?.position ?? null);
}

/** {x, y} as Godot writes a Vector2 into a diff value. */
export function posDict(v: V): Dict {
  return { x: v.x, y: v.y };
}

/** MovementPhase._get_model_in_unit ({} when absent; a live reference). */
export function getModelInUnit(state: State, unitId: string, modelId: string): Dict {
  for (const m of (getUnit(state, unitId).models ?? []) as Dict[]) if ((m.id ?? '') === modelId) return m;
  return {};
}

/** MovementPhase._get_model_index (-1 when absent). */
export function getModelIndex(state: State, unitId: string, modelId: string): number {
  const models = (getUnit(state, unitId).models ?? []) as Dict[];
  for (let i = 0; i < models.length; i++) if ((models[i].id ?? '') === modelId) return i;
  return -1;
}

/** A shallow model copy at another position (Dictionary.duplicate + ["position"] = pos). */
export function modelAt(model: Dict, pos: V): Dict {
  return { ...model, position: posDict(pos) };
}

/** Measurement.is_in_engagement_range_shape_aware(m1, m2, er) for state models (px). */
export function inErShapeAware(m1: Dict, m2: Dict, erIn: number, px?: PxOf): boolean {
  if ((px === undefined ? modelDistancePxState(m1, m2) : modelDistancePxCached(px, m1, m2)) > erIn * 40.0) return false;
  return Math.abs(Number(m1.elevation ?? 0.0) - Number(m2.elevation ?? 0.0)) <= ENGAGEMENT_RANGE_VERTICAL_INCHES;
}

/**
 * MovementPhase._get_effective_engagement_range: TerrainManager answers 2"
 * through a barricade and the edition range (2" at 11e) otherwise — 2" either way.
 */
export function effectiveEr(): number {
  return ER_INCHES;
}

/** The engagement check's "own side": _reactive_move_owner during a reactive move, else the active player. */
export function checkPlayer(state: State): number {
  const owner = Number(ml(state)._reactive_move_owner ?? 0);
  return owner > 0 ? owner : currentPlayer(state);
}

/** MovementPhase._is_position_in_engagement_range(unit_id, model_id, pos). */
export function isPositionInEngagementRange(state: State, unitId: string, modelId: string, pos: V, pxIn?: PxOf): boolean {
  const model = getModelInUnit(state, unitId, modelId);
  const atPos = modelAt(model, pos);
  const px = pxIn ?? pxModelCache();
  const cp = checkPlayer(state);
  const units = state.units ?? {};
  const y31 = ifPosFaithful(state);
  for (const eid of Object.keys(units)) {
    const eu = units[eid] as Dict;
    if ((eu.owner ?? 0) == cp) continue;
    for (const em of (eu.models ?? []) as Dict[]) {
      if (!alive(em)) continue;
      const ep = modelPos(em);
      if (unplaced(y31, em, ep)) continue;
      if (inErShapeAware(atPos, em, effectiveEr(), px)) return true;
    }
  }
  return false;
}

/** f32 rounding of the measured distance kept out of the skip test (rules/charge.ts PRUNE_MARGIN_PX). */
const ER_PRUNE_MARGIN_PX = 0.05;

/**
 * MovementPhase._is_unit_engaged(unit_id): isPositionInEngagementRange for each alive placed model
 * at its own position, in Godot's order, with one prepared-model cache for the call (AI2).
 * Perf (bit-identical, C1): the enemy models are listed once for the unit (the same filters and
 * order as isPositionInEngagementRange), and a pair whose centre distance minus both bound radii
 * is already past the engagement range is not measured: the measured edge distance (between two
 * outline points, each within shapeBoundRadiusPx of its base's centre) can only be larger, so
 * inErShapeAware would answer false for it. Models are still prepared at their first use.
 */
export function isUnitEngagedMp(state: State, unitId: string): boolean {
  // GODOT DEFECT ATTACHED-ENGAGED (rules/engagement.ts): fixed, the whole Attached unit counts (19.01)
  if (attachedApart(state as Dict)) return isPartEngagedMp(state, unitId);
  return attachedGroupOf(getUnit(state, unitId), state as Dict).some((u) => isPartEngagedMp(state, String(u.id ?? unitId)));
}

function isPartEngagedMp(state: State, unitId: string): boolean {
  const px = pxModelCache();
  const cp = checkPlayer(state);
  const units = state.units ?? {};
  const y31 = ifPosFaithful(state);
  const enemies: Dict[] = [];
  for (const eid of Object.keys(units)) {
    const eu = units[eid] as Dict;
    if ((eu.owner ?? 0) == cp) continue;
    for (const em of (eu.models ?? []) as Dict[]) {
      if (alive(em) && !unplaced(y31, em, modelPos(em))) enemies.push(em);
    }
  }
  const radii: number[] = [];
  const erPx = effectiveEr() * 40.0;
  for (const m of (getUnit(state, unitId).models ?? []) as Dict[]) {
    if (!alive(m)) continue;
    const p = modelPos(m);
    if (unplaced(y31, m, p)) continue;
    // = isPositionInEngagementRange(state, unitId, m.id, p, px)
    const atPos = modelAt(getModelInUnit(state, unitId, String(m.id ?? '')), p);
    const am = px(atPos);
    const ar = shapeBoundRadiusPx(am.shape);
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      const ep = px(e);
      const er = radii[i] ?? (radii[i] = shapeBoundRadiusPx(ep.shape));
      if (Math.hypot(am.pos.x - ep.pos.x, am.pos.y - ep.pos.y) - ar - er > erPx + ER_PRUNE_MARGIN_PX) continue;
      if (inErShapeAware(atPos, e, effectiveEr(), px)) return true;
    }
  }
  return false;
}

/**
 * MovementPhase._is_unit_engaged_for_player(unit_id, owner_player, snapshot) (MovementPhase.gd:5124): is the unit in
 * engagement range of any enemy of `ownerPlayer` (not the current player) — alive positioned models (a (0, 0)
 * position counts as none, as Godot), destroyed enemy units skipped, shape-aware ER.
 */
export function isUnitEngagedForPlayer(state: State, unitId: string, ownerPlayer: number): boolean {
  // GODOT DEFECT ATTACHED-ENGAGED (rules/engagement.ts)
  if (attachedApart(state as Dict)) return isPartEngagedForPlayer(state, unitId, ownerPlayer);
  return attachedGroupOf(getUnit(state, unitId), state as Dict).some((u) => isPartEngagedForPlayer(state, String(u.id ?? unitId), ownerPlayer));
}

function isPartEngagedForPlayer(state: State, unitId: string, ownerPlayer: number): boolean {
  const units = (state.units ?? {}) as Dict;
  const placed = (m: Dict): V | null => {
    if (!alive(m) || m.position === null || m.position === undefined) return null;
    const p = modelPos(m);
    return p.x === 0 && p.y === 0 ? null : p;
  };
  for (const model of (getUnit(state, unitId).models ?? []) as Dict[]) {
    if (placed(model) === null) continue;
    for (const eid of Object.keys(units)) {
      if (eid === unitId) continue;
      const eu = units[eid] as Dict;
      if (Math.trunc(Number(eu.owner ?? 0)) === ownerPlayer || isUnitDestroyedCheck(eu)) continue;
      for (const em of (eu.models ?? []) as Dict[]) {
        if (placed(em) === null) continue;
        if (inErShapeAware(model, em, effectiveEr())) return true;
      }
    }
  }
  return false;
}

/** MovementPhase._check_engagement_range_at_position. */
export function checkEngagementRangeAtPosition(state: State, unitId: string, modelId: string, dest: V, mode: string): { valid: boolean; errors: string[] } {
  if (mode === 'FALL_BACK') {
    if (isPositionInEngagementRange(state, unitId, modelId, dest)) return { valid: false, errors: ['Fall Back must end outside engagement range'] };
  } else if (mode === 'SURGE') {
    // Surge moves CAN end in Engagement Range.
  } else if (isPositionInEngagementRange(state, unitId, modelId, dest)) {
    return { valid: false, errors: ['Cannot end within engagement range'] };
  }
  return { valid: true, errors: [] };
}

/** MovementPhase._unit_has_fly_keyword. */
export function unitHasFly(state: State, unitId: string): boolean {
  return keywordsOf(getUnit(state, unitId)).includes('FLY');
}

/** MovementPhase._unit_is_titanic. */
export function unitIsTitanic(unit: Dict): boolean {
  return keywordsOf(unit).some((k) => String(k).toUpperCase() === 'TITANIC');
}

/** MovementPhase._o6_moves_through_models: SHOKK-BOOSTA advance (Orks) or GRAPNEL LAUNCHERS (SM) — codex hooks. */
export function o6MovesThroughModels(ctx: EngineContext, state: State, unitId: string, moveData: Dict): boolean {
  const env = { ctx, state };
  return (String(moveData.mode ?? '') === 'ADVANCE' && ctx.codex.any('shokk_boosta_active', env, unitId)) || ctx.codex.any('moves_through_models', env, unitId);
}

/** MovementPhase._cus11e_moves_through_all_models (CALISTUS ka'tah, codex hook). */
export function cus11eMovesThroughAllModels(ctx: EngineContext, state: State, unitId: string): boolean {
  const mode = String(activeMoves(state)[unitId]?.mode ?? '');
  return ctx.codex.any('moves_through_all_models', { ctx, state }, getUnit(state, unitId), mode);
}

/** MovementPhase._shw_moves_through_models (24.35 SUPER-HEAVY WALKER). */
export function shwMovesThroughModels(state: State, unitId: string): boolean {
  const mode = String(activeMoves(state)[unitId]?.mode ?? '');
  if (!['NORMAL', 'ADVANCE', 'FALL_BACK'].includes(mode)) return false;
  return isSuperHeavyWalker(getUnit(state, unitId));
}

/** MovementPhase._terrain_rule_keywords (13.06 solid-terrain keywords incl. per-move grants). */
export function terrainRuleKeywords(state: State, unitId: string, moveData: Dict): string[] {
  const unit = getUnit(state, unitId);
  const kws = keywordsOf(unit).map(String);
  if (truthy(moveData.shw_mobile ?? false)) kws.push('MOBILE');
  if (truthy(unit.flags?.ork11e_mobile ?? false) && !kws.includes('MOBILE')) kws.push('MOBILE');
  if (!kws.includes('SUPER-HEAVY WALKER') && isSuperHeavyWalker(unit)) kws.push('SUPER-HEAVY WALKER');
  return kws;
}

/** MovementPhase._unit_has_enhancement. */
export function unitHasEnhancement(state: State, unitId: string, name: string): boolean {
  if (unitId === '') return false;
  const target = name.trim().toLowerCase();
  for (const e of (getUnit(state, unitId).meta?.enhancements ?? []) as unknown[]) {
    const nm = typeof e === 'string' ? e : e !== null && typeof e === 'object' ? String((e as Dict).name ?? '') : '';
    if (nm.trim().toLowerCase() === target) return true;
  }
  return false;
}

export const unitHasKustomShokkBox = (state: State, unitId: string): boolean => unitHasEnhancement(state, unitId, 'Kustom Shokk Box');

/** MovementPhase._check_dense_terrain_gate (ISS-054, 11e 13.06). */
export function checkDenseTerrainGate(ctx: EngineContext, state: State, unitId: string, moveData: Dict, from: V, dest: V, model: Dict): { valid: boolean; errors: string[] } {
  const flying = truthy(moveData.took_to_skies ?? false);
  const ksb = String(moveData.mode ?? '') === 'ADVANCE' && unitHasKustomShokkBox(state, unitId);
  if (flying) return { valid: true, errors: [] };
  if (ksb) {
    ctx.logger.info('  Kustom Shokk Box — turbo through dense terrain (13.06 bypass)');
    return { valid: true, errors: [] };
  }
  const kw = terrainRuleKeywords(state, unitId, moveData);
  const trav = canMoveThrough11e(kw, pxToPoint(from), pxToPoint(dest), terrainFeaturesMemo(state), [], geomModel(model), 11);
  if (!trav.allowed) {
    let msg = `Dense terrain blocks this model's path (rule 13.06): ${trav.blockers.join(', ')}`;
    if (keywordsOf(getUnit(state, unitId)).includes('FLY')) msg += " — tick 'Take to the skies' to fly over it";
    return { valid: false, errors: [msg] };
  }
  return { valid: true, errors: [] };
}

/** Does this base stand in a dense piece the unit cannot move through (13.06)? */
export function startsInDense(_ctx: EngineContext, state: State, unitId: string, moveData: Dict, at: V, model: Dict): boolean {
  return solidEndpointBlocker11e(geomModel({ ...model, position: { x: at.x, y: at.y } }), terrainRuleKeywords(state, unitId, moveData), terrainFeaturesMemo(state)) !== '';
}

/** TerrainManager.get_terrain_at_position: the first feature whose polygon holds the point. */
function terrainAt(pos: V, features: readonly TerrainPiece[]): TerrainPiece | null {
  const polys = pxPolygons(features);
  for (let i = 0; i < features.length; i++) if (isPointInPolygonPx(pos, polys[i])) return features[i];
  return null;
}

/** polyToPx of each feature's polygon, once per features array (terrainFeaturesMemo reuses the array). */
const PX_POLYS = new WeakMap<readonly TerrainPiece[], V[][]>();
function pxPolygons(features: readonly TerrainPiece[]): V[][] {
  let hit = PX_POLYS.get(features);
  if (hit === undefined) {
    hit = features.map((t) => polyToPx(t.polygon ?? []));
    PX_POLYS.set(features, hit);
  }
  return hit;
}

/** TerrainManager.get_height_inches(piece). */
function heightInches(piece: TerrainPiece): number {
  switch (String((piece as Dict).height_category ?? 'tall')) {
    case 'low':
      return 1.5;
    case 'medium':
      return 3.5;
    default:
      return 6.0;
  }
}

/** TerrainManager.can_unit_move_through_terrain. */
function canUnitMoveThroughTerrain(keywords: readonly unknown[], piece: TerrainPiece): boolean {
  const cm = ((piece as Dict).can_move_through ?? {}) as Dict;
  return keywords.some((k) => Object.prototype.hasOwnProperty.call(cm, String(k)) && truthy(cm[String(k)]));
}

/**
 * Per stable terrain array (geometry isStableTerrain: frozen, never written; the pipeline state's
 * terrainFeaturesMemo registers it): answers of the pure terrain functions below, keyed by their
 * remaining inputs (px end points, keywords). A STAGE_MODEL_MOVE validates and then processes the
 * same model path, so most process-side calls are hits. Other arrays are computed per call.
 */
const PURE_MEMO = new WeakMap<readonly TerrainPiece[], Map<string, number>>();
const PURE_MEMO_CAP = 100000;
function pureMemo(features: readonly TerrainPiece[]): Map<string, number> | undefined {
  if (!isStableTerrain(features)) return undefined;
  let t = PURE_MEMO.get(features);
  if (t === undefined || t.size >= PURE_MEMO_CAP) {
    t = new Map();
    PURE_MEMO.set(features, t);
  }
  return t;
}
const kwKey = (kw: readonly unknown[]): string => JSON.stringify(kw.map(String));
/** A number as a key: String() round-trips every double except -0, kept apart. */
const nk = (x: number): string => (Object.is(x, -0) ? '-0' : String(x));
const ptsKey = (tag: string, from: V, to: V): string => `${tag}\u0002${nk(from.x)}\u0002${nk(from.y)}\u0002${nk(to.x)}\u0002${nk(to.y)}`;

/** MovementPhase._get_vertical_climb_cost (T-103). */
export function verticalClimbCost(state: State, from: V, to: V, unitId = ''): number {
  const features = terrainFeaturesMemo(state);
  const memo = pureMemo(features);
  if (memo === undefined) return verticalClimbCostOn(features, state, from, to, unitId);
  // The unit enters only through its keywords (canUnitMoveThroughTerrain), and only with an id.
  const key = `${ptsKey('v', from, to)}\u0002${unitId === '' ? '-' : kwKey(keywordsOf(getUnit(state, unitId)))}`;
  const hit = memo.get(key);
  if (hit !== undefined) return hit;
  const v = verticalClimbCostOn(features, state, from, to, unitId);
  memo.set(key, v);
  return v;
}

function verticalClimbCostOn(features: readonly TerrainPiece[], state: State, from: V, to: V, unitId: string): number {
  const fromT = terrainAt(from, features);
  const toT = terrainAt(to, features);
  if (unitId !== '' && toT !== null) {
    if (canUnitMoveThroughTerrain(keywordsOf(getUnit(state, unitId)), toT)) return 0.0;
  }
  const fromH = fromT !== null ? heightInches(fromT) : 0.0;
  const toH = toT !== null ? heightInches(toT) : 0.0;
  if (toH <= fromH) return 0.0;
  return toH - fromH;
}

/** movementTerrainPenalty(pxToPoint(from), pxToPoint(to), false, kw, features), kept per stable terrain (pureMemo). */
function groundPenalty(from: V, to: V, kw: readonly string[], features: readonly TerrainPiece[]): number {
  const memo = pureMemo(features);
  if (memo === undefined) return movementTerrainPenalty(pxToPoint(from), pxToPoint(to), false, kw, features);
  const key = `${ptsKey('g', from, to)}\u0002${kwKey(kw)}`;
  const hit = memo.get(key);
  if (hit !== undefined) return hit;
  const v = movementTerrainPenalty(pxToPoint(from), pxToPoint(to), false, kw, features);
  memo.set(key, v);
  return v;
}

/** MovementPhase._get_movement_terrain_penalty(from, to, unit_id). */
export function movementTerrainPenaltyMp(ctx: EngineContext, state: State, from: V, to: V, unitId: string, logIt = true): number {
  if (unitHasFly(state, unitId)) return 0.0;
  if (unitHasKustomShokkBox(state, unitId)) return 0.0;
  // GODOT DEFECT TERRAIN-FLAT-COST: Godot charges vehicles and monsters +2" per "difficult ground" piece and the
  // piece's height for ending on its ground floor. 11e 13.06 adds only distance really moved up and down, and
  // no move here leaves the ground (the dense features a model cannot cross are refused by the path gate).
  if (!godotDefect(ctx, 'TERRAIN-FLAT-COST')) return 0.0;
  let penalty = 0.0;
  const kw = unitId !== '' ? keywordsOf(getUnit(state, unitId)).map(String) : [];
  penalty += groundPenalty(from, to, kw, terrainFeaturesMemo(state));
  if (!ctx.codex.any('ignores_vertical_distance', { ctx, state }, unitId)) penalty += verticalClimbCost(state, from, to, unitId);
  if (logIt && penalty > 0.0) ctx.logger.info(`[7][INFO]   Terrain penalty: ${penalty.toFixed(1)}" (incl vertical, FLY=false)`);
  return penalty;
}

/** The sample points of a path: max(2, int(len / 10)) segments, float32 lerp. */
function pathSamples(from: V, to: V): V[] {
  const len = dist(from, to);
  const n = Math.max(2, Math.trunc(len / 10.0));
  const out: V[] = [];
  for (let i = 0; i <= n; i++) out.push(lerp(from, to, i / n));
  return out;
}

/**
 * Perf (not in Godot): a pre-filter for the path-crossing scans below. They test the moving model at
 * every path sample against other models with (prepped) modelsOverlapPx, which can only be true when the two
 * centres are within both bounding radii (+ float32 slack). A model farther than both radii + 3 px
 * from the whole segment from -> to (every sample lies on it, give or take the float32 lerp) can
 * therefore never overlap at any sample and is skipped. Only for proper shapes and board-sized
 * coordinates (|x|, |y| <= 1e5 px), where the float32 rounding of the exact tests stays far below that.
 */
interface PathCull { from: V; to: V; reach: number; ok: boolean }
function pathCull(model: Dict, from: V, to: V): PathCull {
  const s = makeShape(model as GeomModel);
  const ok = properShapeOf(s) && boardSizedV(from) && boardSizedV(to);
  return { from, to, reach: shapeBoundRadiusPx(s) + 3.0, ok };
}
function farFromPath(c: PathCull, other: Dict, otherPos: V): boolean {
  if (!c.ok || !boardSizedV(otherPos)) return false;
  const s = makeShape(other as GeomModel);
  if (!properShapeOf(s)) return false;
  const r = c.reach + shapeBoundRadiusPx(s);
  return segmentPointDistance(otherPos, c.from, c.to) > r;
}
const boardSizedV = (p: V): boolean => Math.abs(p.x) <= 1e5 && Math.abs(p.y) <= 1e5;
function properShapeOf(s: ReturnType<typeof makeShape>): boolean {
  if (s.type === 'circular') return s.radius > 0;
  if (s.type === 'oval') return s.a > 0 && s.b > 0;
  return s.length > 0 && s.width > 0;
}
/** Distance (double) from p to the segment a-b. */
function segmentPointDistance(p: V, a: V, b: V): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** MovementPhase._path_crosses_enemy_bases. */
export function pathCrossesEnemyBases(ctx: EngineContext, state: State, from: V, to: V, unitId: string, model: Dict): boolean {
  if (cus11eMovesThroughAllModels(ctx, state, unitId)) return false;
  const shwOnlyTitanic = shwMovesThroughModels(state, unitId);
  if (shwOnlyTitanic) ctx.logger.info(`[7][INFO]   24.35 SUPER-HEAVY WALKER — ${unitId} may move through enemy models except TITANIC ones`);
  const cp = checkPlayer(state);
  const units = state.units ?? {};
  // The enemy models the path is tested against, prepared once (Godot's loop order: sample, then
  // unit, then model; the filters do not depend on the sample, so the first hit is the same).
  const enemies: PxModel[] = [];
  const cull = pathCull(model, from, to); // models too far from the whole path are left out (pathCull)
  const y31 = ifPosFaithful(state);
  for (const eid of Object.keys(units)) {
    const eu = units[eid] as Dict;
    if ((eu.owner ?? 0) == cp) continue;
    if (shwOnlyTitanic && !unitIsTitanic(eu)) continue;
    for (const em of (eu.models ?? []) as Dict[]) {
      if (!alive(em)) continue;
      const ep = modelPos(em);
      if (unplaced(y31, em, ep)) continue;
      if (farFromPath(cull, em, ep)) continue;
      enemies.push(prepStateModelPx(em));
    }
  }
  if (enemies.length === 0) return false;
  for (const sample of pathSamples(from, to)) {
    const atPos = prepStateModelPx(modelAt(model, sample));
    for (const e of enemies) if (preppedModelsOverlapPx(atPos, e)) return true;
  }
  return false;
}

/**
 * Perf (not in Godot): pathCrossesEnemyBases for many paths of one unit over one unchanged state (the AI
 * planner's candidates). The enemy models (owner, TITANIC, alive and placed filters, in Godot's unit / model
 * order) and their bounding radii are gathered once and each one's prepped base is built on first use; per path
 * only the cull (pathCull) and the overlap tests remain, so each call returns what pathCrossesEnemyBases would.
 * The state must not change while the tester is used.
 */
export function enemyPathCrossTester(ctx: EngineContext, state: State, unitId: string): (from: V, to: V, model: Dict) => boolean {
  const shwOnlyTitanic = shwMovesThroughModels(state, unitId);
  const cp = checkPlayer(state);
  const units = state.units ?? {};
  const y31 = ifPosFaithful(state);
  interface Enemy { em: Dict; pos: V; cullable: boolean; bound: number; px: PxModel | null }
  const pool: Enemy[] = [];
  for (const eid of Object.keys(units)) {
    const eu = units[eid] as Dict;
    if ((eu.owner ?? 0) == cp) continue;
    if (shwOnlyTitanic && !unitIsTitanic(eu)) continue;
    for (const em of (eu.models ?? []) as Dict[]) {
      if (!alive(em)) continue;
      const ep = modelPos(em);
      if (unplaced(y31, em, ep)) continue;
      // farFromPath's per-model half, once: only proper, board-sized enemies can be culled.
      const sh = makeShape(em as GeomModel);
      const cullable = boardSizedV(ep) && properShapeOf(sh);
      pool.push({ em, pos: ep, cullable, bound: cullable ? shapeBoundRadiusPx(sh) : 0, px: null });
    }
  }
  let maxBound = 0;
  for (const e of pool) if (e.bound > maxBound) maxBound = e.bound;
  return (from: V, to: V, model: Dict): boolean => {
    if (cus11eMovesThroughAllModels(ctx, state, unitId)) return false;
    if (shwOnlyTitanic) ctx.logger.info(`[7][INFO]   24.35 SUPER-HEAVY WALKER — ${unitId} may move through enemy models except TITANIC ones`);
    const cull = pathCull(model, from, to);
    const enemies: PxModel[] = [];
    // The path's box grown by reach + the largest enemy bound: an enemy outside it is farther than its cull
    // radius from the whole segment (every coordinate gap is a lower bound of the distance), so culled as well.
    const g = cull.reach + maxBound + 0.01; // + 0.01 px: rounding slack, the exact test decides inside it
    const x0 = Math.min(from.x, to.x) - g, x1 = Math.max(from.x, to.x) + g;
    const y0 = Math.min(from.y, to.y) - g, y1 = Math.max(from.y, to.y) + g;
    for (const e of pool) {
      if (cull.ok && e.cullable) {
        if (e.pos.x < x0 || e.pos.x > x1 || e.pos.y < y0 || e.pos.y > y1) continue;
        if (segmentPointDistance(e.pos, cull.from, cull.to) > cull.reach + e.bound) continue;
      }
      e.px ??= prepStateModelPx(e.em);
      enemies.push(e.px);
    }
    if (enemies.length === 0) return false;
    for (const sample of pathSamples(from, to)) {
      const atPos = prepStateModelPx(modelAt(model, sample));
      for (const e of enemies) if (preppedModelsOverlapPx(atPos, e)) return true;
    }
    return false;
  };
}

/** MovementPhase._path_crosses_monster_vehicle_bases. */
export function pathCrossesMonsterVehicleBases(ctx: EngineContext, state: State, from: V, to: V, unitId: string, model: Dict): boolean {
  if (cus11eMovesThroughAllModels(ctx, state, unitId)) return false;
  const shwOnlyTitanic = shwMovesThroughModels(state, unitId);
  const units = state.units ?? {};
  // The MONSTER / VEHICLE models, prepared once (same loop order and first hit as Godot's).
  const others: Array<{ cid: string; m: PxModel }> = [];
  const cull = pathCull(model, from, to); // models too far from the whole path are left out (pathCull)
  const y31 = ifPosFaithful(state);
  for (const cid of Object.keys(units)) {
    if (cid === unitId) continue;
    const cu = units[cid] as Dict;
    if (shwOnlyTitanic && !unitIsTitanic(cu)) continue;
    const mv = keywordsOf(cu).some((k) => {
      const u = String(k).toUpperCase();
      return u === 'MONSTER' || u === 'VEHICLE';
    });
    if (!mv) continue;
    for (const cm of (cu.models ?? []) as Dict[]) {
      if (!alive(cm)) continue;
      const cp = modelPos(cm);
      if (unplaced(y31, cm, cp)) continue;
      if (farFromPath(cull, cm, cp)) continue;
      others.push({ cid, m: prepStateModelPx(cm) });
    }
  }
  if (others.length === 0) return false;
  for (const sample of pathSamples(from, to)) {
    const atPos = prepStateModelPx(modelAt(model, sample));
    for (const o of others) {
      if (preppedModelsOverlapPx(atPos, o.m)) {
        ctx.logger.info(`[7][INFO]   Path crosses MONSTER/VEHICLE model base in unit ${o.cid}`);
        return true;
      }
    }
  }
  return false;
}

/** MovementPhase._path_crosses_enemy (Fall Back crosses_enemy tracking). */
export function pathCrossesEnemy(ctx: EngineContext, state: State, from: V, to: V, unitId: string): boolean {
  let ref: Dict | null = null;
  for (const m of (getUnit(state, unitId).models ?? []) as Dict[]) {
    if (alive(m)) {
      ref = { ...m };
      break;
    }
  }
  if (ref === null) return false;
  return pathCrossesEnemyBases(ctx, state, from, to, unitId, ref);
}

/** MovementPhase._is_touching_within_tolerance (circular pairs only). */
export function isTouchingWithinTolerance(a: Dict, b: Dict): boolean {
  if ((a.base_type ?? 'circular') !== 'circular') return false;
  if ((b.base_type ?? 'circular') !== 'circular') return false;
  const pa = toV(a.position ?? ZERO);
  const pb = toV(b.position ?? ZERO);
  const ra = baseRadiusPx(Number(a.base_mm ?? 32));
  const rb = baseRadiusPx(Number(b.base_mm ?? 32));
  return dist(pa, pb) + OVERLAP_TOLERANCE_PX >= ra + rb;
}

/** MovementPhase._position_overlaps_other_models (staged destinations of every live move count). */
/**
 * Perf (not in Godot; from AI3): the staged destination per (source unit, model id) that
 * positionOverlapsOtherModels' per-model search finds, built once per call at its first use:
 * owners in key order; within an owner only the first matching staged move counts (the search
 * breaks there); an owner whose match has a null dest lets the search go on to the next owner.
 * Nested maps, so distinct id pairs can never share a key.
 */
/**
 * The staged models' destinations by source unit and model (the first staged entry of each, as Godot's lookup), and
 * their staged rotations (`${src}:${model}` -> radians: Godot's MovementController had written them into the models).
 */
function stagedDestinations(moves: Dict): { dest: Map<string, Map<string, unknown>>; rotation: Map<string, number> } {
  const staged = new Map<string, Map<string, unknown>>();
  const rotation = new Map<string, number>();
  for (const owner of Object.keys(moves)) {
    const seen = new Map<string, Set<string>>();
    for (const sm of (moves[owner].staged_moves ?? []) as Dict[]) {
      const mid = String(sm.model_id ?? '');
      const src = String(sm.model_source_unit_id ?? owner);
      let seenSrc = seen.get(src);
      if (seenSrc === undefined) seen.set(src, (seenSrc = new Set()));
      if (seenSrc.has(mid)) continue;
      seenSrc.add(mid);
      let byModel = staged.get(src);
      if (byModel === undefined) staged.set(src, (byModel = new Map()));
      if (!byModel.has(mid) || byModel.get(mid) === null) byModel.set(mid, sm.dest);
      if (sm.rotation !== undefined && sm.rotation !== null && Number.isFinite(Number(sm.rotation))) rotation.set(`${src}:${mid}`, Number(sm.rotation));
    }
  }
  return { dest: staged, rotation };
}

export function positionOverlapsOtherModels(ctx: EngineContext, state: State, unitId: string, modelId: string, pos: V, modelData: Dict = {}): boolean {
  const base = Object.keys(modelData).length > 0 ? modelData : getModelInUnit(state, unitId, modelId);
  const check = modelAt(base, pos);
  if (unitSkipsCollision(ctx, state, unitId)) return false;
  const units = state.units ?? {};
  const moves = activeMoves(state);
  let staged: ReturnType<typeof stagedDestinations> | null = null;
  for (const cid of Object.keys(units)) {
    if (unitSkipsCollision(ctx, state, cid)) continue;
    const models = (units[cid].models ?? []) as Dict[];
    for (let i = 0; i < models.length; i++) {
      const om = models[i];
      const omId = String(om.id ?? `m${i + 1}`);
      if (cid === unitId && omId === modelId) continue;
      if (!alive(om)) continue;
      staged ??= stagedDestinations(moves);
      const byModel = staged.dest.get(cid);
      let other: unknown = byModel !== undefined && byModel.has(omId) ? byModel.get(omId) : null;
      if (other === null) other = posDict(modelPos(om));
      // GODOT DEFECT Y3-STAGE-ROT: Godot's _position_overlaps_other_models reads a staged model at its stored rotation
      // (other_model.duplicate() + the staged dest); fixed: at the rotation it was staged with
      const rot = godotDefect(ctx, 'Y3-STAGE-ROT') ? undefined : staged.rotation.get(`${cid}:${omId}`);
      const otherCheck = rot === undefined ? { ...om, position: other } : { ...om, position: other, rotation: rot };
      if (modelsOverlapPx(check, otherCheck)) {
        if (isTouchingWithinTolerance(check, otherCheck)) continue;
        const op = toV(other);
        ctx.logger.info(`OVERLAP_DEBUG ${unitId}.${modelId} at (${pos.x.toFixed(0)},${pos.y.toFixed(0)}) overlaps ${cid}.${omId} at (${op.x.toFixed(0)},${op.y.toFixed(0)}) dist=${dist(pos, op).toFixed(1)}px`);
        return true;
      }
    }
  }
  return false;
}

/** MovementPhase._position_intersects_terrain (board.terrain "impassable" pieces, AABB + expansion). */
export function positionIntersectsTerrain(state: State, pos: V, model: Dict): boolean {
  const terrain = (state.board?.terrain ?? []) as Dict[];
  const b = shapeBounds(makeShape(model as GeomModel));
  const expansion = Math.max(b[2], b[3]) / 2.0;
  for (const t of terrain) {
    if (String(t.type ?? '') !== 'impassable') continue;
    const poly = (t.polygon ?? t.poly ?? []) as Dict[];
    if (poly.length === 0) continue;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const v of poly) {
      minX = Math.min(minX, Number(v.x));
      maxX = Math.max(maxX, Number(v.x));
      minY = Math.min(minY, Number(v.y));
      maxY = Math.max(maxY, Number(v.y));
    }
    if (pos.x >= minX - expansion && pos.x <= maxX + expansion && pos.y >= minY - expansion && pos.y <= maxY + expansion) return true;
  }
  return false;
}

/** MovementPhase._position_outside_board_bounds (state.board.size, unrotated bounds). */
export function positionOutsideBoardBounds(state: State, pos: V, model: Dict): boolean {
  const size = (state.board?.size ?? {}) as Dict;
  const wPx = Number(size.width ?? 44.0) * 40.0;
  const hPx = Number(size.height ?? 60.0) * 40.0;
  const b = shapeBounds(makeShape(model as GeomModel));
  const hw = b[2] / 2.0;
  const hh = b[3] / 2.0;
  if (pos.x - hw < 0 || pos.x + hw > wPx) return true;
  if (pos.y - hh < 0 || pos.y + hh > hPx) return true;
  return false;
}

/** The end-of-move wall gate (Measurement.model_overlaps_any_wall with the 13.06 keywords). */
export function overlapsWallAt(ctx: EngineContext, state: State, model: Dict, pos: V, keywords: readonly string[]): boolean {
  return modelOverlapsAnyWallMemo(ctx, state, model, pos, Number(model.rotation ?? 0.0), keywords);
}

/** MovementPhase._check_models_coherency(final_models): 11e 03.03 via AttackSequence.check_unit_coherency. */
export function checkModelsCoherency(ctx: EngineContext, finalModels: Dict[]): { valid: boolean; errors: string[] } {
  if (finalModels.length <= 1) return { valid: true, errors: [] };
  // GODOT DEFECT COHERENCY-ONE-GROUP: two separate groups pass
  const r = checkUnitCoherency(finalModels, !godotDefect(ctx, 'COHERENCY-ONE-GROUP'));
  if (r.coherent) return { valid: true, errors: [] };
  ctx.logger.info(`[7][INFO] Coherency check failed: ${r.offenders.length} model(s) out of coherency (${r.offenders.join(', ')})`);
  return { valid: false, errors: [`Unit coherency broken: ${r.offenders.length} model(s) out of coherency — every model must be within 2" of a mate AND within 9" of every other model in the unit`] };
}

/** Measurement.distance_inches(a, b): float32 distance / 40. */
export function distanceInches(a: V, b: V): number {
  return dist(a, b) / 40.0;
}

export { f };
