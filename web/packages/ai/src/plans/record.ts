// PlanRecorder.gd (PM-5): turn a laid-out board into a `wh40k_ai_plan` v1 (40k/docs/PLAN_FORMAT.md).
//
// The Plan Editor holds the session open at the end of DEPLOYMENT with the author's army placed;
// this reads that state back and serialises it so the AI can reproduce it (plans/consume.ts). Pure
// functions over a plain state; terrain pieces and the zone / layout data are passed in (Godot passes
// TerrainManager.terrain_features; the zone and layout files come from PlanEnvData, src/data.ts).
//
//   keys              <- resolve_game_identity + meta.game_config
//   deployment.order  <- state.phase_log, in dispatch order (DEPLOYMENT is held open, so the log still
//                        holds every action), then any placed unit the log does not name
//   placements        <- units[*].models[*].position, px -> inches (2 decimals)
//   reserves          <- units[*].status == IN_RESERVES (arrival round: info.arrival_round, default 2),
//                        or a painted RESERVE_UNTIL earmark (its round wins)
//   embarkations      <- units[*].embarked_in
//   attachments       <- units[*].attached_to
//   earmarks          <- meta.plan_earmarks (the intent painter), filtered to this seat's units
//
// Arithmetic follows Godot's: positions are Vector2 (float32) where PlanRecorder uses Vector2, doubles
// where it uses float (snappedf), so the emitted numbers are the same (plan-record-goldens.test.ts
// compares with 40k/tools/parity/export_plan_recorder_goldens.gd).

import { add, dist, divS, f, snapped, str, type V } from '@w40k/engine/compat';
import type { PlanEnvData } from '../data.ts';
import { get, type Dict } from '../gd.ts';
import { resolveGameIdentity } from './match.ts';
import { FORMAT_TAG, SCHEMA_VERSION, getZonePolygon, layoutExists } from './validate.ts';

/** Measurement.PX_PER_INCH. */
const PIXELS_PER_INCH = 40.0;
/** Board inches are rounded to this many decimals (0.01" = 0.4 px). */
const POSITION_DECIMALS = 2;
/** pow(0.1, POSITION_DECIMALS), as GDScript computes it (a double: 0.010000000000000002). */
const POSITION_STEP = Math.pow(0.1, POSITION_DECIMALS);
const PLACEMENT_ACTIONS = ['DEPLOY_UNIT', 'COMPOSITE_DEPLOY'];
const RESERVE_ACTIONS = ['PLACE_IN_RESERVES'];
/** The earliest legal arrival round (the format requires one, 2-3). */
export const DEFAULT_ARRIVAL_ROUND = 2;
/** GameStateData.UnitStatus.IN_RESERVES. */
const STATUS_IN_RESERVES = 7;

export interface RecordInfo {
  name?: string;
  description?: string;
  author?: string;
  player?: number;
  arrival_round?: number;
}

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Map);

