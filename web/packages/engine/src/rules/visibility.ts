// Visibility for targeting (checklist 2.2): base-aware model LoS (memoised),
// the 11e HIDDEN gate (13.09), unit-to-unit sight lines and weapon visibility.
// Godot: RulesEngine.gd _has_los_to_target_unit (:6618), unit_sight_line (:6652),
// _check_target_visibility (:6755), LoS memo (:6818-6870), _check_line_of_sight
// (:6871); TerrainManager.gd is_model_hidden (:999), hidden_model_visible_to
// (:1047), detection_range_inches_for (:1061), detection_range_base_inches (:1093).
//
// Godot reads TerrainManager.terrain_features and the live GameState (battle
// round, active player) for the hidden gate; here both come from the board
// (rawTerrain, board.meta), which is the same data in a game. A full game
// state has no top-level terrain_features, so Godot's rules functions reach
// TerrainManager's copy through their empty-board fallback; here that is
// state.board.terrain_features (rawTerrain).
//
// LoS memo: Godot keys it by a "%s"-formatted string of the model geometry and
// drops it when the terrain array's identity changes. Here it is a per-context
// Map per terrain array (WeakMap), keyed by the exact numbers (Godot's
// formatted Vector2 can make two nearly equal positions share an entry; that
// cache collision is not reproduced).

import { distSq, isZero } from '../compat/f32.ts';
import type { V } from '../compat/f32.ts';
import { gdFormat, str } from '../compat/format.ts';
import { checkVisibility, buildPairContext, lineOfSight11e } from '../geometry/los.ts';
import { buildAreaGroupMap, categoryOf, obscuredByDense11e, piecesModelWithin } from '../geometry/terrain.ts';
import type { TerrainPiece } from '../geometry/terrain.ts';
import { pxToInches } from '../geometry/bases.ts';
import { toPx } from '../compat/f32.ts';
import { modelDistancePxState } from './state-geometry.ts';
import { geomModel, modelPosPx, terrainPieceInches } from './targeting-geometry.ts';
import { get, truthy, vInt } from '../effects/variant.ts';
import type { Dict } from '../effects/variant.ts';
import type { HookEnv } from '../codex/hooks.ts';
import type { RulesLog } from './engagement.ts';

/** Per-context caches (never serialised; plan §2.3 rule 5). */
export interface TargetingMemo {
  /** terrain array -> (geometry key -> has_los) */
  los: WeakMap<object, Map<string, boolean>>;
  /** terrain array -> the pieces in inches + area-group map */
  terrain: WeakMap<object, { pieces: TerrainPiece[] }>;
}

export function createTargetingMemo(): TargetingMemo {
  return { los: new WeakMap(), terrain: new WeakMap() };
}

/** What the visibility functions read besides the board. */
export interface VisibilityDeps {
  memo: TargetingMemo;
  /** Codex hooks + live state; undefined = codex-free (every hook neutral). */
  env?: HookEnv;
  log?: RulesLog;
}

/** GameConstants: 13.09 detection range, Gone to Ground, floor. */
export const HIDDEN_DETECTION_RANGE_INCHES = 15.0;
export const GONE_TO_GROUND_PENALTY_INCHES = 3.0;
export const DETECTION_RANGE_FLOOR_INCHES = 9.0;

const NO_TERRAIN: TerrainPiece[] = [];

/**
 * The terrain array the rules read: board.terrain_features, or, when the board
 * has none (a full game state keeps it under state.board), what Godot's
 * TerrainManager fallback holds in a game: state.board.terrain_features.
 */
export function rawTerrain(board: Dict): unknown[] | null {
  const top = get(board, 'terrain_features', null);
  if (Array.isArray(top) && top.length > 0) return top;
  const nested = get(get(board, 'board', {}), 'terrain_features', null);
  if (Array.isArray(nested) && nested.length > 0) return nested;
  return null;
}

