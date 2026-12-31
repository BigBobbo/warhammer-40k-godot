// A destroyed TRANSPORT's passengers (checklist 2.5 damage half,
// rules/transport-destruction). Ports of RulesEngine.gd:17074-17470:
// resolve_transport_destruction (18.05 emergency disembark: hazard rolls 1-2,
// mortal wounds through apply_mortal_wounds, status/flag diffs) and
// _emergency_disembark_placements / _emergency_disembark_candidates (every
// survivor set up wholly within 6" of the hull, nearest first, legal set-up,
// coherent; a model that cannot be set up is destroyed).
//
// TransportManager.resolve_transport_destroyed (the P3-32 path) is dead code
// whenever this path runs (it clears transport_data.embarked_units first:
// .llm/port-inventory/destruction-copies-diff.md) and is not ported.
//
// Geometry is Godot's float32 px maths (src/geometry/bases.ts, as
// src/rules/transports.ts): grid centres t_pos + Vector2(gx*20, gy*20),
// Vector2.distance_to, the shape-aware edge/overlap tests, and the
// is_equal_approx tie-breaks of the candidate sort (godotSortCustom).
// Terrain (Measurement.model_overlaps_any_wall: TerrainManager walls and
// solid_terrain_endpoint_blocker_11e) is `terrainBlocks`; by default the
// engine's port (phases/setup/placement.ts modelOverlapsAnyWall) on the live
// state's terrain, as Godot's TerrainManager.

import { godotDefect } from '../engine/defects.ts';
import { arrOf, dictOf, gdIntOf, get, truthy } from '../missions/util.ts';
import type { Dict } from '../missions/util.ts';
import type { Change } from '../core/diff.ts';
import type { HookEnv } from '../codex/hooks.ts';
import type { DiceRng } from '../rules/dice.ts';
import { attachedUnitTargetId } from '../rules/attached.ts';
import { pxModel } from '../rules/transports.ts';
import { isMonsterOrVehicle } from '../weapons/keywords.ts';
import { baseExtentPx, closestEdgePointPx, makeShape, shapeBounds, shapesOverlapPx } from '../geometry/bases.ts';
import type { PxModel } from '../geometry/bases.ts';
import { DEFAULT_BOARD, engagementRangeInches, modelDistancePxPrepared } from '../geometry/measure.ts';
import { add, dist, vec } from '../compat/f32.ts';
import type { V } from '../compat/f32.ts';
import { isEqualApprox } from '../compat/math.ts';
import { godotSortCustom } from '../compat/sort.ts';
import { UNIT_STATUS_NAMES } from '../state/schema.ts';
import { modelOverlapsAnyWall } from '../phases/setup/placement.ts';
import { applyMortalWounds } from './mortal-wounds.ts';

export const EMERGENCY_DISEMBARK_GRID_INCHES = 0.5;
const STATUS = (name: string): number => UNIT_STATUS_NAMES.indexOf(name as (typeof UNIT_STATUS_NAMES)[number]);
const DEPLOYED = STATUS('DEPLOYED');
const OFF_TABLE = [STATUS('UNDEPLOYED'), STATUS('DEPLOYING'), STATUS('IN_RESERVES')];

/** Measurement.model_overlaps_any_wall(test_model, unit_keywords): true when terrain forbids the base there. */
export type TerrainBlocks = (testModel: Dict, unitKeywords: readonly unknown[]) => boolean;

export interface TransportDestructionOptions {
  terrainBlocks?: TerrainBlocks;
  /** SettingsService board size (inches); default 44 x 60. */
  board?: { width: number; height: number };
}

const unitsOf = (board: Dict): Dict => dictOf(get(board, 'units', {}));

function shapeOf(model: Dict) {
  return makeShape({ base_type: get(model, 'base_type', 'circular'), base_mm: get(model, 'base_mm', 32), base_dimensions: get(model, 'base_dimensions', {}) });
}
/** Measurement.base_extent_px. */
const extentPx = (model: Dict): number => baseExtentPx(shapeOf(model));
const at = (m: PxModel, pos: V): PxModel => ({ pos, rot: m.rot, shape: m.shape });
const overlap = (a: PxModel, b: PxModel): boolean => shapesOverlapPx(a.shape, a.pos, a.rot, b.shape, b.pos, b.rot);

function outsideBoardPx(pos: V, m: PxModel, boardIn: { width: number; height: number }): boolean {
  const wPx = boardIn.width * 40;
  const hPx = boardIn.height * 40;
  if (wPx <= 0.0 || hPx <= 0.0) return false;
  const b = shapeBounds(m.shape);
  const minX = b[0] + pos.x;
  const minY = b[1] + pos.y;
  if (minX < 0.0 || minY < 0.0) return true;
  if (minX + b[2] > wPx) return true;
  if (minY + b[3] > hPx) return true;
  return false;
}

