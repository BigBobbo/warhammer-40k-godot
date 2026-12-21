// Deployment-zone geometry. Spec §4.10. Zone data (40k/deployment_zones/*.json, inches)
// is passed in; nothing here reads files.

import { isPointInPolygonPx } from './godot2d.ts';
import type { GeomModel } from './bases.ts';
import { dist, polyToPx, toPx } from './f32.ts';
import type { Point } from './f32.ts';
import { minEdgeDistancePx, whollyWithinPx } from './polygon.ts';
import type { GeomLog } from './polygon.ts';
import type { Edition } from './measure.ts';

export interface DeploymentZone {
  player: number;
  /** inches */
  poly: Point[];
}

/** Infiltrators / reserves stand-off: "more than" 8" (11e 24.20 / 20.04), 9" in 10e. */
export function standOffInches(edition: Edition = 11): number {
  return edition >= 11 ? 8.0 : 9.0;
}

/** DeploymentPhase._validate_model_position zone part: the base (at `pos`, `rotation`) wholly within the zone. */
export function whollyWithinZone(pos: Point, m: GeomModel, rotation: number, zone: DeploymentZone, log?: GeomLog): boolean {
  return whollyWithinPx(toPx(pos), m, rotation, polyToPx(zone.poly), log);
}

/** Circle-approximation base radius in inches as DeploymentPhase computes it ((base_mm / 2) / 25.4, no truncation). */
function deployRadiusIn(m: GeomModel): number {
  return ((m.base_mm ?? 32) / 2.0) / 25.4;
}

/**
 * DeploymentPhase._validate_infiltrators_position, zone part: edge distance (inches)
 * from the base circle to the enemy zone outline, or null when the centre is inside it.
 */
export function infiltratorZoneEdgeDistance(pos: Point, m: GeomModel, enemyZone: DeploymentZone): number | null {
  const poly = polyToPx(enemyZone.poly);
  const p = toPx(pos);
  if (poly.length === 0) return Infinity;
  if (isPointInPolygonPx(p, poly)) return null;
  return minEdgeDistancePx(p, poly) / 40 - deployRadiusIn(m);
}

/** Infiltrators zone rule: legal when outside the enemy zone and not closer than the stand-off. */
export function infiltratorClearOfZone(pos: Point, m: GeomModel, enemyZone: DeploymentZone, edition: Edition = 11): boolean {
  const d = infiltratorZoneEdgeDistance(pos, m, enemyZone);
  return d !== null && !(d < standOffInches(edition));
}

/** Infiltrators enemy-model rule (circle approximation): centre distance minus both base_mm radii, inches. */
export function infiltratorModelEdgeDistance(pos: Point, m: GeomModel, enemy: GeomModel): number {
  const e = enemy.position ?? { x: 0, y: 0 };
  return dist(toPx(pos), toPx(e)) / 40 - deployRadiusIn(m) - deployRadiusIn(enemy);
}

export function infiltratorClearOfModels(pos: Point, m: GeomModel, enemies: readonly GeomModel[], edition: Edition = 11): boolean {
  const min = standOffInches(edition);
  return enemies.every((e) => !(infiltratorModelEdgeDistance(pos, m, e) < min));
}