/** GDScript int(v): ints and numeric strings to an integer, anything else 0. */
function gint(v: unknown, dflt = 0): number {
  if (v === undefined || v === null) return dflt;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

/** build_plan(state, info, terrain_pieces): the plan for one seat (NOT validated: the caller decides). */
export function buildPlan(env: PlanEnvData | undefined, state: Dict, info: RecordInfo = {}, terrainPieces: readonly unknown[] = []): Dict {
  const player = gint(info.player ?? 1, 1);
  let units = get(state, 'units', {}) as Dict;
  if (!isDict(units)) units = {};

  const identity = resolveGameIdentity(player, state);
  let gameConfig = get(get(state, 'meta', {}), 'game_config', {}) as Dict;
  if (!isDict(gameConfig)) gameConfig = {};

  let zoneId = str(identity.zone_id);
  if (zoneId === '') zoneId = str(get(gameConfig, 'deployment', ''));
  let layoutId = str(identity.layout_id);
  if (layoutId === '') layoutId = str(get(gameConfig, 'terrain', ''));
  // "" = matches any layout (legal, weaker); an id with no shipped layout file is a validator ERROR: drop it.
  if (layoutId !== '' && !layoutExists(env, layoutId)) layoutId = '';

  let armyFile = str(identity.army_key);
  if (armyFile === '') armyFile = str(get(gameConfig, `player${player}_army`, ''));

  const zonePoly = getZonePolygon(env, zoneId, 1);
  const objectives = objectivesInInches(state);

  const deployment = { order: [] as string[], placements: [] as Dict[], reserves: [] as Dict[], embarkations: [] as Dict[], attachments: [] as Dict[] };
  const plan: Dict = {
    format: FORMAT_TAG,
    version: SCHEMA_VERSION,
    name: str(info.name ?? '').trim(),
    description: str(info.description ?? ''),
    author: str(info.author ?? ''),
    keys: {
      army_file: armyFile,
      detachment_hint: str(identity.detachment),
      deployment_zone_id: zoneId,
      terrain_layout_id: layoutId,
      mission_id: str(get(gameConfig, 'mission', '')),
    },
    deployment,
    earmarks: [],
  };
  if (plan.name === '') plan.name = defaultPlanName(state, player);

  const arrivalRound = gint(info.arrival_round ?? DEFAULT_ARRIVAL_ROUND, DEFAULT_ARRIVAL_ROUND);

  // RESERVE_UNTIL is sugar over deployment.reserves and the two must agree: its round wins.
  const reserveUntil = new Map<string, number>();
  const painted = paintedEarmarks(state, units, player);
  for (const entry of painted) {
    if (str(get(entry, 'verb', '')) === 'RESERVE_UNTIL') reserveUntil.set(str(get(entry, 'unit', '')), gint(get(entry, 'round', arrivalRound)));
  }
  plan.earmarks = painted;

  for (const unitId of Object.keys(units)) {
    const unit = units[unitId];
    if (!isDict(unit)) continue;
    if (gint(get(unit, 'owner', 0)) !== player) continue;

    const attachedTo = get(unit, 'attached_to', null);
    if (attachedTo !== null && attachedTo !== undefined && str(attachedTo) !== '') {
      deployment.attachments.push({ character: str(unitId), bodyguard: str(attachedTo) });
      continue; // set up with its bodyguard
    }
    const embarkedIn = get(unit, 'embarked_in', null);
    if (embarkedIn !== null && embarkedIn !== undefined && str(embarkedIn) !== '') {
      deployment.embarkations.push({ unit: str(unitId), transport: str(embarkedIn) });
      continue; // deployed inside the transport
    }
    if (reserveUntil.has(str(unitId))) {
      deployment.reserves.push({ unit: str(unitId), arrival_round: reserveUntil.get(str(unitId))! });
      continue;
    }
    if (gint(get(unit, 'status', 0)) === STATUS_IN_RESERVES) {
      deployment.reserves.push({ unit: str(unitId), arrival_round: arrivalRound });
      continue;
    }
    const modelsInches = modelsInInches(unit);
    if (modelsInches.length === 0) continue; // nothing (or half a unit) placed: the formula handles it
    const placement: Dict = { unit: str(unitId), unit_name: str(get(get(unit, 'meta', {}), 'name', unitId)), models_inches: modelsInches };
    const anchors = anchorsFor(modelsInches, objectives, zonePoly, terrainPieces);
    if (Object.keys(anchors).length > 0) placement.anchors = anchors;
    deployment.placements.push(placement);
  }

  deployment.order = orderFromPhaseLog(state, deployment.placements, units, player);
  return plan;
}

/** default_plan_name: "<army_file> — <zone_id>". */
export function defaultPlanName(state: Dict, player = 1): string {
  const identity = resolveGameIdentity(player, state);
  let gameConfig = get(get(state, 'meta', {}), 'game_config', {}) as Dict;
  if (!isDict(gameConfig)) gameConfig = {};
  let army = str(identity.army_key);
  if (army === '') army = str(get(gameConfig, `player${player}_army`, ''));
  if (army === '') army = str(identity.faction_name || 'army');
  let zone = str(identity.zone_id);
  if (zone === '') zone = str(get(gameConfig, 'deployment', 'zone'));
  return `${army} — ${zone}`;
}

/** own_army: the seat's own units, in the shape PlanValidator.coverage / validatePlan's army wants. */
export function ownArmy(state: Dict, player = 1): Dict {
  const out: Dict = {};
  const units = get(state, 'units', {});
  if (!isDict(units)) return { units: out };
  for (const unitId of Object.keys(units)) {
    const unit = units[unitId];
    if (isDict(unit) && gint(get(unit, 'owner', 0)) === player) out[unitId] = unit;
  }
  return { units: out };
}

/** _painted_earmarks: meta.plan_earmarks, deep copies, one per unit, this seat's existing units only. */
function paintedEarmarks(state: Dict, units: Dict, player: number): Dict[] {
  const raw = get(get(state, 'meta', {}), 'plan_earmarks', []);
  if (!Array.isArray(raw)) return [];
  const out: Dict[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!isDict(entry)) continue;
    const unitId = str(get(entry, 'unit', ''));
    if (unitId === '' || seen.has(unitId)) continue;
    const unit = units[unitId];
    if (!isDict(unit) || gint(get(unit, 'owner', 0)) !== player) continue;
    seen.add(unitId);
    out.push(structuredClone(entry));
  }
  return out;
}

/** _to_vector2: a Vector2 (float32) from a position ({x, y}). */
function toVector2(value: unknown): V {
  if (isDict(value)) return { x: f(Number(get(value, 'x', 0.0))), y: f(Number(get(value, 'y', 0.0))) };
  return { x: 0, y: 0 };
}

/** _models_in_inches: every model as [x, y] inches in model order; [] if any model has no position. */
function modelsInInches(unit: Dict): number[][] {
  const models = get(unit, 'models', []);
  if (!Array.isArray(models) || models.length === 0) return [];
  const out: number[][] = [];
  for (const model of models) {
    if (!isDict(model)) return [];
    const pos = get(model, 'position', null);
    if (pos === null || pos === undefined) return [];
    const v = toVector2(pos);
    // v.x (float32) / PIXELS_PER_INCH in double, then snappedf (double).
    out.push([snapped(v.x / PIXELS_PER_INCH, POSITION_STEP), snapped(v.y / PIXELS_PER_INCH, POSITION_STEP)]);
  }
  return out;
}

