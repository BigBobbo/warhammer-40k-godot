// The calc's own table geometry for the engine (one-board decisions D1 / D2, .llm/one-board-plan.md "S3 finding"):
// the official Event Companion layouts the calc draws (@w40k/data/terrain-11e: v1.2-measured polygons, the v1.4
// layouts) as the engine's TerrainLayouts / DeploymentZones, so a game or a what-if started from the calc plays on the
// table the player set up, not on Godot's older 40k/terrain_layouts (.llm/terrain-ec-vs-godot.md).
//
// The engine reads layouts through the same Godot file format as 40k/terrain_layouts/*.json and
// 40k/deployment_zones/*.json; terrainLayoutFiles / deploymentZoneFiles write terrain-11e in that format (the inverse
// of server/tools/gen-calc-terrain.mjs's piece mapping: cls -> piece_class, cat -> category, h -> height_inches,
// parent -> parent_area_id, link -> link_group; every Godot piece is type 'ruins'; an area hosting an objective is
// is_objective with the objective's role).

import { LAYOUTS, DEPLOYMENTS } from '@w40k/data/terrain-11e';
import { TerrainLayouts, DeploymentZones } from '@w40k/engine/data';
import { calcTableToState, calcBoardView } from '@w40k/board/calc';
import { setupObjectivesChanges } from '@w40k/engine/missions';

/** Where the geometry came from (state board.layout_source; the engine's own is 'godot-terrain_layouts'). */
export const CALC_LAYOUT_SOURCE = 'calc-terrain-11e';

const centroid = (poly) => {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [x0, y0] = poly[j], [x1, y1] = poly[i], f = x0 * y1 - x1 * y0;
    a += f; cx += (x0 + x1) * f; cy += (y0 + y1) * f;
  }
  if (Math.abs(a) < 1e-9) return [poly.reduce((s, p) => s + p[0], 0) / poly.length, poly.reduce((s, p) => s + p[1], 0) / poly.length];
  return [cx / (3 * a), cy / (3 * a)];
};

/** One calc layout as a 40k/terrain_layouts/<id>.json file. */
export function layoutFile(l) {
  const hostRole = new Map();
  for (const o of l.objectives) for (const h of o.host ?? []) if (!hostRole.has(h)) hostRole.set(h, o.role);
  const pieces = l.pieces.map((p) => {
    const g = {
      id: p.id,
      type: 'ruins',
      piece_class: p.cls,
      polygon: p.poly.map(([x, y]) => [x, y]),
      position: centroid(p.poly),
      height: p.height ?? 'tall',
      ...(p.h != null ? { height_inches: p.h } : {}),
      ...(p.cat ? { category: p.cat } : {}),
      rotation: 0,
      traits: [...(p.traits ?? [])],
      floor: 0,
      walls: [],
    };
    if (p.parent) g.parent_area_id = p.parent;
    if (p.link) g.link_group = p.link;
    if (p.cls === 'area' && hostRole.has(p.id)) { g.is_objective = true; g.objective_role = hostRole.get(p.id); }
    return g;
  });
  return {
    id: l.id,
    name: l.id,
    description: 'Combat Calc layout (official Event Companion geometry, @w40k/data/terrain-11e)',
    source: CALC_LAYOUT_SOURCE,
    mission_matchup_id: l.matchup,
    variant: l.variant,
    recommended_deployments: [l.deployment],
    objectives: l.objectives.map((o) => ({ id: o.id, position: [o.x, o.y], radius_mm: 40, zone: o.zone, designation: o.role, source_pieces: [...(o.host ?? [])] })),
    pieces,
  };
}

/** Every calc layout as the engine's TerrainLayoutFiles ({ index, layouts }). */
export function terrainLayoutFiles(layouts = LAYOUTS) {
  return {
    index: { layouts: layouts.map((l) => ({ id: l.id, name: l.id, mission_matchup_id: l.matchup, variant: l.variant, recommended_deployments: [l.deployment], piece_count: l.pieces.length })) },
    layouts: Object.fromEntries(layouts.map((l) => [l.id, layoutFile(l)])),
  };
}

/** Every calc deployment as the engine's DeploymentZoneFiles (zones / territories in {x, y} inches). */
export function deploymentZoneFiles(deployments = DEPLOYMENTS) {
  const poly = (p) => p.map(([x, y]) => ({ x, y }));
  return Object.fromEntries(Object.entries(deployments).map(([id, d]) => [id, {
    id,
    name: d.name ?? id,
    zones: (d.zones ?? []).map((z) => ({ player: z.player, poly: poly(z.poly) })),
    ...(d.territories ? { territories: d.territories.map((z) => ({ player: z.player, poly: poly(z.poly) })) } : {}),
  }]));
}

let cached = null;
/** The calc's geometry as engine data: { terrainLayouts, deploymentZones } (ctx.data tables; CalcTableDeps layouts / zones). */
export function calcEngineGeometry() {
  cached ??= { terrainLayouts: new TerrainLayouts(terrainLayoutFiles()), deploymentZones: new DeploymentZones(deploymentZoneFiles()) };
  return cached;
}

/** CalcTableDeps for calcTableToState / calcBoardView: the calc's own zones and layouts. */
export function calcTableDeps(gameId) {
  const g = calcEngineGeometry();
  return { zones: g.deploymentZones, layouts: g.terrainLayouts, ...(gameId ? { gameId } : {}) };
}

/**
 * A live table as an engine state on the calc's table: its terrain (calcTableToState with the calc's layouts) and its
 * objectives placed now (MissionManager's setup over the calc's layout objectives), so whatever engine data the
 * playing context loads, the game keeps the calc's objectives (the engine sets objectives up only when the board has
 * none). Returns { state, warnings, unitIds }.
 */
export function calcEngineState(table, gameId) {
  const r = calcTableToState(table, calcTableDeps(gameId));
  const g = calcEngineGeometry();
  r.state.board.layout_source = CALC_LAYOUT_SOURCE;
  const { changes } = setupObjectivesChanges(r.state, { data: g }, table.deployment);
  for (const c of changes) {
    const keys = c.path.split('.');
    let o = r.state;
    for (const k of keys.slice(0, -1)) o = o[k] ??= {};
    o[keys.at(-1)] = c.value;
  }
  return r;
}

/** The calc layout's map as the shared board draws it (zones, terrain, objectives; no units): BoardView in board px. */
export function calcMapView(layoutId, deployment) {
  const l = LAYOUTS.find((x) => x.id === layoutId);
  if (!l) throw new Error(`calcMapView: no layout ${layoutId}`);
  const side = (player) => ({ player, army: { units: {} }, units: [] });
  return calcBoardView({ layout: l.id, deployment: deployment ?? l.deployment, round: 1, active: 'A', tokens: {}, sides: { A: side(1), B: side(2) } }, calcTableDeps()).view;
}