/** The rules' terrain as geometry pieces (inches), converted once per terrain array. */
export function terrainOf(board: Dict, memo: TargetingMemo): TerrainPiece[] {
  const raw = rawTerrain(board);
  if (raw === null) return NO_TERRAIN;
  let hit = memo.terrain.get(raw);
  if (hit === undefined) {
    hit = { pieces: (raw as Dict[]).map(terrainPieceInches) };
    memo.terrain.set(raw, hit);
  }
  return hit.pieces;
}

function hookAny(env: HookEnv | undefined, name: 'cannot_be_hidden', unit: Dict): boolean {
  if (env === undefined) return false;
  return env.ctx.codex.any(name, env, unit);
}

function hookSum(env: HookEnv | undefined, name: 'detection_range_bonus', unit: Dict): number {
  if (env === undefined) return 0;
  return env.ctx.codex.sum(name, env, unit);
}

// ── 13.09 HIDDEN (TerrainManager) ───────────────────────────────────────

/** TerrainManager.is_model_hidden (11e). */
export function isModelHidden(model: Dict, unit: Dict, board: Dict, deps: VisibilityDeps): boolean {
  if (hookAny(deps.env, 'cannot_be_hidden', unit)) return false; // WP-O6 BURNA BOMB
  const keywords = get(get(unit, 'meta', {}), 'keywords', []) as unknown[];
  let qualifies = false;
  for (const kw of ['INFANTRY', 'BEASTS', 'SWARM']) {
    if (keywords.includes(kw)) {
      qualifies = true;
      break;
    }
  }
  if (!qualifies) return false;
  const flags = get(unit, 'flags', {}) as Dict;
  if (truthy(get(flags, 'shot_recently', false))) return false;
  // Godot: GameState.get_battle_round() * 2 + (active_player == 1 ? 0 : 1) from the LIVE state.
  const meta = get(board, 'meta', {}) as Dict;
  const curIdx = vInt(get(meta, 'battle_round', 1)) * 2 + (vInt(get(meta, 'active_player', 0)) === 1 ? 0 : 1);
  const lastShotIdx = vInt(get(flags, 'last_shot_idx', -100));
  if (curIdx - lastShotIdx < 2) return false;
  const features = terrainOf(board, deps.memo);
  const within = piecesModelWithin(geomModel(model), features);
  if (within.length === 0) return false;
  const groupMap = buildAreaGroupMap(features);
  const groups = new Set<string>();
  for (const p of within) groups.add(groupMap.get(String(p.id ?? '')) ?? '');
  for (const p of features) {
    if (groups.has(groupMap.get(String(p.id ?? '')) ?? '?') && categoryOf(p) === 'dense') return true;
  }
  return false;
}

/** TerrainManager.detection_range_base_inches: "Detection Range X\"" ability, else 15". */
export function detectionRangeBaseInches(unit: Dict): number {
  for (const ab of get(get(unit, 'meta', {}), 'abilities', []) as unknown[]) {
    let nm = '';
    if (typeof ab === 'string') nm = ab;
    else if (ab !== null && typeof ab === 'object' && !Array.isArray(ab)) nm = str(get(ab, 'name', ''));
    if (nm.toLowerCase().includes('detection range')) {
      const d = firstDigits(nm);
      if (d !== '') return Number.parseInt(d, 10);
    }
  }
  return HIDDEN_DETECTION_RANGE_INCHES;
}

/** The first run of ASCII digits (the Lone Operative X" / Detection Range X" parser). */
export function firstDigits(nm: string): string {
  let digits = '';
  for (const c of nm) {
    if (c >= '0' && c <= '9') digits += c;
    else if (digits !== '') break;
  }
  return digits;
}

/** TerrainManager.detection_range_inches_for: base, -3" Gone to Ground, codex bonuses, floor 9". */
export function detectionRangeInchesFor(model: Dict, unit: Dict, observerModel: Dict, board: Dict, deps: VisibilityDeps): number {
  let r = detectionRangeBaseInches(unit);
  if (obscuredByDense11e(geomModel(observerModel), geomModel(model), terrainOf(board, deps.memo))) r -= GONE_TO_GROUND_PENALTY_INCHES;
  r += hookSum(deps.env, 'detection_range_bonus', unit);
  return Math.max(r, DETECTION_RANGE_FLOOR_INCHES);
}

