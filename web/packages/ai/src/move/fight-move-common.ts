// Shared pieces of the AI's pile-in and consolidation solvers
// (AIDecisionMaker.gd:21271-21380, :21733, :22374): collision gaps, the 19.03
// attached-unit merge and fold, the fight move cap, model index lookup, angle
// difference, and the ring search both solvers run around a blocked candidate.
//
// Vector2 maths is float32 (@w40k/engine/compat); GDScript scalars stay double.
// A movements dictionary is {str(model index): Vector2} (or "<char_unit_id>:<index>"
// for 19.03 merged characters). It is a plain object, the JSON shape of the
// action payload: JS hoists the index-like keys into numeric order while Godot
// keeps insertion order. Nothing in the AI observes that order (the counts and
// the obstacle lists built from it are order-free); the engine reads the
// payload by key.

import { clampf, dist, gdFormat, isValidInt, maxf, str, toInt, vec, type V } from '@w40k/engine/compat';
import type { AiContext } from '../context.ts';
import { gdFloat, get, isEmpty, truthy, type Dict } from '../gd.ts';
import { getModelPosition } from '../eval/damage.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { BOARD_HEIGHT_PX, BOARD_WIDTH_PX, PIXELS_PER_INCH, positionCollidesWithDeployed, type Obstacle } from '../util.ts';
import { EDITION } from '../eval/melee.ts';
import { checkUnitCoherency, oneGroup } from '@w40k/engine/rules/coherency';
import { fightPorts, type FightAiContext } from '../phases/fight-ports.ts';

export const BASE_MARGIN_PX = AI_CONSTS.BASE_MARGIN_PX.value as number;
export const AI_B2B_GAP_PX = AI_CONSTS.AI_B2B_GAP_PX.value as number;
/** FightPhase base-contact tolerance (0.1"). */
export const BASE_CONTACT_THRESHOLD_PX = 0.1 * PIXELS_PER_INCH;

/** {model index string (or "<char>:<index>"): destination} */
export type Movements = { [key: string]: V };

/** A placed / proposed position entry (obstacle shape). */
export function placedEntry(position: V, model: Dict): Obstacle {
  return {
    position,
    base_mm: get(model, 'base_mm', 32),
    base_type: get(model, 'base_type', 'circular'),
    base_dimensions: get(model, 'base_dimensions', {}),
  };
}

/** candidate.x / .y = clampf(..., BASE_MARGIN_PX, BOARD - BASE_MARGIN_PX) */
export function clampToBoard(p: V): V {
  return vec(clampf(p.x, BASE_MARGIN_PX, BOARD_WIDTH_PX - BASE_MARGIN_PX), clampf(p.y, BASE_MARGIN_PX, BOARD_HEIGHT_PX - BASE_MARGIN_PX));
}

/** _pile_in_position_collides: 2 px gap to friendly + placed models, -1 px to enemy models (base-to-base allowed). */
export function pileInPositionCollides(pos: V, baseMm: number, friendlyObstacles: readonly Obstacle[], enemyObstacles: readonly Obstacle[],
  placedPositions: readonly Obstacle[], baseType: unknown = 'circular', baseDimensions: unknown = {}): boolean {
  if (positionCollidesWithDeployed(pos, baseMm, [...friendlyObstacles, ...placedPositions], 2.0, baseType, baseDimensions)) return true;
  if (positionCollidesWithDeployed(pos, baseMm, enemyObstacles, -1.0, baseType, baseDimensions)) return true;
  return false;
}

/**
 * The ring search both solvers run when the straight-line candidate collides:
 * 4 rings of max(8, ring*6) points at step*ring*0.4 around the candidate; a
 * point must be within the move budget of the start and closer to `closerTo`,
 * is clamped to the board, and is taken when `collides` says it is free.
 * null = none found.
 */
export function ringSearch(candidate: V, start: V, myRadius: number, rangePx: number, closerTo: V, collides: (p: V) => boolean): V | null {
  const step = myRadius * 2.0 + 4.0;
  for (let ring = 1; ring < 5; ring++) {
    const ringRadius = step * ring * 0.4;
    const pointsInRing = Math.max(8, ring * 6);
    for (let pIdx = 0; pIdx < pointsInRing; pIdx++) {
      const angle = (2.0 * Math.PI * pIdx) / pointsInRing;
      let testPos = vec(candidate.x + Math.cos(angle) * ringRadius, candidate.y + Math.sin(angle) * ringRadius);
      if (dist(start, testPos) > rangePx) continue;
      if (dist(testPos, closerTo) >= dist(start, closerTo)) continue;
      testPos = clampToBoard(testPos);
      if (!collides(testPos)) return testPos;
    }
  }
  return null;
}

