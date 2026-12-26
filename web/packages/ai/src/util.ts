// Board / unit utilities of AIDecisionMaker.gd shared by several phase deciders
// (utility block :24370-25839, display-name helpers :14-19, weapon-class
// helpers :2896-2935, :13573, :19752).
//
// Number types follow GDScript exactly (spec .llm/geometry-port-spec.md §2):
// a Vector2 is float32 (every store goes through `vec` / Math.fround), a
// `.x` read widens it to double, and scalar maths stays double. Zone bounds,
// radii and spacings are doubles.

import { add, clamp, dist, f, vec, type V } from '@w40k/engine/compat';
import { isPointInPolygonPx } from '@w40k/engine/geometry';
import { UnitStatus } from '@w40k/engine/state';
import { str } from '@w40k/engine/compat';
import type { AiContext } from './context.ts';
import { gdFloat, gdInt, get, truthy, type Dict } from './gd.ts';
import { aiRandf } from './rng.ts';
import { AI_CONSTS } from './params.defaults.ts';

export const PIXELS_PER_INCH = AI_CONSTS.PIXELS_PER_INCH.value as number;
export const BOARD_WIDTH_PX = AI_CONSTS.BOARD_WIDTH_PX.value as number;
export const BOARD_HEIGHT_PX = AI_CONSTS.BOARD_HEIGHT_PX.value as number;
export const CHARGE_RANGE_PX = AI_CONSTS.CHARGE_RANGE_PX.value as number;
export const OBJECTIVE_CONTROL_RANGE_PX = AI_CONSTS.OBJECTIVE_CONTROL_RANGE_PX.value as number;

export type Unit = Dict;
export type Units = { [id: string]: Unit };

/** Zone bounds dictionary (_get_deployment_zone_bounds): doubles, px. */
export interface ZoneBounds { min_x: number; max_x: number; min_y: number; max_y: number }

/** A deployed-model obstacle (_get_all_deployed_model_positions). */
export interface Obstacle {
  position: V;
  base_mm: unknown;
  base_type: unknown;
  base_dimensions: unknown;
  rotation?: unknown;
  unit_id?: string;
  model_id?: string;
}

// ---------------------------------------------------------------- names, status

/** _dn(unit, fallback): meta.display_name, else meta.name, else fallback. */
export function dn(unit: unknown, fallback: unknown = ''): string {
  return dnMeta(get(unit, 'meta', {}), fallback);
}

/** _dn_meta */
export function dnMeta(meta: unknown, fallback: unknown = ''): string {
  return str(get(meta, 'display_name', get(meta, 'name', fallback)));
}

export const statusOf = (u: unknown): number => gdInt(get(u, 'status', 0));
export const ownerOf = (u: unknown): number => gdInt(get(u, 'owner', 0));
export const isAliveModel = (m: unknown): boolean => truthy(get(m, 'alive', true));

/** A position Variant (Vector2 or {x, y}) as a float32 Vector2; null when absent. */
export function posOf(p: unknown): V | null {
  if (p === null || p === undefined) return null;
  return vec(gdFloat(get(p, 'x', 0)), gdFloat(get(p, 'y', 0)));
}

/** snapshot.units */
export function unitsOf(snapshot: unknown): Units {
  return get(snapshot, 'units', {}) as Units;
}

// ---------------------------------------------------------------- board queries

/** _get_objectives(snapshot): marker positions (float32), entries without a position skipped. */
export function getObjectives(snapshot: unknown): V[] {
  const out: V[] = [];
  for (const obj of get(get(snapshot, 'board', {}), 'objectives', []) as unknown[]) {
    const pos = get(obj, 'position', null);
    // `if pos:` — positions are Vector2 in state, and Vector2(0, 0) is falsy.
    const p = posOf(pos);
    if (p !== null && (p.x !== 0 || p.y !== 0)) out.push(p);
  }
  return out;
}

/** _get_units_for_player: owned units with an alive model (any status). */
export function getUnitsForPlayer(snapshot: unknown, player: number): Units {
  const out: Units = {};
  const units = unitsOf(snapshot);
  for (const id of Object.keys(units)) {
    const u = units[id];
    if (get(u, 'owner', 0) !== player) continue;
    if ((get(u, 'models', []) as unknown[]).some(isAliveModel)) out[id] = u;
  }
  return out;
}

