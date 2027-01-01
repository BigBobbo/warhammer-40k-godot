// Reactive moves (11e; checklist 2.7): scripts/rules/ReactiveMove11e.gd (514).
// Moves a rule grants outside the Movement phase's own flow — kind "normal"
// (09.05 with a stated maximum, optionally ending within range of an
// objective: GRAB IT) and kind "surge" (21.02: GOADED INTO ACTION). validate()
// is the single judge of staged and engine placements; solve() the
// auto-placement. Generic: the codex rules that grant these moves (Phase 3)
// call in.
//
// Positions are keyed "<unit_id>:<model_index>" -> float32 Vector2 (px), in
// insertion order (Godot Dictionary order), and cover the unit and its
// attached characters. All vector maths is float32 as Godot's Vector2;
// Vector2.rotated is real_t (float32) trig: sinf/cosf of the float32 angle,
// emulated as fround(Math.sin(fround(a))).
//
// Godot reads Measurement / RulesEngine / MissionManager / GameState as nodes
// that may be absent (headless); in the game (and every oracle) they exist,
// which is the only branch ported. MissionManager measures against
// TerrainManager's features (env.state), GRAB IT's objectives come from
// GameState (env.state.board.objectives).

import { gdFormat, str } from '../compat/format.ts';
import { add, dist, f, mulS, normalized, sub, vec } from '../compat/f32.ts';
import type { V } from '../compat/f32.ts';
import { truthy } from '../core/queries.ts';
import type { Change } from '../core/diff.ts';
import { baseRadiusPx, shapesOverlapPx } from '../geometry/bases.ts';
import { modelGapToObjectiveRangePx, modelInObjectiveRange } from '../missions/objectiveRange.ts';
import { stateTerrainPieces } from '../missions/util.ts';
import { modelOutsideBoard, modelOverlapsAnyWall } from '../phases/setup/placement.ts';
import { godotDefect } from '../engine/defects.ts';
import { attachedUnitModels, attachedUnitTargetId } from './attached.ts';
import { checkUnitCoherency, oneGroup } from './coherency.ts';
import { pxModelFromState } from './state-geometry.ts';
import { getMoveType } from './movetypes/registry.ts';
import { surgeTarget as templateSurgeTarget } from './movetypes/arrival-moves.ts';
import { get, has, unitsOf, ENGAGEMENT_RANGE_INCHES, PX_PER_INCH } from './movetypes/common.ts';
import type { Dict, MoveEnv } from './movetypes/common.ts';
import { godotSortCustom } from '../compat/sort.ts';
import { modelDistancePxPrepared as modelDistancePx } from '../geometry/measure.ts';
import { cannotBeMoved } from './immobile.ts';

/** ReactiveMove11e.B2B_GAP_PX: a hair between bases so the strict overlap check accepts base contact. */
export const B2B_GAP_PX = 1.0;
/** ReactiveMove11e.STEP_IN: solver step (inches). */
export const STEP_IN = 0.25;

export type Positions = { [key: string]: V };

export interface ReactiveOpts {
  end_condition?: string;
  surge_target?: string;
  /** positions the solver reached (surge "as close as possible") */
  reference?: Positions;
}

export interface ReactiveValidation {
  ok: boolean;
  violations: string[];
}

/** ReactiveMove11e._pos: Vector2 / {x, y} -> float32 vector; anything else -> null (Godot's Vector2.INF). */
function pos(m: Dict): V | null {
  const p = get(m, 'position', null);
  if (p === null || typeof p !== 'object') return null;
  return vec(Number(get(p, 'x', 0.0)), Number(get(p, 'y', 0.0)));
}

/** ReactiveMove11e._radius_px: Measurement.base_radius_px(int(base_mm)). */
function radiusPx(m: Dict): number {
  return baseRadiusPx(Math.trunc(Number(get(m, 'base_mm', 32))));
}