/** _fight_group_proposed_obstacles: obstacle entries where a group's already-solved models will stand. */
export function fightGroupProposedObstacles(unit: Dict, movements: Movements): Obstacle[] {
  const out: Obstacle[] = [];
  const models = get(unit, 'models', []) as Dict[];
  for (const key of Object.keys(movements)) {
    if (!isValidInt(str(key))) continue;
    const idx = toInt(str(key));
    if (idx < 0 || idx >= models.length) continue;
    out.push(placedEntry(movements[key], models[idx]));
  }
  return out;
}

/**
 * _merge_attached_char_fight_movements: the attached characters move as part of
 * the bodyguard's single move (19.03); their movements join the payload keyed
 * "<char_unit_id>:<index>". `compute(charId, charUnit, extraObstacles)` is the
 * mode's solver (pile_in / consolidate_engagement / consolidate_objective).
 */
export function mergeAttachedCharFightMovements(c: AiContext, snapshot: Dict, unitId: string, movements: Movements,
  compute: (charId: string, charUnit: Dict, extraObstacles: Obstacle[]) => Movements): Movements {
  const units = get(snapshot, 'units', {});
  const unit = get(units, unitId, {}) as Dict;
  const attached = get(get(unit, 'attachment_data', {}), 'attached_characters', []) as unknown[];
  if (attached.length === 0) return movements;
  const extraObstacles = fightGroupProposedObstacles(unit, movements);
  for (const charId of attached) {
    const charUnit = get(units, str(charId), {}) as Dict;
    if (isEmpty(charUnit)) continue;
    const charMovements = compute(str(charId), charUnit, extraObstacles);
    for (const key of Object.keys(charMovements)) movements[`${str(charId)}:${str(key)}`] = charMovements[key];
    extraObstacles.push(...fightGroupProposedObstacles(charUnit, charMovements));
    c.log(gdFormat("AIDecisionMaker: 19.03 attached %s contributes %d model move(s) to %s's move", [str(charId), Object.keys(charMovements).length, unitId]));
  }
  return movements;
}

/** _fold_attached_unit_for_ai: the unit with its attached characters' models appended (group-level gates). */
export function foldAttachedUnitForAi(snapshot: Dict, unitId: string): Dict {
  const units = get(snapshot, 'units', {});
  const unit = get(units, unitId, {}) as Dict;
  const attached = get(get(unit, 'attachment_data', {}), 'attached_characters', []) as unknown[];
  if (attached.length === 0) return unit;
  // Godot deep-copies (duplicate(true)); nothing below writes to the copy, so
  // a new models array over the same model dictionaries is equivalent.
  const folded: Dict = { ...unit };
  const models = Object.hasOwn(folded, 'models') ? [...(folded.models as unknown[])] : [];
  for (const charId of attached) {
    const charUnit = get(units, str(charId), {});
    for (const m of get(charUnit, 'models', []) as unknown[]) models.push(m);
  }
  folded.models = models;
  return folded;
}

/** _fight_move_cap_px: 3" (or base_in) through the Custodes fight_move_cap hook (WP-C46), floored at 0, in px. */
export function fightMoveCapPx(c: FightAiContext, unitId: string, baseIn = 3.0): number {
  if (EDITION < 11 || unitId === '') return baseIn * PIXELS_PER_INCH;
  const cap = fightPorts(c).fightMoveCap(unitId, baseIn);
  return maxf(0.0, cap) * PIXELS_PER_INCH;
}

/** _find_model_index_in_unit: index by model id, else the id read as an index, else -1. */
export function findModelIndexInUnit(unit: Dict, modelId: string): number {
  const models = get(unit, 'models', []) as Dict[];
  for (let i = 0; i < models.length; i++) {
    if (get(models[i], 'id', '') === modelId) return i;
  }
  if (isValidInt(modelId)) {
    const idx = toInt(modelId);
    if (idx >= 0 && idx < models.length) return idx;
  }
  return -1;
}

/** _angle_difference: (a - b + PI) fmod TAU - PI, lifted by TAU when below -PI. */
export function angleDifference(a: number, b: number): number {
  let diff = ((a - b + Math.PI) % (2.0 * Math.PI)) - Math.PI;
  if (diff < -Math.PI) diff += 2.0 * Math.PI;
  return diff;
}