interface Blocker {
  model: Dict;
  px: PxModel;
  enemy: boolean;
  extent: number;
}

interface Candidate {
  pos: V;
  dist: number;
}

export interface PlacementResult {
  /** unit id -> model index -> position (px, float32), in set-up order */
  placed: Map<string, Map<number, V>>;
  destroyed: Map<string, number[]>;
  rejected: Map<string, number>;
}

const bump = (r: Map<string, number>, k: string): void => {
  r.set(k, (r.get(k) ?? 0) + 1);
};

function candidatesFor(model: Dict, keywords: readonly unknown[], transport: PxModel, tPos: V, setupPx: number, steps: number, gridPx: number, blockers: readonly Blocker[], rejected: Map<string, number>, opts: TransportDestructionOptions): Candidate[] {
  const cands: Candidate[] = [];
  const extent = extentPx(model);
  const erPx = engagementRangeInches(11) * 40;
  const me = pxModel(model);
  for (let gy = -steps; gy <= steps; gy++) {
    for (let gx = -steps; gx <= steps; gx++) {
      const pos = add(tPos, vec(gx * gridPx, gy * gridPx));
      const test = at(me, pos);
      if (dist(closestEdgePointPx(transport.shape, pos, transport.pos, transport.rot), pos) + extent > setupPx + 0.5) {
        bump(rejected, 'not wholly within 6"');
        continue;
      }
      if (overlap(test, transport)) {
        bump(rejected, 'overlaps the transport');
        continue;
      }
      if (outsideBoardPx(pos, test, opts.board ?? DEFAULT_BOARD)) {
        bump(rejected, 'off the battlefield');
        continue;
      }
      if (opts.terrainBlocks && opts.terrainBlocks({ ...model, position: { x: pos.x, y: pos.y }, alive: true }, keywords)) {
        bump(rejected, 'terrain');
        continue;
      }
      let illegal = '';
      for (const b of blockers) {
        const centre = dist(b.px.pos, pos);
        if (centre > extent + b.extent + erPx + 1.0) continue;
        if (overlap(test, b.px)) {
          illegal = 'overlaps a model';
          break;
        }
        // is_in_engagement_range_shape_aware: edge distance <= 2", vertical (elevation) <= 5"
        if (b.enemy && modelDistancePxPrepared(test, b.px) <= erPx && Math.abs(Number(get(model, 'elevation', 0.0)) - Number(get(b.model, 'elevation', 0.0))) <= 5.0) {
          illegal = 'within engagement range of an enemy';
          break;
        }
      }
      if (illegal !== '') {
        bump(rejected, illegal);
        continue;
      }
      cands.push({ pos, dist: modelDistancePxPrepared(test, transport) });
    }
  }
  godotSortCustom(cands, (a, b) => {
    if (!isEqualApprox(a.dist, b.dist)) return a.dist < b.dist;
    if (!isEqualApprox(a.pos.y, b.pos.y)) return a.pos.y < b.pos.y;
    return a.pos.x < b.pos.x;
  });
  return cands;
}