/** Vector2.rotated(by): real_t (float32) sine / cosine and products. */
export function rotatedF32(v: V, by: number): V {
  const a = f(by);
  const s = f(Math.sin(a));
  const c = f(Math.cos(a));
  return { x: f(f(v.x * c) - f(v.y * s)), y: f(f(v.x * s) + f(v.y * c)) };
}

const isZero = (v: V): boolean => v.x === 0 && v.y === 0;

/** ReactiveMove11e._split_key: "<unit_id>:<index>" at the LAST colon. */
export function splitKey(key: string): [string, number] {
  const idx = key.lastIndexOf(':');
  return [key.substring(0, idx), Math.trunc(Number(key.substring(idx + 1)))];
}

/** ReactiveMove11e.group_ids: the head (by attached_to), its attached characters, then unit_id if not yet listed. */
export function groupIds(unitId: string, board: Dict): string[] {
  const units = unitsOf(board);
  let head = unitId;
  const at = get(get(units, unitId, {}), 'attached_to', null);
  if (at !== null && str(at) !== '' && has(units, str(at))) head = str(at);
  const out = [head];
  for (const cid of (get(get(get(units, head, {}), 'attachment_data', {}), 'attached_characters', []) ?? []) as unknown[]) {
    if (has(units, str(cid)) && !out.includes(str(cid))) out.push(str(cid));
  }
  if (!out.includes(unitId)) out.push(unitId);
  return out;
}

/** ReactiveMove11e.current_positions: every alive, positioned model of the group. */
export function currentPositions(unitId: string, board: Dict): Positions {
  const out: Positions = {};
  const units = unitsOf(board);
  for (const gid of groupIds(unitId, board)) {
    const models = (get(get(units, gid, {}), 'models', []) ?? []) as Dict[];
    for (let i = 0; i < models.length; i++) {
      if (!truthy(get(models[i], 'alive', true))) continue;
      const p = pos(models[i]);
      if (p === null) continue;
      out[`${gid}:${i}`] = p;
    }
  }
  return out;
}

/** ReactiveMove11e.folded_group: every model of the group folded into one unit dict (19.03 coherency). */
export function foldedGroup(board: Dict, unitId: string): Dict {
  const units = unitsOf(board);
  const ids = groupIds(unitId, board);
  const folded: Dict = { ...((get(units, ids[0], {}) ?? {}) as Dict) };
  const models: Dict[] = [];
  for (const gid of ids) models.push(...((get(get(units, gid, {}), 'models', []) ?? []) as Dict[]));
  folded.models = models;
  return folded;
}

/** ReactiveMove11e.group_coherent */
export function groupCoherent(unitId: string, board: Dict): boolean {
  return checkUnitCoherency(foldedGroup(board, unitId), oneGroup(board)).coherent;
}

/** ReactiveMove11e.model_label: "<display name> model <n>". */
export function modelLabel(key: string, board: Dict): string {
  const [uid, idx] = splitKey(key);
  const u = get(unitsOf(board), uid, {});
  const meta = u !== null && typeof u === 'object' ? get(u, 'meta', {}) : {};
  const name = str(get(meta, 'display_name', get(meta, 'name', uid)));
  return `${name} model ${idx + 1}`;
}

/** ReactiveMove11e.board_with_positions: shallow board, the group's units deep-copied, positions written as {x, y}. */
export function boardWithPositions(board: Dict, unitId: string, positions: Positions): Dict {
  const units: Dict = { ...unitsOf(board) };
  for (const gid of groupIds(unitId, board)) if (has(units, gid)) units[gid] = structuredClone(units[gid]);
  for (const key of Object.keys(positions)) {
    const [uid, idx] = splitKey(key);
    const u = get(units, uid, null);
    if (u === null) continue;
    const models = (get(u, 'models', []) ?? []) as Dict[];
    if (idx >= 0 && idx < models.length) {
      const p = positions[key];
      models[idx].position = { x: p.x, y: p.y };
    }
  }
  return { ...board, units };
}