/** TerrainManager.hidden_model_visible_to: a hidden model is visible only within the detection range. */
export function hiddenModelVisibleTo(model: Dict, unit: Dict, observerModel: Dict, board: Dict, deps: VisibilityDeps): boolean {
  if (!isModelHidden(model, unit, board, deps)) return true;
  const detPx = detectionRangeInchesFor(model, unit, observerModel, board, deps) * 40;
  return modelDistancePxState(observerModel, model) <= detPx;
}

// ── model LoS ────────────────────────────────────────────────────────────

function memoKey(sm: Dict, tm: Dict, sp: V, tp: V): string {
  return JSON.stringify([
    get(sm, 'id', ''), sp.x, sp.y, get(sm, 'base_mm', 32), get(sm, 'base_type', ''), get(sm, 'base_dimensions', {}), get(sm, 'rotation', 0.0), get(sm, 'elevation_inches', 0.0),
    get(tm, 'id', ''), tp.x, tp.y, get(tm, 'base_mm', 32), get(tm, 'base_type', ''), get(tm, 'base_dimensions', {}), get(tm, 'rotation', 0.0), get(tm, 'elevation_inches', 0.0),
  ]);
}

/**
 * RulesEngine._check_line_of_sight(from, to, board, shooter_model, target_model)
 * with both models given: EnhancedLineOfSight.check_enhanced_visibility (11e
 * base-aware sampling) memoised per terrain array. (The legacy point-to-point
 * path is only reached without models: no caller here.)
 */
export function checkLineOfSight(shooterModel: Dict, targetModel: Dict, board: Dict, deps: VisibilityDeps): boolean {
  const raw = rawTerrain(board);
  const features = terrainOf(board, deps.memo);
  const sp = modelPosPx(shooterModel);
  const tp = modelPosPx(targetModel);
  let table: Map<string, boolean> | undefined;
  let key = '';
  if (raw !== null) {
    table = deps.memo.los.get(raw);
    if (table === undefined) {
      table = new Map();
      deps.memo.los.set(raw, table);
    }
    key = memoKey(shooterModel, targetModel, sp, tp);
    const hit = table.get(key);
    if (hit !== undefined) return hit;
  }
  const v = checkVisibility(geomModel(shooterModel), geomModel(targetModel), features).hasLos;
  if (table !== undefined && table.size < 200000) table.set(key, v);
  return v;
}

// ── unit sight lines ─────────────────────────────────────────────────────

export interface SightLine {
  has_los: boolean;
  /** px, the pair that proved sight (or the nearest pair when nothing sees) */
  from: V;
  to: V;
  /** px; blocked only, when want_block_point and terrain was found on the nearest line */
  block_at?: V;
}

/**
 * RulesEngine.unit_sight_line: model pairs nearest-first (squared float32
 * centre distance, ties in build order), hidden gate then base-aware LoS.
 */
