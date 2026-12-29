// Objective markers: set-up from the terrain layout (D3-a) or the deployment
// data, Chapter Approved designations, lookups (autoloads/MissionManager.gd:
// 222-310). Writes are returned as diffs on Godot's paths (MissionManager wrote
// `board.objectives` in place, MissionManager.gd:249).

import { GodotVector2 } from '../state/schema.ts';
import { dist, vec } from '../compat/f32.ts';
import type { Change } from '../core/diff.ts';
import type { DeploymentZones } from '../data/zones/index.ts';
import type { TerrainLayouts } from '../data/terrain/index.ts';
import { arrOf, dictOf, gdIntOf, get, gdStr, posPx } from './util.ts';
import type { Dict } from './util.ts';
import { mmPath } from './state.ts';
import type { MissionCtx } from './oc.ts';

/**
 * Data tables the mission core reads from `ctx.data` (conventions and types:
 * EngineDataTables in src/engine/context.ts):
 *   terrainLayouts   TerrainLayouts  (TerrainManager.layout_objectives of board.terrain_layout)
 *   deploymentZones  DeploymentZones (DeploymentZoneData.get_objectives_px fallback)
 */
export interface MissionDataTables {
  terrainLayouts?: TerrainLayouts;
  deploymentZones?: DeploymentZones;
}

export function missionData(ctx: MissionCtx | undefined): MissionDataTables {
  const d = ctx?.data;
  return { terrainLayouts: d?.terrainLayouts, deploymentZones: d?.deploymentZones };
}

/** GameState.get_deployment_type (GameState.gd:223). */
export function deploymentType(state: Dict): string {
  return get(dictOf(get(state, 'meta', {})), 'deployment_type', 'hammer_anvil');
}

/** TerrainManager.layout_objectives for the state's layout (re-read from data, as Godot does on load). [] without a layout or data. */
export function layoutObjectivesFor(state: Dict, ctx?: MissionCtx): unknown[] {
  const layouts = missionData(ctx).terrainLayouts;
  const layout = get<unknown>(dictOf(get(state, 'board', {})), 'terrain_layout', '');
  if (layouts === undefined || typeof layout !== 'string' || layout === '') return [];
  return arrOf(layouts.load(layout).layout_objectives);
}

/**
 * MissionManager._setup_objectives_for_deployment: the objective dicts (px
 * Vector2 positions) from the layout's own markers, else from the deployment
 * data, with their designations.
 */
export function buildObjectives(state: Dict, deployment: string, layoutObjectives: readonly unknown[], zones?: DeploymentZones): Dict[] {
  let objectives: Dict[] = [];
  if (layoutObjectives.length > 0) {
    for (const o of layoutObjectives) {
      const obj = dictOf(o);
      const pos = arrOf(get(obj, 'position', [0, 0]));
      objectives.push({
        id: gdStr(get(obj, 'id', '')),
        position: new GodotVector2(Number(pos[0]) * 40, Number(pos[1]) * 40),
        radius_mm: gdIntOf(get(obj, 'radius_mm', 40)),
        zone: gdStr(get(obj, 'zone', 'no_mans_land')),
        source_pieces: structuredClone(arrOf(get(obj, 'source_pieces', []))),
        ...(typeof obj.designation === 'string' ? { designation: obj.designation } : {}),
      });
    }
  } else {
    if (zones === undefined) throw new Error('missions: no layout objectives and no deploymentZones data (ctx.data.deploymentZones)');
    objectives = zones.getObjectivesPx(deployment).map((o) => ({ id: o.id, position: o.position, radius_mm: o.radius_mm, zone: o.zone }));
  }
  // a board that names its objectives (the official ones: a card can have two central objectives) keeps its names
  if (!objectives.every((o) => typeof o.designation === 'string')) assignObjectiveDesignations(state, objectives);
  return objectives;
}

/** MissionManager._assign_objective_designations (in place): home / central (nearest the board centre, first on ties) / expansion. */
export function assignObjectiveDesignations(state: Dict, objectives: Dict[]): void {
  const size = dictOf(get(dictOf(get(state, 'board', {})), 'size', {}));
  const center = vec((Number(get(size, 'width', 44)) / 2.0) * 40, (Number(get(size, 'height', 60)) / 2.0) * 40);
  let centralId: unknown = '';
  let best = Infinity;
  for (const obj of objectives) {
    if (get<unknown>(obj, 'zone', '') !== 'no_mans_land') {
      obj.designation = 'home';
      continue;
    }
    const p = posPx(get(obj, 'position', null)) ?? { x: 0, y: 0 };
    const d = dist(p, center);
    if (d < best) {
      best = d;
      centralId = get(obj, 'id', '');
    }
  }
  for (const obj of objectives) {
    if (get<unknown>(obj, 'zone', '') === 'no_mans_land') obj.designation = get<unknown>(obj, 'id', '') === centralId ? 'central' : 'expansion';
  }
}

/**
 * _setup_objectives_for_deployment as diffs: board.objectives, a fresh control
 * map (every objective 0), and cleared contested / sticky maps. (The OBJ-CACHE
 * invalidation it also does has no TS counterpart.)
 */
export function setupObjectivesChanges(state: Dict, ctx: MissionCtx, deployment = deploymentType(state), layoutObjectives?: readonly unknown[]): { changes: Change[]; objectives: Dict[] } {
  const objectives = buildObjectives(state, deployment, layoutObjectives ?? layoutObjectivesFor(state, ctx), missionData(ctx).deploymentZones);
  const control: { [id: string]: number } = {};
  for (const o of objectives) control[gdStr(o.id)] = 0;
  const changes: Change[] = [
    { op: 'set', path: 'board.objectives', value: objectives },
    { op: 'set', path: mmPath('objective_control_state'), value: control },
    { op: 'set', path: mmPath('objective_contested_state'), value: {} },
    { op: 'set', path: mmPath('sticky_objectives'), value: {} },
  ];
  return { changes, objectives };
}

/** The objective dicts of the state (board.objectives). */
export function stateObjectives(state: Dict): Dict[] {
  return arrOf(get(dictOf(get(state, 'board', {})), 'objectives', [])).map(dictOf);
}

/** MissionManager._get_objective_by_id ({} when absent). */
export function objectiveById(state: Dict, objId: string): Dict {
  for (const o of stateObjectives(state)) if (get(o, 'id', '') === objId) return o;
  return {};
}

/** MissionManager.get_objective_designation. */
export function objectiveDesignation(state: Dict, objId: string): string {
  return get(objectiveById(state, objId), 'designation', '');
}

/** MissionManager.get_objective_ids_by_designation. */
export function objectiveIdsByDesignation(state: Dict, designation: string): unknown[] {
  return stateObjectives(state)
    .filter((o) => get<unknown>(o, 'designation', '') === designation)
    .map((o) => get(o, 'id', ''));
}