/** ReactiveMove11e.position_diffs */
export function positionDiffs(positions: Positions): Change[] {
  return Object.keys(positions).map((key) => {
    const [uid, idx] = splitKey(key);
    const p = positions[key];
    return { op: 'set', path: `units.${uid}.models.${idx}.position`, value: { x: p.x, y: p.y } };
  });
}

/** ReactiveMove11e.surge_target: the SurgeMove template's closest enemy (Attached-unit head). */
export function surgeTarget(unitId: string, board: Dict): string {
  return templateSurgeTarget(unitId, board);
}

/** ReactiveMove11e.target_models: every model of the target's Attached unit. */
export function targetModels(targetId: string, board: Dict): Dict[] {
  return attachedUnitModels(attachedUnitTargetId(targetId, board), board);
}

/** ReactiveMove11e.model_to_unit_inches: edge to edge to the target's closest alive, positioned model (INF: none). */
export function modelToUnitInches(m: Dict, targetId: string, board: Dict): number {
  let best = Infinity;
  const pm = pxModelFromState(m);
  for (const tm of targetModels(targetId, board)) {
    if (!truthy(get(tm, 'alive', true)) || pos(tm) === null) continue;
    const pt = pxModelFromState(tm);
    best = Math.min(best, modelDistancePx(pm, pt) / PX_PER_INCH);
  }
  return best;
}


const overlap = (a: Dict, b: Dict): boolean => {
  const pa = pxModelFromState(a);
  const pb = pxModelFromState(b);
  return shapesOverlapPx(pa.shape, pa.pos, pa.rot, pb.shape, pb.pos, pb.rot);
};

/** ReactiveMove11e.group_within_objective_range: any alive model of the group within range of an objective. */
export function groupWithinObjectiveRange(env: MoveEnv, board: Dict, unitId: string): boolean {
  let objectives = (get(get(board, 'board', {}), 'objectives', []) ?? []) as Dict[];
  if (objectives.length === 0) objectives = (get(get(env.state, 'board', {}), 'objectives', []) ?? []) as Dict[];
  const features = stateTerrainPieces(env.state);
  const units = unitsOf(board);
  for (const gid of groupIds(unitId, board)) {
    for (const m of (get(get(units, gid, {}), 'models', []) ?? []) as Dict[]) {
      if (!truthy(get(m, 'alive', true)) || pos(m) === null) continue;
      for (const obj of objectives) if (modelInObjectiveRange(m, obj, features)) return true;
    }
  }
  return false;
}