/** RulesEngine._emergency_disembark_placements (18.05). Pure. */
export function emergencyDisembarkPlacements(transport: Dict, toPlace: readonly { unit_id: string; model_indices: number[] }[], board: Dict, opts: TransportDestructionOptions = {}): PlacementResult {
  const out: PlacementResult = { placed: new Map(), destroyed: new Map(), rejected: new Map() };
  const units = unitsOf(board);
  let tModel: Dict | null = null;
  for (const tm of arrOf(get(transport, 'models', [])) as Dict[]) {
    if (get(tm, 'position', null) != null) {
      tModel = { ...tm, alive: true };
      break;
    }
  }
  if (tModel === null) {
    for (const e of toPlace) out.destroyed.set(e.unit_id, [...e.model_indices]);
    return out;
  }
  const tPx = pxModel(tModel);
  const tPos = tPx.pos;
  const tExtent = extentPx(tModel);
  const setupPx = 6.0 * 40;
  const erPx = engagementRangeInches(11) * 40;
  const owner = gdIntOf(get(transport, 'owner', 0));
  const placing = new Set(toPlace.map((e) => e.unit_id));
  const reach = tExtent + setupPx + erPx + 4.0 * 40;
  const blockers: Blocker[] = [];
  for (const uid of Object.keys(units)) {
    if (placing.has(uid) || uid === String(get(transport, 'id', ''))) continue;
    const u = dictOf(units[uid]);
    if (get(u, 'embarked_in', null) != null) continue;
    if (OFF_TABLE.includes(gdIntOf(get(u, 'status', DEPLOYED)))) continue;
    for (const m of arrOf(get(u, 'models', [])) as Dict[]) {
      if (!truthy(get(m, 'alive', true)) || get(m, 'position', null) == null) continue;
      const px = pxModel(m);
      if (dist(px.pos, tPos) > reach) continue;
      blockers.push({ model: m, px, enemy: gdIntOf(get(u, 'owner', 0)) !== owner, extent: extentPx(m) });
    }
  }
  const gridPx = EMERGENCY_DISEMBARK_GRID_INCHES * 40;
  const span = tExtent + setupPx;
  const steps = Math.trunc(Math.ceil(span / gridPx));
  const bySig = new Map<string, Candidate[]>();
  const placedModels: PxModel[] = [];
  const groupMembers = new Map<string, PxModel[]>();
  for (const entry of toPlace) {
    const uid = entry.unit_id;
    const unit = dictOf(get(units, uid, {}));
    const keywords = arrOf(get(dictOf(get(unit, 'meta', {})), 'keywords', []));
    const groupId = attachedUnitTargetId(uid, board);
    const placed = new Map<number, V>();
    const destroyed: number[] = [];
    out.placed.set(uid, placed);
    out.destroyed.set(uid, destroyed);
    for (const mi of entry.model_indices) {
      const model = dictOf((arrOf(get(unit, 'models', [])) as Dict[])[mi]);
      const sig = JSON.stringify([get(model, 'base_type', 'circular'), get(model, 'base_mm', 32), get(model, 'base_dimensions', {}), get(model, 'rotation', 0.0), keywords]);
      if (!bySig.has(sig)) bySig.set(sig, candidatesFor(model, keywords, tPx, tPos, setupPx, steps, gridPx, blockers, out.rejected, opts));
      const me = pxModel(model);
      let chosen: PxModel | null = null;
      for (const cand of bySig.get(sig) as Candidate[]) {
        const test = at(me, cand.pos);
        if (placedModels.some((pm) => overlap(test, pm))) {
          bump(out.rejected, 'overlaps a disembarking model');
          continue;
        }
        const members = groupMembers.get(groupId) ?? [];
        if (members.length > 0) {
          let nearOne = false;
          let withinNine = true;
          for (const other of members) {
            const dIn = modelDistancePxPrepared(test, other) / 40;
            if (dIn <= 2.0 + 0.01) nearOne = true;
            if (dIn > 9.0 + 0.01) withinNine = false;
          }
          if (!nearOne || !withinNine) {
            bump(out.rejected, 'breaks coherency');
            continue;
          }
        }
        chosen = test;
        break;
      }
      if (chosen === null) {
        destroyed.push(mi);
        continue;
      }
      placed.set(mi, chosen.pos);
      placedModels.push(chosen);
      if (!groupMembers.has(groupId)) groupMembers.set(groupId, []);
      (groupMembers.get(groupId) as PxModel[]).push(chosen);
    }
  }
  return out;
}

export interface TransportDestructionResult {
  embarked_unit_ids: string[];
  per_unit: Dict[];
  total_mortal_wounds: number;
  total_models_destroyed: number;
  all_diffs: Change[];
}

/**
 * RulesEngine.resolve_transport_destruction: per embarked unit a d6 per alive
 * model (1-2 fail: 1 mortal wound, 3 for a MONSTER/VEHICLE unit), the mortal
 * wounds (apply_mortal_wounds), the status/flag diffs, then 18.05 placement
 * of the survivors; finally the transport's embarked list is cleared.
 * Mutates the board's passenger models through apply_mortal_wounds, as Godot.
 */
