// 12.03 PILE-IN MOVE and 12.08 CONSOLIDATION MOVE read model by model (GODOT DEFECT FIGHT-MOVE-MODELS, CONSOLIDATE-CHOICE;
// Godot reads them for the unit as a whole). Only what is clearly against the published text is refused.

import { attachedUnitModels, attachedUnitTargetId } from '../../rules/attached.ts';
import { alive, distPx, inEngagementRange, ENGAGEMENT_RANGE_INCHES, positioned, unitsOf, withPosition, PX_PER_INCH } from '../../rules/movetypes/common.ts';
import { modelOverlapsAnyWallMemo } from '../../rules/wall-overlap.ts';
import { godotDefect } from '../../engine/defects.ts';
import { keywordsSkipCollision } from '../setup/queries.ts';
import { coercePos, geomModel } from '../setup/placement.ts';
import { modelsOverlap } from '../../geometry/measure.ts';
import { vec } from '../../compat/f32.ts';
import type { V } from '../../compat/f32.ts';
import type { Dict, FightRt } from './runtime.ts';
import { get, gdInt, metaName } from './runtime.ts';
import { resolveFightModel, splitMoveKey } from './helpers.ts';

/** The enemy units (attached characters with their bodyguard, 19.01) with their living models on the table. */
function enemyUnits(rt: FightRt, uid: string): Array<{ id: string; models: Dict[] }> {
  const owner = gdInt(get(rt.unit(uid), 'owner', 0));
  const units = unitsOf(rt.state as Dict);
  const out: Array<{ id: string; models: Dict[] }> = [];
  for (const id of Object.keys(units)) {
    if (gdInt(get(units[id], 'owner', 0)) === owner || attachedUnitTargetId(id, rt.state) !== id) continue;
    const models = (attachedUnitModels(id, rt.state) as Dict[]).filter((m) => alive(m) && positioned(m));
    if (models.length > 0) out.push({ id, models });
  }
  return out;
}

/** Within 2" (03.04). `spare`: between bases that are not round the measure reads up to 0.14" too much, so a refusal leaves that out. */
const engagedWith = (m: Dict, foe: { models: Dict[] }, spare = false): boolean =>
  foe.models.some((e) => inEngagementRange(m, e, spare ? ENGAGEMENT_RANGE_INCHES + (round(m) && round(e) ? 0.01 : 0.15) : ENGAGEMENT_RANGE_INCHES));
const round = (m: Dict): boolean => String(get(m, 'base_type', 'circular')) === 'circular';
/** The model where the payload puts it, as it is turned there. */
function moved(model: Dict, key: string, to: unknown, rotations: Dict): Dict {
  const at = withPosition(model, coercePos(to));
  return Object.hasOwn(rotations, key) ? { ...at, rotation: Number(rotations[key]) } : at;
}
const gapTo = (m: Dict, foe: { models: Dict[] }): number => Math.min(...foe.models.map((e) => distPx(m, e)));

/**
 * May a model not end a fight move here because of a wall? GODOT DEFECT FIGHT-MOVE-WALL: Godot asks whether the unit may
 * move through the terrain, so INFANTRY end their pile-in or consolidation standing in a wall. 13.06.01: "a model cannot
 * end a move such that any part of it is through any enclosed part of that terrain feature", whoever may pass through it.
 */
export function endsInWall(rt: FightRt, model: Dict, pos: V, rotation: number, keywords: readonly unknown[]): boolean {
  if (godotDefect(rt.ctx, 'FIGHT-MOVE-WALL')) return modelOverlapsAnyWallMemo(rt.ctx, rt.state, model, pos, rotation, keywords); // GODOT DEFECT FIGHT-MOVE-WALL
  return !keywordsSkipCollision(rt.ctx, keywords) && modelOverlapsAnyWallMemo(rt.ctx, rt.state, model, pos, rotation, []);
}

/** 12.03 / 12.08 (errata) AFTER MOVING: "Each model that started this move engaged with an enemy unit must still be engaged with that enemy unit." */
export function stillEngaged(rt: FightRt, uid: string, movements: Dict, rotations: Dict, rule: string): string[] {
  const foes = enemyUnits(rt, uid);
  const out: string[] = [];
  for (const key of Object.keys(movements)) {
    const route = splitMoveKey(uid, key);
    const before = resolveFightModel(rt, route.unit_id, route.model_key);
    const after = moved(before, key, movements[key], rotations);
    for (const foe of foes) {
      if (engagedWith(before, foe) && !engagedWith(after, foe, true)) out.push(`Model ${key} started engaged with ${metaName(rt.unit(foe.id), foe.id)} and must still be engaged with it (${rule})`);
    }
  }
  return out;
}