/** _get_enemy_units: deployed (not UNDEPLOYED / IN_RESERVES) enemy units with an alive model. */
export function getEnemyUnits(snapshot: unknown, player: number): Units {
  const out: Units = {};
  const units = unitsOf(snapshot);
  for (const id of Object.keys(units)) {
    const u = units[id];
    if (get(u, 'owner', 0) === player) continue;
    const s = statusOf(u);
    if (s === UnitStatus.UNDEPLOYED || s === UnitStatus.IN_RESERVES) continue;
    if ((get(u, 'models', []) as unknown[]).some(isAliveModel)) out[id] = u;
  }
  return out;
}

/** _get_deployment_zone_bounds: bounding box of the player's zone (poly in inches, legacy vertices in px). */
export function getDeploymentZoneBounds(snapshot: unknown, player: number): ZoneBounds {
  for (const zone of get(get(snapshot, 'board', {}), 'deployment_zones', []) as unknown[]) {
    if (get(zone, 'player', 0) !== player) continue;
    const poly = get(zone, 'poly', []) as unknown[];
    const useInches = poly.length > 0;
    const vertices = useInches ? poly : (get(zone, 'vertices', []) as unknown[]);
    if (vertices.length > 0) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const v of vertices) {
        let vx = gdFloat(get(v, 'x', 0));
        let vy = gdFloat(get(v, 'y', 0));
        if (useInches) {
          vx *= PIXELS_PER_INCH;
          vy *= PIXELS_PER_INCH;
        }
        // GDScript min()/max(): b replaces a only when strictly smaller / larger.
        if (vx < minX) minX = vx;
        if (maxX < vx) maxX = vx;
        if (vy < minY) minY = vy;
        if (maxY < vy) maxY = vy;
      }
      return { min_x: minX, max_x: maxX, min_y: minY, max_y: maxY };
    }
  }
  if (player === 1) return { min_x: 40.0, max_x: 1720.0, min_y: 10.0, max_y: 470.0 };
  return { min_x: 40.0, max_x: 1720.0, min_y: 1930.0, max_y: 2390.0 };
}

/** _get_deployment_zone_polygon_pixels (also AIPlayer's copy): the zone poly in px, float32. */
export function getDeploymentZonePolygonPixels(snapshot: unknown, player: number): V[] {
  const poly: V[] = [];
  for (const zone of get(get(snapshot, 'board', {}), 'deployment_zones', []) as unknown[]) {
    if (get(zone, 'player', 0) === player) {
      for (const vertex of get(zone, 'poly', []) as unknown[]) {
        poly.push(vec(gdFloat(get(vertex, 'x', 0)) * PIXELS_PER_INCH, gdFloat(get(vertex, 'y', 0)) * PIXELS_PER_INCH));
      }
      break;
    }
  }
  return poly;
}

// ---------------------------------------------------------------- base radii

const MM_TO_PX = PIXELS_PER_INCH / 25.4;

function dimsOf(baseDimensions: unknown, baseMm: number): { length: number; width: number } {
  return {
    length: gdFloat(get(baseDimensions ?? {}, 'length', baseMm)),
    width: gdFloat(get(baseDimensions ?? {}, 'width', baseMm * 0.6)),
  };
}

/** _model_bounding_radius_px (base_mm is a typed int parameter). */
export function modelBoundingRadiusPx(baseMm: number, baseType: unknown = 'circular', baseDimensions: unknown = {}): number {
  const b = gdInt(baseMm);
  if (baseType === 'rectangular' || baseType === 'oval') {
    const { length, width } = dimsOf(baseDimensions, b);
    const diag = Math.sqrt(length * length + width * width);
    return (diag / 2.0) * MM_TO_PX;
  }
  return (b / 2.0) * MM_TO_PX;
}

/** _model_movement_radius_px */
export function modelMovementRadiusPx(baseMm: number, baseType: unknown = 'circular', baseDimensions: unknown = {}): number {
  const b = gdInt(baseMm);
  if (baseType === 'rectangular' || baseType === 'oval') {
    const { length, width } = dimsOf(baseDimensions, b);
    return ((length + width) / 4.0) * MM_TO_PX;
  }
  return (b / 2.0) * MM_TO_PX;
}