/** ReactiveMove11e.validate(kind, unit_id, origin, proposed, max_inches, opts, board). */
export function validateReactiveMove(env: MoveEnv, kind: string, unitId: string, origin: Positions, proposed: Positions, maxInches: number, opts: ReactiveOpts, board: Dict): ReactiveValidation {
  const violations: string[] = [];
  const tolPx = 0.05 * PX_PER_INCH;
  const maxPx = maxInches * PX_PER_INCH;
  const hypo = boardWithPositions(board, unitId, proposed);
  const units = unitsOf(hypo);
  const group = groupIds(unitId, board);
  const others: Dict[] = [];
  for (const oid of Object.keys(units)) {
    if (group.includes(oid)) continue;
    const ou = units[oid];
    if (get(ou, 'embarked_in', null) !== null) continue;
    for (const om of (get(ou, 'models', []) ?? []) as Dict[]) if (truthy(get(om, 'alive', true)) && pos(om) !== null) others.push(om);
  }
  const moved: Dict[] = [];
  for (const key of Object.keys(proposed)) {
    const [uid, idx] = splitKey(key);
    const u = (get(units, uid, {}) ?? {}) as Dict;
    const models = (get(u, 'models', []) ?? []) as Dict[];
    if (idx < 0 || idx >= models.length) {
      violations.push(`unknown model ${key}`);
      continue;
    }
    const m = models[idx];
    const start = has(origin, key) ? origin[key] : pos(m)!;
    const dest = pos(m)!;
    const movedPx = dist(start, dest);
    if (movedPx > maxPx + tolPx) violations.push(gdFormat('%s moved %.1f" (max %.1f")', [modelLabel(key, board), movedPx / PX_PER_INCH, maxInches]));
    if (movedPx > 0.01) {
      if (modelOutsideBoard(dest, m, board)) violations.push(`${modelLabel(key, board)} would leave the battlefield`);
      // GODOT DEFECT RULE-MOVE-END (copied): INFANTRY and the like may move through walls, so Godot lets them end in one. 13.06.01: no model may.
      const kw = godotDefect(env.ctx, 'RULE-MOVE-END') ? ((get(get(u, 'meta', {}), 'keywords', []) ?? []) as unknown[]) : [];
      if (modelOverlapsAnyWall(env.ctx, env.state as never, m, dest, Number(get(m, 'rotation', 0.0)), kw)) violations.push(`${modelLabel(key, board)} would end inside impassable terrain`);
    }
    moved.push(m);
  }
  for (let i = 0; i < moved.length; i++) {
    for (const om of others) {
      if (overlap(moved[i], om)) {
        violations.push("a model would overlap another unit's model");
        break;
      }
    }
    for (let j = i + 1; j < moved.length; j++) {
      if (overlap(moved[i], moved[j])) {
        violations.push('two models of the unit would overlap');
        break;
      }
    }
  }
  if (violations.length > 0) return { ok: false, violations };
  if (!checkUnitCoherency(foldedGroup(hypo, unitId), oneGroup(board)).coherent) violations.push('the unit would not be in coherency');
  if (kind === 'normal') {
    for (const gid of group) {
      if (env.eng.isUnitEngaged(gid, hypo)) {
        violations.push('a normal move must end unengaged');
        break;
      }
    }
    if (str(opts.end_condition ?? '') === 'within_objective_range' && !groupWithinObjectiveRange(env, hypo, unitId)) violations.push('the move must end within range of an objective');
  } else if (kind === 'surge') {
    const target = str(opts.surge_target ?? '');
    const tmpl = getMoveType('surge')!;
    // Godot breaks after the FIRST component (the head): the others are not checked.
    if (group.length > 0) {
      const after = tmpl.afterMovingConditions(env, group[0], hypo, { surge_target: target });
      if (!after.ok) for (const v of after.violations) if (!str(v).includes('coherency')) violations.push(str(v));
    }
    const reference = opts.reference ?? {};
    if (target !== '' && Object.keys(reference).length > 0) {
      const refBoard = boardWithPositions(board, unitId, reference);
      const er = ENGAGEMENT_RANGE_INCHES;
      for (const key of Object.keys(proposed)) {
        if (!has(reference, key)) continue;
        const [uid, idx] = splitKey(key);
        const pm = (get(get(units, uid, {}), 'models', []) as Dict[])[idx];
        const rm = (get(get(unitsOf(refBoard), uid, {}), 'models', []) as Dict[])[idx];
        const dProp = modelToUnitInches(pm, target, hypo);
        const dRef = modelToUnitInches(rm, target, refBoard);
        if (dProp <= er + 0.05) continue;
        if (dProp > dRef + 0.5) {
          violations.push(`${modelLabel(key, board)} must end engaged with (or as close as possible to) the surge target`);
          break;
        }
      }
    }
  }
  return { ok: violations.length === 0, violations };
}

/** ReactiveMove11e.solve: proposed positions that validate, or {} (the unit does not move). */
export function solveReactiveMove(env: MoveEnv, kind: string, unitId: string, origin: Positions, maxInches: number, opts: ReactiveOpts, board: Dict): Positions {
  if (cannotBeMoved(env.ctx, unitsOf(board)[unitId])) return { ...origin };
  if (kind === 'surge') return solveSurge(env, unitId, origin, maxInches, opts, board);
  return solveNormalToObjective(env, unitId, origin, maxInches, opts, board);
}

function translated(origin: Positions, v: V): Positions {
  const out: Positions = {};
  for (const key of Object.keys(origin)) out[key] = add(origin[key], v);
  return out;
}

