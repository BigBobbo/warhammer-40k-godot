// Engine geometry — Godot-parity board geometry (spec: .llm/geometry-port-spec.md).
// (Not yet listed in packages/engine/package.json "exports"; import this file directly.)
// Public API: positions / polygons / distances in INCHES ({x, y}), rotations in radians,
// base sizes in mm. Terrain, zones and objectives are passed in as data. Internally every
// kernel works in Godot px with float32 Vector2 emulation so verdicts match Godot exactly
// (test/geometry-parity.test.ts). The …Px kernels are exported from the per-area modules.

export { PX_PER_INCH, MM_PER_INCH, TAU, toPx, toIn } from './f32.ts';
export type { Point, V } from './f32.ts';

export { segmentIntersection, pointInPolygon, segmentCircleT, segmentIntersectsSegmentPx, isPointInPolygonPx } from './godot2d.ts';
export { segmentTruthyHitsPolygonEdgePx, segmentMissesPolygonPx, polygonBoundsPx, preparePolygonPx, isPointInPreparedPolygonPx, type PolygonBounds, type PreparedPolygon } from './godot2d.ts';

export {
  inchesToPx,
  pxToInches,
  mmToPx,
  pxToMm,
  mmToIn,
  baseRadiusPx,
  baseRadiusIn,
  makeShape,
  shapesOverlapPx,
} from './bases.ts';
export type { GeomModel, Shape, BaseType } from './bases.ts';

export {
  DISTANCE_TOLERANCE_INCHES,
  DEFAULT_BOARD,
  ENGAGEMENT_RANGE_VERTICAL_INCHES,
  BARRICADE_ENGAGEMENT_RANGE_INCHES,
  engagementRangeInches,
  distance,
  distanceSquaredPx,
  polylineLength,
  baseShape,
  baseBounds,
  baseExtentIn,
  shapeContains,
  closestEdgePoint,
  edgePoint,
  edgeToPointDistance,
  modelDistance,
  verticalDistance,
  isWithinCoherency,
  inEngagementRange,
  modelsOverlap,
  overlapsAny,
  nearestFreeSpot,
  overlapsWall,
  outsideBoard,
} from './measure.ts';
export type { Board, Edition, Wall } from './measure.ts';

export {
  pointSegmentDistance,
  circleWhollyInPolygon,
  whollyWithin,
  baseOverlapsPolygon,
  baseWithinOfPolygon,
} from './polygon.ts';
export type { GeomLog } from './polygon.ts';

export { unitCoherency, COHERENCY_DISTANCE_INCHES, COHERENCY_VERTICAL_INCHES, COHERENCY_ENVELOPE_INCHES } from './coherency.ts';
export type { CoherencyResult } from './coherency.ts';

export {
  CATEGORY_EXPOSED,
  CATEGORY_LIGHT,
  CATEGORY_DENSE,
  DIFFICULT_GROUND_PENALTY_INCHES,
  categoryOf,
  coverTypeOf,
  heightInchesOf,
  legacyHeightInches,
  hasTrait,
  isTerrainObscuring,
  buildAreaGroupMap,
  circleOverlapsPolygon,
  piecesModelWithin,
  visibilityExclusionsFor,
  areaAt,
  lineIntersectsTerrain,
  featuresCrossing,
  isBarricadeBetween,
  engagementRangeForPositions,
  effectiveEngagementRange,
  sightPoints11e,
  visibilityLines11e,
  modelVisible11e,
  modelFullyVisible11e,
  unitFullyVisible11e,
  obscuredByDense11e,
  isObscuredBetween,
  canMoveThrough11e,
  solidEndpointBlocker11e,
  overlapsAnyWall,
  movementTerrainPenalty,
  chargeTerrainPenalty,
  terrainCrossingDistance,
  unitHasCover11e,
  prepPieces,
  registerStableTerrain,
} from './terrain.ts';
export type { TerrainPiece, TerrainCategory, VisibilityExclusions, GeomUnit, CollisionSettings, CoverHooks, PxPiece } from './terrain.ts';

export {
  losShape,
  sampleDensity,
  losSamplePoints,
  buildPairContext,
  segmentTouchesPolygon,
  lineOfSight11e,
  checkVisibility,
} from './los.ts';
export type { PairContext11e, LineResult, VisibilityResult } from './los.ts';

export {
  OBJECTIVE_CONTROL_RADIUS_INCHES,
  OBJECTIVE_MARKER_RADIUS_INCHES,
  objectiveHostAreas,
  inObjectiveRange,
  withinOfObjective,
  distanceToObjective,
  gapToObjectiveRange,
  distanceToObjectivePxOf,
  gapToObjectiveRangePx,
} from './objectives.ts';
export type { Objective } from './objectives.ts';

export {
  standOffInches,
  whollyWithinZone,
  infiltratorZoneEdgeDistance,
  infiltratorClearOfZone,
  infiltratorModelEdgeDistance,
  infiltratorClearOfModels,
} from './deployment.ts';
export type { DeploymentZone } from './deployment.ts';