export function unitSightLine(actorUnitId: string, targetUnitId: string, board: Dict, deps: VisibilityDeps, wantBlockPoint = true, maxPairs = 0): SightLine {
  const units = get(board, 'units', {}) as Dict;
  const actor = get(units, actorUnitId, {}) as Dict;
  const target = get(units, targetUnitId, {}) as Dict;
  const out: SightLine = { has_los: false, from: { x: 0, y: 0 }, to: { x: 0, y: 0 } };
  if (Object.keys(actor).length === 0 || Object.keys(target).length === 0) return out;
  const pairs: Array<{ d: number; am: Dict; tm: Dict; ap: V; tp: V; i: number }> = [];
  for (const am of get(actor, 'models', []) as Dict[]) {
    if (!truthy(get(am, 'alive', true))) continue;
    const ap = modelPosPx(am);
    if (isZero(ap)) continue;
    for (const tm of get(target, 'models', []) as Dict[]) {
      if (!truthy(get(tm, 'alive', true))) continue;
      const tp = modelPosPx(tm);
      if (isZero(tp)) continue;
      pairs.push({ d: distSq(ap, tp), am, tm, ap, tp, i: pairs.length });
    }
  }
  if (pairs.length === 0) return out;
  pairs.sort((a, b) => (a.d !== b.d ? a.d - b.d : a.i - b.i)); // total order: Godot's tie-break makes the sort deterministic
  const budget = maxPairs <= 0 ? pairs.length : Math.min(maxPairs, pairs.length);
  for (let i = 0; i < budget; i++) {
    const p = pairs[i];
    if (!hiddenModelVisibleTo(p.tm, target, p.am, board, deps)) continue;
    if (checkLineOfSight(p.am, p.tm, board, deps)) return { has_los: true, from: p.ap, to: p.tp };
  }
  const nearest = pairs[0];
  out.from = nearest.ap;
  out.to = nearest.tp;
  if (wantBlockPoint) {
    const blk = blockPointForLine(nearest.ap, nearest.tp, board, nearest.am, nearest.tm, deps);
    if (blk !== null) out.block_at = blk;
  }
  return out;
}

/** EnhancedLineOfSight.block_point_for_line (11e): where terrain first blocks this one line (px), or null. */
export function blockPointForLine(from: V, to: V, board: Dict, shooterModel: Dict, targetModel: Dict, deps: VisibilityDeps): V | null {
  if (isZero(modelPosPx(shooterModel)) || isZero(modelPosPx(targetModel))) return null;
  const features = terrainOf(board, deps.memo);
  const ctx = buildPairContext(geomModel(shooterModel), geomModel(targetModel), features);
  const r = lineOfSight11e({ x: from.x / 40, y: from.y / 40 }, { x: to.x / 40, y: to.y / 40 }, features, ctx, true);
  if (r.hasLos || r.blockPoint === undefined) return null;
  return toPx(r.blockPoint);
}

/** RulesEngine._has_los_to_target_unit (#371): any alive pair sees, ignoring range and Indirect Fire. */
export function hasLosToTargetUnit(actorUnitId: string, targetUnitId: string, board: Dict, deps: VisibilityDeps): boolean {
  return unitSightLine(actorUnitId, targetUnitId, board, deps, false).has_los;
}

// ── weapon visibility ────────────────────────────────────────────────────

export interface VisibilityVerdict {
  visible: boolean;
  reason: string;
}

/**
 * RulesEngine._check_target_visibility core: some alive actor model (not at
 * (0, 0)) within `rangeIn` of an alive target model (not at (0, 0)); Indirect
 * Fire needs range only; otherwise the hidden gate and base-aware LoS.
 */
export function checkTargetVisibilityCore(actor: Dict, target: Dict, rangeIn: number, isIndirect: boolean, weaponName: unknown, board: Dict, deps: VisibilityDeps): VisibilityVerdict {
  const rangePx = rangeIn * 40;
  for (const am of get(actor, 'models', []) as Dict[]) {
    if (!truthy(get(am, 'alive', true))) continue;
    if (isZero(modelPosPx(am))) continue;
    for (const tm of get(target, 'models', []) as Dict[]) {
      if (!truthy(get(tm, 'alive', true))) continue;
      if (isZero(modelPosPx(tm))) continue;
      if (modelDistancePxState(am, tm) <= rangePx) {
        if (isIndirect) {
          deps.log?.(gdFormat("RulesEngine: [INDIRECT FIRE] Weapon '%s' targeting without LoS", [weaponName]));
          return { visible: true, reason: '' };
        }
        if (!hiddenModelVisibleTo(tm, target, am, board, deps)) continue;
        if (checkLineOfSight(am, tm, board, deps)) return { visible: true, reason: '' };
      }
    }
  }
  return { visible: false, reason: 'No valid targets in range and LoS' };
}

/** px -> inches (Measurement.px_to_inches). */
export function pxIn(px: number): number {
  return pxToInches(px);
}