const modelAtKey = (units: Dict, key: string): Dict => {
  const [uid, idx] = splitKey(key);
  return ((get(get(units, uid, {}), 'models', []) ?? []) as Dict[])[idx];
};

/** ReactiveMove11e._solve_normal_to_objective (GRAB IT): translate the formation toward the nearest reachable objective. */
function solveNormalToObjective(env: MoveEnv, unitId: string, origin: Positions, maxInches: number, opts: ReactiveOpts, board: Dict): Positions {
  if (groupWithinObjectiveRange(env, board, unitId)) return { ...origin };
  const objectives = (get(get(env.state, 'board', {}), 'objectives', []) ?? []) as Dict[];
  const features = stateTerrainPieces(env.state);
  const units = unitsOf(board);
  const cands: { gap: number; obj_pos: V; from: V; obj_id: string; i: number }[] = [];
  for (const obj of objectives) {
    const raw = get(obj, 'position', null);
    const op = raw !== null && typeof raw === 'object' ? vec(Number(get(raw, 'x', 0)), Number(get(raw, 'y', 0))) : vec(0, 0);
    let bestGap = Infinity;
    let bestPos = vec(0, 0);
    for (const key of Object.keys(origin)) {
      const m = modelAtKey(units, key);
      const gap = modelGapToObjectiveRangePx(m, obj, features) / PX_PER_INCH;
      if (gap < bestGap) {
        bestGap = gap;
        bestPos = origin[key];
      }
    }
    if (bestGap <= maxInches + 0.001) cands.push({ gap: bestGap, obj_pos: op, from: bestPos, obj_id: str(get(obj, 'id', '')), i: cands.length });
  }
  godotSortCustom(cands, (a, b) => {
    if (a.gap !== b.gap) return a.gap < b.gap;
    if (a.obj_id !== b.obj_id) return a.obj_id < b.obj_id;
    return a.i < b.i;
  });
  for (const c of cands) {
    const baseDir = normalized(sub(c.obj_pos, c.from));
    if (isZero(baseDir)) continue;
    for (const angleDeg of [0.0, 15.0, -15.0, 30.0, -30.0, 45.0, -45.0]) {
      const dir = rotatedF32(baseDir, (angleDeg * Math.PI) / 180.0);
      let t = c.gap + 0.1;
      while (t <= maxInches + 0.001) {
        const proposed = translated(origin, mulS(dir, t * PX_PER_INCH));
        if (validateReactiveMove(env, 'normal', unitId, origin, proposed, maxInches, opts, board).ok) return proposed;
        t += STEP_IN;
      }
    }
  }
  return {};
}

/** ReactiveMove11e._coherent_with_placed: within 2" (edge, centre-radius form) of an already-placed model (true for the first). */
function coherentWithPlaced(p: V, r: number, placed: readonly string[], positions: Positions, units: Dict): boolean {
  if (placed.length === 0) return true;
  const cohPx = 2.0 * PX_PER_INCH;
  for (const pk of placed) {
    if (dist(p, positions[pk]) - r - radiusPx(modelAtKey(units, pk)) <= cohPx) return true;
  }
  return false;
}

/** ReactiveMove11e._placement_clear: the model at its trial position stays on the board and overlaps no other model. */
function placementClear(unitId: string, key: string, trial: Positions, board: Dict): boolean {
  const hypo = boardWithPositions(board, unitId, trial);
  const units = unitsOf(hypo);
  const [uid, idx] = splitKey(key);
  const m = modelAtKey(units, key);
  if (modelOutsideBoard(pos(m)!, m, board)) return false;
  for (const oid of Object.keys(units)) {
    const ou = units[oid];
    if (get(ou, 'embarked_in', null) !== null) continue;
    const oms = (get(ou, 'models', []) ?? []) as Dict[];
    for (let i = 0; i < oms.length; i++) {
      if (oid === uid && i === idx) continue;
      const om = oms[i];
      if (!truthy(get(om, 'alive', true)) || pos(om) === null) continue;
      if (overlap(m, om)) return false;
    }
  }
  return true;
}