/**
 * The engine's own overlap test for a piling-in / consolidating model (fight/validate.ts validateNoOverlaps): the oriented base
 * shapes against every other alive model on the board (the moving unit's at `ownPos`, where this solve put them so
 * far) and the walls. Godot's solver only rejects a candidate whose average-radius circle hits another's (an oval
 * Deffkopta 42x75 mm is a 46 px circle there, its long axis 59 px), and never looks at walls, so its PILE_IN / CONSOLIDATE
 * can be refused (AI2-OVAL-CONSOLIDATE). Used on top of Godot's check, so the fixed solver only rejects more candidates.
 */
export function exactFightMoveCollides(c: FightAiContext, snapshot: Dict, unitId: string, model: Dict, p: V, ownPos: ReadonlyMap<string, V>): boolean {
  const skips = (u: Dict): boolean => Boolean(c.engine.settings?.disableVehicleCollision) && ((get(get(u, 'meta', {}), 'keywords', []) ?? []) as unknown[]).includes('VEHICLE');
  const units = get(snapshot, 'units', {}) as Dict;
  const mover = (get(units, unitId, {}) ?? {}) as Dict;
  const rot = gdFloat(get(model, 'rotation', 0.0));
  const mid = get(model, 'id', '') as string;
  if (!skips(mover)) {
    for (const [uid, u] of Object.entries(units) as [string, Dict][]) {
      if (uid !== unitId && skips(u)) continue;
      for (const om of (get(u, 'models', []) ?? []) as Dict[]) {
        if (!truthy(get(om, 'alive', true))) continue;
        const oid = get(om, 'id', '') as string;
        if (uid === unitId && oid === mid) continue;
        const op = uid === unitId ? (ownPos.get(oid) ?? getModelPosition(om)) : getModelPosition(om);
        if (op === null) continue;
        if (c.measurement.shapesOverlap(p, model, rot, op, om, gdFloat(get(om, 'rotation', 0.0)))) return true;
      }
    }
  }
  return c.measurement.modelOverlapsAnyWall(model, p, rot, (get(get(mover, 'meta', {}), 'keywords', []) ?? []) as unknown[]);
}

/**
 * The fixed solver's last step for a PILE_IN / CONSOLIDATE (AI2-FIGHT-MOVE-COHERENCY): FightPhase validates the whole
 * (Attached) unit's move: 03.03 coherency over the bodyguard with its characters, no overlaps, still engaged, within
 * range of the selected objective, and so on. Godot's solver never re-checks coherency ("coherency is not re-checked"),
 * so its moves can be refused. While the phase would refuse the action, the newest move of a model out of coherency is
 * taken back (else the newest move of all), and the action is asked again, until the phase accepts it or nothing is
 * left moved. Returns the movements the phase accepts, else the solver's own (the driver's failure path then runs, as
 * in Godot).
 */
export function repairFightMoveCoherency(c: AiContext, snapshot: Dict, unitId: string, action: Dict): Dict {
  const phase = Number(get(get(snapshot, 'meta', {}), 'phase', -1));
  const handler = c.engine.registry.get(phase);
  if (handler === undefined) return action;
  const accepts = (mv: Movements): boolean => (handler.validate(c.engine, snapshot as never, { ...action, movements: mv } as never) as { valid?: boolean }).valid === true;
  const movements = (get(action, 'movements', {}) ?? {}) as Movements;
  if (accepts(movements)) return action;
  const units = get(snapshot, 'units', {}) as Dict;
  const groupIds = [unitId, ...((get(get(get(units, unitId, {}), 'attachment_data', {}), 'attached_characters', []) ?? []) as unknown[]).map(str)];
  const offenders = (mv: Movements): string[] => {
    const models: Dict[] = [];
    for (const gid of groupIds) {
      ((get(get(units, gid, {}), 'models', []) ?? []) as Dict[]).forEach((m, i) => {
        if (!truthy(get(m, 'alive', true)) || get(m, 'position', null) === null) return;
        const key = gid === unitId ? String(i) : `${gid}:${i}`;
        models.push({ ...m, id: key, position: mv[key] ?? get(m, 'position', null) });
      });
    }
    return checkUnitCoherency({ models }, oneGroup(snapshot)).offenders;
  };
  const out: Movements = { ...movements };
  while (Object.keys(out).length > 0) {
    const moved = Object.keys(out);
    const off = offenders(out).filter((k) => Object.hasOwn(out, k));
    const pool = off.length > 0 ? off : moved;
    const back = pool[pool.length - 1];
    delete out[back];
    c.log(`AIDecisionMaker: [AI2-FIGHT-MOVE-COHERENCY] ${unitId} model ${back} holds (the phase would refuse the move)`);
    if (accepts(out)) return { ...action, movements: out };
  }
  return action;
}