/** _model_min_radius_px */
export function modelMinRadiusPx(baseMm: number, baseType: unknown = 'circular', baseDimensions: unknown = {}): number {
  const b = gdInt(baseMm);
  if (baseType === 'rectangular' || baseType === 'oval') {
    const { length, width } = dimsOf(baseDimensions, b);
    return (Math.min(length, width) / 2.0) * MM_TO_PX;
  }
  return (b / 2.0) * MM_TO_PX;
}

// ---------------------------------------------------------------- formations

/** _generate_formation_positions: up to 5 columns, base diameter + 10 px apart, clamped into the zone box. */
export function generateFormationPositions(centroid: V, numModels: number, baseMm: number, zone: ZoneBounds): V[] {
  const b = gdInt(baseMm);
  const positions: V[] = [];
  const r = (b / 2.0) * (PIXELS_PER_INCH / 25.4);
  const spacing = r * 2.0 + 10.0;
  const cols = Math.min(5, numModels);
  const rows = Math.ceil(numModels / cols);
  const startX = centroid.x - ((cols - 1) * spacing) / 2.0;
  const startY = centroid.y - ((rows - 1) * spacing) / 2.0;
  const margin = r + 5.0;
  for (let i = 0; i < numModels; i++) {
    const row = Math.trunc(i / cols);
    const col = i % cols;
    let pos = vec(startX + col * spacing, startY + row * spacing);
    pos = vec(clamp(pos.x, zone.min_x + margin, zone.max_x - margin), pos.y);
    pos = vec(pos.x, clamp(pos.y, zone.min_y + margin, zone.max_y - margin));
    positions.push(pos);
  }
  return positions;
}

/** _get_all_deployed_model_positions: every alive positioned model of a DEPLOYED unit. */
export function getAllDeployedModelPositions(snapshot: unknown): Obstacle[] {
  const out: Obstacle[] = [];
  const units = unitsOf(snapshot);
  for (const id of Object.keys(units)) {
    const u = units[id];
    if (get(u, 'status', 0) !== UnitStatus.DEPLOYED) continue;
    for (const m of get(u, 'models', []) as unknown[]) {
      if (!isAliveModel(m)) continue;
      const p = posOf(get(m, 'position', null));
      if (p === null) continue;
      out.push({
        position: p,
        base_mm: get(m, 'base_mm', 32),
        base_type: get(m, 'base_type', 'circular'),
        base_dimensions: get(m, 'base_dimensions', {}),
        rotation: get(m, 'rotation', 0.0),
        unit_id: id,
        model_id: str(get(m, 'id', '')),
      });
    }
  }
  return out;
}

/** _position_collides_with_deployed */
export function positionCollidesWithDeployed(pos: V, baseMm: number, obstacles: readonly Obstacle[], minGapPx = 1.0,
  baseType: unknown = 'circular', baseDimensions: unknown = {}, radiusFactor = 1.0): boolean {
  const mine = modelMovementRadiusPx(baseMm, baseType, baseDimensions) * radiusFactor;
  for (const dm of obstacles) {
    const other = modelMovementRadiusPx(gdFloat(dm.base_mm ?? 32), dm.base_type ?? 'circular', dm.base_dimensions ?? {}) * radiusFactor;
    if (dist(pos, dm.position) < mine + other + minGapPx) return true;
  }
  return false;
}

/**
 * positionCollidesWithDeployed(pos, …, obstacles, minGapPx, …, 1.0) for a fixed obstacle list
 * queried many times (the spiral searches): the obstacles are bucketed in a grid once, and a
 * query runs the same per-obstacle test on the buckets within reach only. The verdict is an
 * any-of, so it equals the full scan's whenever the buckets hold every obstacle that can
 * collide: within mine + the largest other radius + minGapPx (+1 px slack for the float32
 * distance) on each axis. A position or radius that is not finite or beyond ±1e5 px (float32
 * distances there are coarser than the slack) is never bucketed: it is tested on every query,
 * and such a query runs the full scan.
 */