/** ReactiveMove11e._solve_surge (GOADED INTO ACTION): per-model surge toward the target, formation translation as the fallback. */
function solveSurge(env: MoveEnv, unitId: string, origin: Positions, maxInches: number, opts: ReactiveOpts, board: Dict): Positions {
  const target = str(opts.surge_target ?? '');
  if (target === '' || maxInches <= 0.0) return {};
  const units = unitsOf(board);
  const tModels = targetModels(target, board).filter((tm) => truthy(get(tm, 'alive', true)) && pos(tm) !== null);
  if (tModels.length === 0) return {};
  const maxPx = maxInches * PX_PER_INCH;
  const entries: { key: string; model: Dict; gap_px: number; tm: Dict }[] = [];
  for (const key of Object.keys(origin)) {
    const m = modelAtKey(units, key);
    let bestD = Infinity;
    let bestTm: Dict | null = null;
    for (const tm of tModels) {
      const d = dist(origin[key], pos(tm)!) - radiusPx(m) - radiusPx(tm);
      if (d < bestD) {
        bestD = d;
        bestTm = tm;
      }
    }
    entries.push({ key, model: m, gap_px: bestD, tm: bestTm! });
  }
  godotSortCustom(entries, (a, b) => (a.gap_px !== b.gap_px ? a.gap_px < b.gap_px : a.key < b.key));
  const proposed: Positions = { ...origin };
  const cohPx = (2.0 - 0.25) * PX_PER_INCH;
  const placed: string[] = [];
  for (const e of entries) {
    const start = origin[e.key];
    const tpos = pos(e.tm)!;
    const tr = radiusPx(e.tm);
    const mr = radiusPx(e.model);
    const dir = normalized(sub(tpos, start));
    let best: V | null = null;
    let bestScore = Infinity;
    if (!isZero(dir)) {
      let d = Math.min(Math.max(e.gap_px - B2B_GAP_PX, 0.0), maxPx);
      while (d >= 0.0) {
        const cand = add(start, mulS(dir, d));
        const trial = { ...proposed, [e.key]: cand };
        if (placementClear(unitId, e.key, trial, board) && coherentWithPlaced(cand, mr, placed, proposed, units)) {
          best = cand;
          bestScore = dist(cand, tpos) - mr - tr;
          break;
        }
        d -= STEP_IN * PX_PER_INCH;
      }
    }
    if (placed.length > 0 && bestScore > B2B_GAP_PX * 2.0) {
      for (const pk of placed) {
        const pm = modelAtKey(units, pk);
        const ppos = proposed[pk];
        const ring = mr + radiusPx(pm) + cohPx * 0.75;
        for (let step = 0; step < 24; step++) {
          const cand2 = add(ppos, mulS(rotatedF32(vec(1, 0), (Math.PI * 2 * step) / 24.0), ring));
          if (dist(start, cand2) > maxPx) continue;
          const trial2 = { ...proposed, [e.key]: cand2 };
          if (!placementClear(unitId, e.key, trial2, board)) continue;
          const score = dist(cand2, tpos) - mr - tr;
          if (score < bestScore) {
            bestScore = score;
            best = cand2;
          }
        }
      }
    }
    proposed[e.key] = best !== null ? best : start;
    placed.push(e.key);
  }
  const refOpts: ReactiveOpts = { ...opts };
  delete refOpts.reference;
  if (validateReactiveMove(env, 'surge', unitId, origin, proposed, maxInches, refOpts, board).ok) return proposed;
  const lead = entries[0];
  const leadDir = normalized(sub(pos(lead.tm)!, origin[lead.key]));
  let t = Math.min(Math.max(lead.gap_px - B2B_GAP_PX, 0.0), maxPx);
  while (t > 0.0) {
    const trial2 = translated(origin, mulS(leadDir, t));
    if (validateReactiveMove(env, 'surge', unitId, origin, trial2, maxInches, refOpts, board).ok) return trial2;
    t -= STEP_IN * PX_PER_INCH;
  }
  return {};
}