/** Turns tried around the straight line at an enemy model. */
const TURNS = [0, 25, -25, 50, -50].map((d) => (d * Math.PI) / 180);
/** Equally close, for a model: the player says which target is the closest (01.04.02). */
const SAME_PX = 0.15 * PX_PER_INCH;

/**
 * "Each model that is moved must end its move closer to the closest pile-in target, and engaged with it if possible." Refused only
 * when the model ends engaged with none of the targets although the same move of the unit with this one model at a spot
 * found here is legal too (`legal`), on a straight way that touches no enemy and no wall.
 */
export function engagedIfPossible(rt: FightRt, uid: string, movements: Dict, rotations: Dict, rule: string, targets: readonly string[],
  capOf: (unitId: string, model: Dict, key: string) => number, legal: (movements: Dict, key: string) => boolean): string[] {
  const enemies = enemyUnits(rt, uid);
  const heads = new Set(targets.map((t) => attachedUnitTargetId(t, rt.state)));
  const foes = enemies.filter((e) => heads.has(e.id));
  const every = enemies.flatMap((e) => e.models);
  const out: string[] = [];
  for (const key of Object.keys(movements)) {
    const route = splitMoveKey(uid, key);
    const model = resolveFightModel(rt, route.unit_id, route.model_key);
    const start = coercePos(get(model, 'position', {}));
    const end = coercePos(movements[key]);
    if (Math.hypot(end.x - start.x, end.y - start.y) <= 0.01 * PX_PER_INCH) continue;
    const after = moved(model, key, end, rotations);
    if (foes.length === 0 || foes.some((f) => engagedWith(after, f, true))) continue;
    const nearest = (m: Dict): Array<{ id: string; models: Dict[] }> => {
      const gaps = foes.map((f) => gapTo(m, f));
      const least = Math.min(...gaps);
      return foes.filter((_, i) => gaps[i] <= least + SAME_PX);
    };
    const closest = nearest(model);
    // two targets equally close, or another one closest at the end: the text leaves room, so no refusal
    if (closest.length !== 1 || nearest(after).every((f) => f !== closest[0])) continue;
    const cap = capOf(route.unit_id, model, key) * PX_PER_INCH;
    const keywords = (get(get(rt.unit(route.unit_id), 'meta', {}), 'keywords', []) ?? []) as unknown[];
    const clear = (x: number, y: number): boolean => {
      const at = geomModel(after, vec(x, y));
      return !every.some((e) => modelsOverlap(at, geomModel(e, coercePos(get(e, 'position', {}))))) && !endsInWall(rt, after, vec(x, y), Number(get(after, 'rotation', 0)), keywords);
    };
    const possible = (): boolean => {
      for (const e of [...closest[0].models].sort((a, b) => distPx(model, a) - distPx(model, b)).slice(0, 4)) {
        if (distPx(model, e) > cap + 2 * PX_PER_INCH) break;
        const to = coercePos(get(e, 'position', {}));
        const aim = Math.atan2(to.y - start.y, to.x - start.x);
        for (const turn of TURNS) {
          for (let d = 0.25 * PX_PER_INCH; d <= cap - 1; d += 0.25 * PX_PER_INCH) {
            const x = start.x + Math.cos(aim + turn) * d;
            const y = start.y + Math.sin(aim + turn) * d;
            if (!clear(x, y)) break;
            if (!closest[0].models.some((m) => inEngagementRange(withPosition(after, vec(x, y)), m, 1.95))) continue;
            if (legal({ ...movements, [key]: { x, y } }, key)) return true;
          }
        }
      }
      return false;
    };
    if (possible()) out.push(`Model ${key} must end engaged with ${metaName(rt.unit(closest[0].id), closest[0].id)}, its closest target: it can get within 2" of it (${rule})`);
  }
  return out;
}

/**
 * The target choices a move may have been made for, likeliest first: the sender's own (`chosen_targets`), else all of them,
 * then every smaller choice.
 */
export function selections(rt: FightRt, candidates: readonly string[], action: Dict): string[][] {
  const head = (id: string): string => attachedUnitTargetId(id, rt.state);
  const asked = ((get(action, 'chosen_targets', []) ?? []) as unknown[]).map((t) => head(String(t)));
  const own = candidates.filter((c) => asked.includes(head(c)));
  if (own.length > 0) return [own];
  const heads = [...new Set(candidates.map(head))];
  const choices: string[][] = [[...candidates]];
  if (heads.length > 6) return [...choices, ...heads.map((h) => candidates.filter((c) => head(c) === h))];
  const masks = Array.from({ length: 2 ** heads.length - 2 }, (_, i) => i + 1);
  const size = (m: number): number => heads.filter((_, i) => (m >> i) & 1).length;
  for (const m of masks.sort((a, b) => size(b) - size(a))) choices.push(candidates.filter((c) => (m >> heads.indexOf(head(c))) & 1));
  return choices;
}