export function obstacleGrid(obstacles: readonly Obstacle[]): (pos: V, baseMm: number, minGapPx: number, baseType: unknown, baseDimensions: unknown) => boolean {
  const LIMIT = 1.0e5;
  const ok = (v: number): boolean => Number.isFinite(v) && Math.abs(v) <= LIMIT;
  const radii = obstacles.map((dm) => modelMovementRadiusPx(gdFloat(dm.base_mm ?? 32), dm.base_type ?? 'circular', dm.base_dimensions ?? {}) * 1.0);
  let maxR = 0;
  const loose: number[] = [];
  for (let i = 0; i < obstacles.length; i++) {
    const p = obstacles[i].position;
    if (ok(radii[i]) && ok(p.x) && ok(p.y)) maxR = Math.max(maxR, radii[i]);
    else loose.push(i);
  }
  const cell = Math.max(64, 2 * maxR);
  // Cell (x, y) -> one integer key (perf, exact: the same buckets as the old "x,y" string keys).
  // Bucketed positions are within ±1e5 px and queried cells within ±(1e5 + reach ≤ 1e5) px, so
  // |x|, |y| ≤ 2e5 / 64 < 4096 and (x + 8192) * 16384 + (y + 8192) is one-to-one there.
  const key = (x: number, y: number): number => (x + 8192) * 16384 + (y + 8192);
  const cells = new Map<number, number[]>();
  for (let i = 0; i < obstacles.length; i++) {
    const p = obstacles[i].position;
    if (!(ok(radii[i]) && ok(p.x) && ok(p.y))) continue;
    const k = key(Math.floor(p.x / cell), Math.floor(p.y / cell));
    const b = cells.get(k);
    if (b === undefined) cells.set(k, [i]);
    else b.push(i);
  }
  // modelMovementRadiusPx of the querying model, for the last (baseMm, baseType, baseDimensions)
  // asked (perf, exact: a pure function of those, and the callers ask with the same ones).
  let lastMm: number = NaN;
  let lastType: unknown;
  let lastDims: unknown;
  let lastMine = 0;
  return (pos, baseMm, minGapPx, baseType, baseDimensions) => {
    if (!(baseMm === lastMm && baseType === lastType && baseDimensions === lastDims)) {
      lastMine = modelMovementRadiusPx(baseMm, baseType, baseDimensions) * 1.0;
      lastMm = baseMm;
      lastType = baseType;
      lastDims = baseDimensions;
    }
    const mine = lastMine;
    const reach = mine + maxR + minGapPx + 1.0;
    if (!(ok(pos.x) && ok(pos.y) && ok(reach))) return positionCollidesWithDeployed(pos, baseMm, obstacles, minGapPx, baseType, baseDimensions);
    for (const i of loose) if (dist(pos, obstacles[i].position) < mine + radii[i] + minGapPx) return true;
    if (reach < 0) return false;
    const x0 = Math.floor((pos.x - reach) / cell);
    const x1 = Math.floor((pos.x + reach) / cell);
    const y0 = Math.floor((pos.y - reach) / cell);
    const y1 = Math.floor((pos.y + reach) / cell);
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const b = cells.get(key(x, y));
        if (b !== undefined) for (const i of b) if (dist(pos, obstacles[i].position) < mine + radii[i] + minGapPx) return true;
      }
    }
    return false;
  };
}

/** _resolve_formation_collisions: spiral each colliding / incoherent position to a free coherent spot. */
export function resolveFormationCollisions(c: AiContext, positions: readonly V[], baseMm: number, deployed: readonly Obstacle[], zone: ZoneBounds,
  baseType: unknown = 'circular', baseDimensions: unknown = {}, deployedGrid?: ReturnType<typeof obstacleGrid>): V[] {
  const b = gdInt(baseMm);
  const resolved: V[] = [];
  const placed: Obstacle[] = [];
  const myRadius = modelBoundingRadiusPx(b, baseType, baseDimensions);
  const margin = myRadius + 5.0;
  const step = myRadius * 2.0 + 8.0;
  const bri = b / 2.0 / 25.4;
  const coherencyMaxPx = (2.0 + bri * 2.0) * PIXELS_PER_INCH;
  const required = 1; // 11e (03.03): one neighbour within 2"
  const coherentWith = (p: V): boolean => {
    if (resolved.length === 0) return true;
    let conn = 0;
    for (const prev of resolved) {
      if (dist(p, prev) <= coherencyMaxPx) {
        conn += 1;
        if (conn >= required) break;
      }
    }
    return conn >= required || (resolved.length < required && conn >= resolved.length);
  };
  const place = (p: V): void => {
    resolved.push(p);
    placed.push({ position: p, base_mm: b, base_type: baseType, base_dimensions: baseDimensions });
  };
  // positionCollidesWithDeployed over deployed + placed: the fixed deployed models through the grid.
  // `deployedGrid`: obstacleGrid(deployed) built by a caller that resolves many formations
  // against the same, unchanged `deployed` list (perf, exact).
  const deployedHits = deployedGrid ?? obstacleGrid(deployed);
  const collides = (p: V): boolean => deployedHits(p, b, 1.0, baseType, baseDimensions) || positionCollidesWithDeployed(p, b, placed, 1.0, baseType, baseDimensions);
  for (const pos of positions) {
    if (!collides(pos) && coherentWith(pos)) {
      place(pos);
      continue;
    }
    let found = false;
    for (let ring = 1; ring < 12 && !found; ring++) {
      const ringRadius = step * ring;
      const n = Math.max(8, ring * 8);
      for (let k = 0; k < n; k++) {
        const angle = (2.0 * Math.PI * k) / n;
        let cand = vec(pos.x + Math.cos(angle) * ringRadius, pos.y + Math.sin(angle) * ringRadius);
        cand = vec(clamp(cand.x, zone.min_x + margin, zone.max_x - margin), cand.y);
        cand = vec(cand.x, clamp(cand.y, zone.min_y + margin, zone.max_y - margin));
        if (!collides(cand) && coherentWith(cand)) {
          place(cand);
          found = true;
          break;
        }
      }
    }
    if (!found) {
      c.log('AIDecisionMaker: WARNING - Could not find collision-free coherent position for model, using original');
      place(pos);
    }
  }
  return resolved;
}