export function resolveTransportDestruction(env: HookEnv, transportUnitId: string, board: Dict, rng: DiceRng, opts: TransportDestructionOptions = {}): TransportDestructionResult {
  const units = unitsOf(board);
  const transport = dictOf(get(units, transportUnitId, {}));
  const embarkedIds = [...(arrOf(get(dictOf(get(transport, 'transport_data', {})), 'embarked_units', [])) as string[])];
  if (embarkedIds.length === 0) return { embarked_unit_ids: [], per_unit: [], total_mortal_wounds: 0, total_models_destroyed: 0, all_diffs: [] };
  if (opts.terrainBlocks === undefined) {
    // Measurement.model_overlaps_any_wall(test_model, unit_keywords) on TerrainManager's (the live state's) terrain.
    opts = { ...opts, terrainBlocks: (m, kws) => { const p = dictOf(m.position); return modelOverlapsAnyWall(env.ctx, env.state as never, m, vec(Number(p.x), Number(p.y)), Number(get(m, 'rotation', 0.0)), kws); } };
  }
  // GODOT DEFECT EMERGENCY-IN-WALL (copied): INFANTRY may move through dense terrain, so they are also set up standing in a wall.
  // Fixed (13.06.01): nobody is; without keywords every wall counts.
  if (!godotDefect(env.ctx, 'EMERGENCY-IN-WALL')) { const blocks = opts.terrainBlocks!; opts = { ...opts, terrainBlocks: (m) => blocks(m, []) }; }
  const allDiffs: Change[] = [];
  const perUnit: Dict[] = [];
  let totalMw = 0;
  let totalDestroyed = 0;
  const toPlace: { unit_id: string; unit_name: unknown; model_indices: number[]; result_index: number }[] = [];
  for (const embarkedId of embarkedIds) {
    const unit = dictOf(get(units, embarkedId, {}));
    if (Object.keys(unit).length === 0) continue;
    const unitName = get(dictOf(get(unit, 'meta', {})), 'name', embarkedId);
    const models = arrOf(get(unit, 'models', [])) as Dict[];
    const ur: Dict = { unit_id: embarkedId, unit_name: unitName, model_rolls: [], mortal_wounds: 0, models_destroyed: 0, diffs: [] };
    const aliveCount = models.filter((m) => truthy(get(m, 'alive', true))).length;
    if (aliveCount === 0) {
      perUnit.push(ur);
      continue;
    }
    const rolls = rng.rollD6(aliveCount);
    ur.model_rolls = rolls;
    const perFail = isMonsterOrVehicle(unit) ? 3 : 1;
    let mw = 0;
    for (const r of rolls) if (r <= 2) mw += perFail;
    ur.mortal_wounds = mw;
    if (mw > 0) {
      const r = applyMortalWounds(env, embarkedId, mw, board, rng);
      ur.diffs.push(...r.diffs);
      ur.models_destroyed = r.casualties;
      totalDestroyed += r.casualties;
    }
    totalMw += mw;
    ur.diffs.push(
      { op: 'set', path: `units.${embarkedId}.embarked_in`, value: null },
      { op: 'set', path: `units.${embarkedId}.status`, value: DEPLOYED },
      { op: 'set', path: `units.${embarkedId}.flags.battle_shocked`, value: true },
      { op: 'set', path: `units.${embarkedId}.flags.moved`, value: true },
      { op: 'set', path: `units.${embarkedId}.flags.cannot_charge`, value: true },
      { op: 'set', path: `units.${embarkedId}.disembarked_this_phase`, value: true },
    );
    const hazardDead = new Set<number>();
    for (const d of ur.diffs as Change[]) {
      const dp = String(get(d, 'path', '')).split('.');
      if (dp.length === 5 && dp[0] === 'units' && dp[1] === embarkedId && dp[2] === 'models' && dp[4] === 'alive' && d.value === false) hazardDead.add(gdIntOf(dp[3]));
    }
    const survivors: number[] = [];
    for (let i = 0; i < models.length; i++) if (truthy(get(models[i], 'alive', true)) && !hazardDead.has(i)) survivors.push(i);
    toPlace.push({ unit_id: embarkedId, unit_name: unitName, model_indices: survivors, result_index: perUnit.length });
    allDiffs.push(...ur.diffs);
    perUnit.push(ur);
  }
  const placement = emergencyDisembarkPlacements(transport, toPlace, board, opts);
  for (const entry of toPlace) {
    const ur = perUnit[entry.result_index];
    const placed = placement.placed.get(entry.unit_id) ?? new Map<number, V>();
    const unplaced = placement.destroyed.get(entry.unit_id) ?? [];
    for (const [mi, pos] of placed) {
      const d: Change = { op: 'set', path: `units.${entry.unit_id}.models.${mi}.position`, value: { x: pos.x, y: pos.y } };
      ur.diffs.push(d);
      allDiffs.push(d);
    }
    for (const mi of unplaced) {
      for (const d of [{ op: 'set', path: `units.${entry.unit_id}.models.${mi}.current_wounds`, value: 0 }, { op: 'set', path: `units.${entry.unit_id}.models.${mi}.alive`, value: false }] as Change[]) {
        ur.diffs.push(d);
        allDiffs.push(d);
      }
    }
    ur.models_placed = placed.size;
    ur.models_unplaceable = unplaced.length;
    ur.models_destroyed = gdIntOf(get(ur, 'models_destroyed', 0)) + unplaced.length;
    totalDestroyed += unplaced.length;
  }
  allDiffs.push({ op: 'set', path: `units.${transportUnitId}.transport_data.embarked_units`, value: [] });
  return { embarked_unit_ids: embarkedIds, per_unit: perUnit, total_mortal_wounds: totalMw, total_models_destroyed: totalDestroyed, all_diffs: allDiffs };
}