/** _order_from_phase_log: placed units in phase_log order, then any placed unit the log missed. */
function orderFromPhaseLog(state: Dict, placements: readonly Dict[], units: Dict, player: number): string[] {
  const placed = new Set(placements.map((p) => str(get(p, 'unit', ''))));
  const order: string[] = [];
  const seen = new Set<string>();
  const logEntries = get(state, 'phase_log', []);
  if (Array.isArray(logEntries)) {
    for (const entry of logEntries) {
      if (!isDict(entry)) continue;
      const actionType = str(get(entry, 'type', ''));
      if (!(PLACEMENT_ACTIONS.includes(actionType) || RESERVE_ACTIONS.includes(actionType))) continue;
      const unitId = str(get(entry, 'unit_id', ''));
      if (unitId === '' || seen.has(unitId)) continue;
      if (gint(get(isDict(units[unitId]) ? units[unitId] : {}, 'owner', 0)) !== player) continue;
      if (!placed.has(unitId)) continue;
      seen.add(unitId);
      order.push(unitId);
    }
  }
  for (const p of placements) {
    const pid = str(get(p, 'unit', ''));
    if (!seen.has(pid)) {
      seen.add(pid);
      order.push(pid);
    }
  }
  return order;
}

/** _objectives_in_inches: [{id, position (Vector2 inches)}] from state.board.objectives (px). */
function objectivesInInches(state: Dict): Array<{ id: string; position: V }> {
  const out: Array<{ id: string; position: V }> = [];
  const board = get(state, 'board', {});
  if (!isDict(board)) return out;
  const objectives = get(board, 'objectives', []);
  if (!Array.isArray(objectives)) return out;
  for (const obj of objectives) {
    if (!isDict(obj)) continue;
    const pos = get(obj, 'position', null);
    if (pos === null || pos === undefined) continue;
    out.push({ id: str(get(obj, 'id', '')), position: divS(toVector2(pos), PIXELS_PER_INCH) });
  }
  return out;
}

/** _anchors_for: recorded-only context measured from the unit's centroid. */
function anchorsFor(modelsInches: readonly number[][], objectives: ReadonlyArray<{ id: string; position: V }>, zonePoly: readonly V[], terrainPieces: readonly unknown[]): Dict {
  const centroid = centroidOf(modelsInches);
  const anchors: Dict = {};

  let bestObj = '';
  let bestObjDist = Infinity;
  for (const obj of objectives) {
    const d = dist(centroid, obj.position);
    if (d < bestObjDist) {
      bestObjDist = d;
      bestObj = obj.id;
    }
  }
  if (bestObj !== '') anchors.nearest_objective = bestObj;

  if (zonePoly.length >= 3) anchors.depth_from_zone_edge_in = snapped(distanceToPolygonEdge(centroid, zonePoly), 0.1);

  let bestPiece = '';
  let bestPieceDist = Infinity;
  for (const piece of terrainPieces) {
    if (!isDict(piece)) continue;
    const piecePos = get(piece, 'position', null);
    if (piecePos === null || piecePos === undefined) continue;
    const d2 = dist(centroid, divS(toVector2(piecePos), PIXELS_PER_INCH));
    if (d2 < bestPieceDist) {
      bestPieceDist = d2;
      bestPiece = str(get(piece, 'id', ''));
    }
  }
  if (bestPiece !== '') anchors.nearest_terrain_piece = bestPiece;
  return anchors;
}

/** _centroid: Vector2 (float32) mean of the [x, y] pairs. */
function centroidOf(modelsInches: readonly number[][]): V {
  let sum: V = { x: 0, y: 0 };
  let n = 0;
  for (const pair of modelsInches) {
    if (Array.isArray(pair) && pair.length >= 2) {
      sum = add(sum, { x: f(Number(pair[0])), y: f(Number(pair[1])) });
      n += 1;
    }
  }
  if (n === 0) return { x: 0, y: 0 };
  return divS(sum, n);
}

/** Geometry2D.get_closest_point_to_segment (float32). */
function closestPointToSegment(p: V, a: V, b: V): V {
  const px = f(p.x - a.x);
  const py = f(p.y - a.y);
  const nx = f(b.x - a.x);
  const ny = f(b.y - a.y);
  const l2 = f(f(nx * nx) + f(ny * ny));
  if (l2 < 1e-20) return a;
  const d = f(f(f(nx * px) + f(ny * py)) / l2);
  if (d <= 0.0) return a;
  if (d >= 1.0) return b;
  return { x: f(a.x + f(nx * d)), y: f(a.y + f(ny * d)) };
}

/** _distance_to_polygon_edge: the shortest distance from `point` to the polygon's boundary. */
function distanceToPolygonEdge(point: V, poly: readonly V[]): number {
  let best = Infinity;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const closest = closestPointToSegment(point, poly[i], poly[(i + 1) % n]);
    const d = dist(point, closest);
    if (d < best) best = d;
  }
  return best === Infinity ? 0.0 : best;
}