/** _plan_shape_inside_polygon: the phase's wholly-within-zone rule (Measurement.shape_wholly_in_polygon). */
export function shapeInsidePolygon(c: AiContext, pos: V, model: Dict, _radiusPx: number, poly: readonly V[]): boolean {
  if (poly.length < 3) return true;
  return c.measurement.shapeWhollyInPolygon(pos, model, 0.0, poly);
}

/** _formation_inside_zone */
export function formationInsideZone(c: AiContext, positions: readonly V[], models: readonly unknown[], radiusPx: number, zonePoly: readonly V[]): boolean {
  if (zonePoly.length < 3) return true;
  for (let i = 0; i < positions.length; i++) {
    const m = i < models.length && isDictValue(models[i]) ? (models[i] as Dict) : {};
    if (!shapeInsidePolygon(c, positions[i], m, radiusPx, zonePoly)) return false;
  }
  return true;
}

function isDictValue(v: unknown): boolean {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** _find_in_zone_formation (PM-F1): up to 40 random centres (AI RNG), judged after collision resolution. */
export function findInZoneFormation(c: AiContext, models: readonly unknown[], baseMm: number, baseType: unknown, baseDimensions: unknown,
  zone: ZoneBounds, zonePoly: readonly V[], deployed: readonly Obstacle[], keywords: readonly unknown[]): V[] {
  if (zonePoly.length < 3) return [];
  const radiusPx = modelBoundingRadiusPx(baseMm, baseType, baseDimensions);
  const width = zone.max_x - zone.min_x;
  const height = zone.max_y - zone.min_y;
  const margin = 60.0;
  for (let sample = 0; sample < 40; sample++) {
    const cx = zone.min_x + margin + aiRandf(c.mem) * Math.max(1.0, width - margin * 2.0);
    const cy = zone.min_y + margin + aiRandf(c.mem) * Math.max(1.0, height - margin * 2.0);
    const centre = vec(cx, cy);
    if (!isPointInPolygonPx(centre, zonePoly)) continue;
    let cand = generateFormationPositions(centre, models.length, baseMm, zone);
    cand = resolveFormationCollisions(c, cand, baseMm, deployed, zone, baseType, baseDimensions);
    if (!formationInsideZone(c, cand, models, radiusPx, zonePoly)) continue;
    let walled = false;
    for (let i = 0; i < cand.length; i++) {
      const probe = i < models.length && isDictValue(models[i]) ? (models[i] as Dict) : {};
      if (c.measurement.modelOverlapsAnyWall(probe, cand[i], 0.0, keywords)) {
        walled = true;
        break;
      }
    }
    if (walled) continue;
    return cand;
  }
  return [];
}

/** _find_wall_free_center: up to 30 random centres (AI RNG) inside the zone polygon clear of walls; null = Vector2.ZERO. */
export function findWallFreeCenter(c: AiContext, modelTemplate: Dict, zone: ZoneBounds, zonePoly: readonly V[], keywords: readonly unknown[] = []): V | null {
  const zw = zone.max_x - zone.min_x;
  const zh = zone.max_y - zone.min_y;
  const margin = 80.0;
  for (let sample = 0; sample < 30; sample++) {
    const x = zone.min_x + margin + aiRandf(c.mem) * (zw - margin * 2);
    const y = zone.min_y + margin + aiRandf(c.mem) * (zh - margin * 2);
    const p = vec(x, y);
    if (zonePoly.length > 0 && !isPointInPolygonPx(p, zonePoly)) continue;
    if (!c.measurement.modelOverlapsAnyWall(modelTemplate, p, 0.0, keywords)) return p;
  }
  return null;
}

// ---------------------------------------------------------------- weapons

const lower = (v: unknown): string => str(v).toLowerCase();
const weaponsOf = (unit: unknown): Dict[] => get(get(unit, 'meta', {}), 'weapons', []) as Dict[];

/** _unit_has_ranged_weapons */
export function unitHasRangedWeapons(unit: unknown): boolean {
  return weaponsOf(unit).some((w) => lower(get(w, 'type', '')) === 'ranged');
}

/** _unit_has_melee_weapons */
export function unitHasMeleeWeapons(unit: unknown): boolean {
  return weaponsOf(unit).some((w) => lower(get(w, 'type', '')) === 'melee');
}

/** int(Variant): int(String) is String.to_int (digits only, so "D6" -> 6). */
const vInt = (v: unknown): number => gdInt(v);

/** _unit_has_real_melee_weapon */
export function unitHasRealMeleeWeapon(unit: unknown): boolean {
  for (const w of weaponsOf(unit)) {
    if (lower(get(w, 'type', '')) !== 'melee') continue;
    const dmg = str(get(w, 'damage', '1')).toUpperCase();
    if (vInt(get(w, 'strength', 0)) >= 5 || vInt(str(get(w, 'ap', '0'))) <= -1 || dmg.includes('D') || vInt(dmg) >= 2 || vInt(str(get(w, 'attacks', '0'))) >= 3) return true;
  }
  return false;
}

/** _is_melee_focused_unit */
export function isMeleeFocusedUnit(unit: unknown): boolean {
  if (!unitHasMeleeWeapons(unit)) return false;
  if (!unitHasRangedWeapons(unit)) return true;
  let strong = false;
  for (const w of weaponsOf(unit)) {
    if (lower(get(w, 'type', '')) !== 'ranged') continue;
    const special = lower(get(w, 'special_rules', ''));
    const s = vInt(get(w, 'strength', 0));
    const a = vInt(get(w, 'attacks', 0));
    if (special.includes('pistol')) continue;
    if (s >= 5 && a >= 2) { strong = true; break; }
    if (a >= 4) { strong = true; break; }
  }
  if (strong) return false;
  return unitHasRealMeleeWeapon(unit);
}

export { add, f };

/** AI3-3 fixed: each of the opponent's zone polygons in px (zones with fewer than 3 points are skipped). */
export function opponentZonePolys(snapshot: Dict, opponent: number): V[][] {
  const out: V[][] = [];
  for (const zone of get(get(snapshot, 'board', {}), 'deployment_zones', []) as Dict[]) {
    if (get(zone, 'player', 0) !== opponent) continue;
    const poly: V[] = [];
    for (const v of get(zone, 'poly', get(zone, 'vertices', [])) as unknown[]) {
      if (v !== null && typeof v === 'object' && !Array.isArray(v) && 'x' in v && 'y' in v) {
        poly.push(vec(gdFloat(get(v, 'x', 0)) * PIXELS_PER_INCH, gdFloat(get(v, 'y', 0)) * PIXELS_PER_INCH));
      }
    }
    if (poly.length >= 3) out.push(poly);
  }
  return out;
}

/** AI3-2 fixed: the centroid of the formation actually placed (alive models' positions), not candidate 0. */
export function formationCentroid(placed: readonly (V | null)[], fallback: V): V {
  let x = 0;
  let y = 0;
  let n = 0;
  for (const p of placed) {
    if (p === null || p === undefined) continue;
    x += p.x;
    y += p.y;
    n += 1;
  }
  return n > 0 ? vec(x / n, y / n) : fallback;
}
