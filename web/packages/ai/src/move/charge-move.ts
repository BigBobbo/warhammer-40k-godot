// Charge move placement of AIDecisionMaker.gd (:19860-20385): _compute_charge_move
// and the shape-aware placement helpers (_cm_*) that mirror the Charge phase
// validator (true base shapes, walls, terrain penalty, coherency, non-target
// engagement range, the 11e 11.04 "end within 1 inch if able" obligation).
// Also the Heroic Intervention move (APPLY_HEROIC_INTERVENTION_MOVE).
//
// Geometry goes through eval/cf-geometry.ts (engine Measurement / TerrainManager
// on state px models). Vector2 maths is float32 (compat), Vector2(cos, sin) is
// built from double cos/sin (plan §10 decision 10), Vector2.rotated uses
// float32 sine / cosine (engine rotatedF32).

import { add, dist, distSq, divS, gdFormat, length, mulS, normalized, str, sub, vec, TAU, type V } from '@w40k/engine/compat';
import { UnitStatus } from '@w40k/engine/state';
import { rotatedF32 } from '@w40k/engine/rules/reactive-move';
import type { AiContext } from '../context.ts';
import { gdFloat, gdInt, get, isEmpty, stableSort, truthy, type Dict } from '../gd.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { dn, modelBoundingRadiusPx, PIXELS_PER_INCH, BOARD_HEIGHT_PX, BOARD_WIDTH_PX } from '../util.ts';
import { getModelPosition, modelRadiusTowardPx } from '../eval/damage.ts';
import { ENGAGEMENT_RANGE_INCHES, getAliveModelsWithPositions } from '../eval/melee.ts';
import { engineCfGeometry, type CfGeometry } from '../eval/cf-geometry.ts';
import { BARRICADE_ENGAGEMENT_RANGE_INCHES, canMoveThrough11e, engagementRangeInches } from '@w40k/engine/geometry';
import { placement } from '@w40k/engine/phases/setup';
import { terrainFeaturesMemo } from '@w40k/engine/rules/wall-overlap';
import { godotDefect } from '@w40k/engine/engine';
import { attachedCharacterIds } from '@w40k/engine/rules';
import { checkUnitCoherency, oneGroup } from '@w40k/engine/rules/coherency';

const BASE_MARGIN_PX: number = AI_CONSTS.BASE_MARGIN_PX.value;

interface TargetModel { model: Dict; unit_id: string }

interface CmCtx {
  g: CfGeometry;
  roll_in: number;
  er_in: number;
  has_fly: boolean;
  keywords: unknown[];
  /** GODOT DEFECT AI2-CHARGE-SOLID-TERRAIN fixed: test each candidate's straight path against 13.06 solid terrain. */
  solid_terrain: boolean;
  target_models: TargetModel[];
  non_target_models: Dict[];
  obstacles: Dict[];
  placed: Dict[];
  /** Perf (not in Godot): terrain penalties already computed in this move (fly / keywords are fixed per move). */
  pen_memo: Map<string, number>;
  /** cmStartMin answers per model dict and start position. */
  start_min: Map<Dict, Map<string, number>>;
  /** cmObstacleDisc per obstacle model dict. */
  obstacle_discs: Map<Dict, ObstacleDisc>;
  /**
   * GODOT DEFECT AI2-C1 fixed (11e 03.03 UNIT COHERENCY): the formation is built for the whole attached unit (its
   * CHARACTER models placed too) under the 9" span as well as the 2" mate, and judged by the engine's own
   * checkUnitCoherency, as ChargePhase validates it. false = Godot's own-models 2"-mate check.
   */
  full_coherency: boolean;
  /** The engine's oneGroup for this game (03.03: a unit is a single group). */
  one_group: boolean;
}

/** AI2-C1 fixed: every endpoint within 9" (less a margin for the edge-measure difference) of every placed model. */
const CM_SPAN_IN = 8.9;

interface Candidate { pos?: V; edge_in?: number; kind?: string }

const withPos = (m: Dict, p: V): Dict => ({ ...m, position: p });
const bmm = (m: Dict) => get(m, 'base_mm', 32);
const btype = (m: Dict) => get(m, 'base_type', 'circular');
const bdims = (m: Dict) => get(m, 'base_dimensions', {});
const brot = (m: Dict) => gdFloat(get(m, 'rotation', 0.0));

/** _cm_edge_in: true edge-to-edge distance in inches (Measurement is always reachable here). */
function cmEdgeIn(g: CfGeometry, a: Dict, b: Dict): number {
  const pa = getModelPosition(a);
  const pb = getModelPosition(b);
  if (pa === null || pb === null) return Infinity;
  return g.edgeIn(a, b);
}

/** _cm_overlaps: bounding-circle prefilter, then the exact shape test. */
function cmOverlaps(g: CfGeometry, a: Dict, b: Dict): boolean {
  const pa = getModelPosition(a);
  const pb = getModelPosition(b);
  if (pa === null || pb === null) return false;
  const ra = modelBoundingRadiusPx(gdInt(bmm(a)), btype(a), bdims(a));
  const rb = modelBoundingRadiusPx(gdInt(bmm(b)), btype(b), bdims(b));
  if (dist(pa, pb) > ra + rb + 1.0) return false;
  return g.modelsOverlap(a, b);
}

/**
 * Perf (not in Godot): an obstacle model's position and bounding radius (cmOverlaps' inputs) kept for
 * one charge move. Obstacles are the models that do not move during it and the AI never writes them,
 * so the values are the ones cmOverlaps would read; the radius is still computed at its first use.
 */
interface ObstacleDisc { p: V | null; r?: number }
function cmObstacleDisc(ctx: CmCtx, ob: Dict): ObstacleDisc {
  let d = ctx.obstacle_discs.get(ob);
  if (d === undefined) ctx.obstacle_discs.set(ob, (d = { p: getModelPosition(ob) }));
  return d;
}

/** The largest get_engagement_range_for_positions answer (barricade or edition ER). */
const MAX_ER_INCHES = Math.max(BARRICADE_ENGAGEMENT_RANGE_INCHES, engagementRangeInches(11));

/** _cm_in_er: barricade-aware ER, shape-aware test. */
function cmInEr(ctx: CmCtx, a: Dict, b: Dict): boolean {
  const pa = getModelPosition(a);
  const pb = getModelPosition(b);
  if (pa === null || pb === null) return false;
  const ra = modelBoundingRadiusPx(gdInt(bmm(a)), btype(a), bdims(a));
  const rb = modelBoundingRadiusPx(gdInt(bmm(b)), btype(b), bdims(b));
  const gap = dist(pa, pb) - ra - rb;
  // Perf (not in Godot): the cull below is monotone in the ER, so a pair beyond it at the largest ER the
  // query can return fails it whatever the barricade test says; skip that (costly) test for it.
  if (gap > MAX_ER_INCHES * PIXELS_PER_INCH + 2.0) return false;
  const erIn = ctx.g.engagementRangeForPositions(pa, pb);
  if (gap > erIn * PIXELS_PER_INCH + 2.0) return false;
  return ctx.g.inEngagementRange(a, b, erIn);
}

/**
 * Perf (not in Godot): the start-side minimum of _cm_feasible's loop (min edge distance from the
 * model at `start` to the placed target models) is the same for every candidate endpoint of that
 * model and start, so it is computed once per (model dict, start) in this charge move. The
 * targets do not move during it and Math.min is order-free, so the value is identical.
 */
function cmStartMin(ctx: CmCtx, model: Dict, start: V): number {
  let byStart = ctx.start_min.get(model);
  if (byStart === undefined) ctx.start_min.set(model, (byStart = new Map()));
  const key = `${start.x},${start.y}`;
  let v = byStart.get(key);
  if (v === undefined) {
    const meStart = withPos(model, start);
    v = Infinity;
    for (const te of ctx.target_models) {
      if (getModelPosition(te.model) === null) continue;
      v = Math.min(v, cmEdgeIn(ctx.g, meStart, te.model));
    }
    byStart.set(key, v);
  }
  return v;
}

/** _cm_feasible: a candidate endpoint against every constraint the phase validator applies. */
function cmFeasible(c: AiContext, ctx: CmCtx, model: Dict, start: V, end: V): { ok: boolean; edge_in: number; move_in: number; cost_in: number } {
  const res = { ok: false, edge_in: Infinity, move_in: 0.0, cost_in: Infinity };
  if (end.x < BASE_MARGIN_PX || end.x > BOARD_WIDTH_PX - BASE_MARGIN_PX || end.y < BASE_MARGIN_PX || end.y > BOARD_HEIGHT_PX - BASE_MARGIN_PX) return res;
  const movePx = dist(start, end);
  if (movePx < 1.0) return res;
  const moveIn = movePx / PIXELS_PER_INCH;
  // Perf (not in Godot): the terrain penalty is >= 0, so an endpoint the straight-line move alone puts
  // past the roll fails this check whatever the penalty; skip the (costly) penalty query for it.
  if (moveIn > ctx.roll_in - 0.005) return res;
  const meEnd = withPos(model, end);
  let closerCenter = false;
  let endMin = Infinity;
  for (const te of ctx.target_models) {
    const tp = getModelPosition(te.model);
    if (tp === null) continue;
    if (dist(end, tp) < dist(start, tp) - 0.01) closerCenter = true;
    endMin = Math.min(endMin, cmEdgeIn(ctx.g, meEnd, te.model));
  }
  const startMin = cmStartMin(ctx, model, start);
  if (!closerCenter || endMin >= startMin) return res;
  // = cmOverlaps(ctx.g, meEnd, ob) per obstacle, with meEnd's position / bounding radius read once
  // per candidate and each obstacle's once per charge move (perf, not in Godot; see cmObstacleDisc).
  const pe = getModelPosition(meEnd);
  let re: number | undefined;
  for (const ob of ctx.obstacles) {
    if (ctx.full_coherency && str(get(ob, 'id', '')).includes(':') && get(ob, 'id', null) === get(model, 'id', undefined)) continue; // AI2-C1 fixed: a rider's own start (rider keys hold ':')
    const od = cmObstacleDisc(ctx, ob);
    if (pe === null || od.p === null) continue;
    re ??= modelBoundingRadiusPx(gdInt(bmm(meEnd)), btype(meEnd), bdims(meEnd));
    od.r ??= modelBoundingRadiusPx(gdInt(bmm(ob)), btype(ob), bdims(ob));
    if (dist(pe, od.p) > re + od.r + 1.0) continue;
    if (ctx.g.modelsOverlap(meEnd, ob)) return res;
  }
  for (const pl of ctx.placed) if (cmOverlaps(ctx.g, meEnd, pl)) return res;
  for (const nt of ctx.non_target_models) if (cmInEr(ctx, meEnd, nt)) return res;
  if (ctx.placed.length > 0) {
    let coherent = false;
    for (const pl of ctx.placed) {
      if (ctx.g.withinCoherency(meEnd, pl)) {
        coherent = true;
        break;
      }
    }
    if (!coherent) return res;
    // GODOT DEFECT AI2-C1 fixed: the 9" span to every model already placed (so the whole formation keeps it).
    if (ctx.full_coherency) for (const pl of ctx.placed) if (cmEdgeIn(ctx.g, meEnd, pl) > CM_SPAN_IN) return res;
  }
  // Perf (not in Godot, which asks for the terrain penalty right after the straight-line test):
  // every check here only rejects, with the same result, and the penalty query is pure (the AI's
  // terrain port passes no log), so it runs after the cheap geometric checks.
  const penKey = `${start.x},${start.y},${end.x},${end.y}`;
  let pen = ctx.pen_memo.get(penKey);
  if (pen === undefined) {
    pen = c.terrain.calculateChargeTerrainPenalty(start, end, ctx.has_fly, ctx.keywords);
    ctx.pen_memo.set(penKey, pen);
  }
  if (moveIn + pen > ctx.roll_in - 0.005) return res;
  // Perf (Godot checks walls before the model overlaps): every check here only rejects, with the
  // same result, so the (costly) wall test runs last.
  if (ctx.g.overlapsAnyWall(meEnd)) return res;
  // GODOT DEFECT AI2-CHARGE-SOLID-TERRAIN: Godot's planner prices terrain (the charge penalty) but never asks whether
  // the base may cross it at all, so ChargePhase refuses e.g. a Vehicle's path through a ruin ("charge path is
  // blocked by solid terrain (rule 13.06)"). Fixed: the phase validator's own traversal test on the straight path.
  if (ctx.solid_terrain && !canMoveThrough11e(ctx.keywords.map(String), placement.pxToPoint(start), placement.pxToPoint(end), terrainFeaturesMemo(c.gameState.state as never), [], placement.geomModel(model)).allowed) return res;
  return { ok: true, edge_in: endMin, move_in: moveIn, cost_in: moveIn + pen };
}

interface OrderEntry { model: Dict; unit_id: string; pr?: number; d2: number }

/** _cm_best_candidate */
function cmBestCandidate(c: AiContext, ctx: CmCtx, model: Dict, start: V, order: OrderEntry[], gaps: readonly number[], maxEdgeIn: number): Candidate {
  const myMm = bmm(model), myType = btype(model), myDims = bdims(model), myRot = brot(model);
  const meStart = withPos(model, start);
  for (const te of order) {
    const tm = te.model;
    const tpos = getModelPosition(tm);
    if (tpos === null) continue;
    const startEdge = cmEdgeIn(ctx.g, meStart, tm);
    for (const gap of gaps) {
      let best: Candidate = {};
      let bestMove = Infinity;
      const moveIn = startEdge - gap;
      if (moveIn > 0.05 && moveIn <= ctx.roll_in) {
        let dirv = sub(tpos, start);
        if (length(dirv) > 0.001) {
          dirv = normalized(dirv);
          const pos = add(start, mulS(mulS(dirv, moveIn), PIXELS_PER_INCH));
          const fz = cmFeasible(c, ctx, model, start, pos);
          if (fz.ok && fz.edge_in <= maxEdgeIn + 0.001 && fz.move_in < bestMove) {
            best = { pos, edge_in: fz.edge_in };
            bestMove = fz.move_in;
          }
        }
      }
      const steps = 20;
      for (let si = 0; si < steps; si++) {
        const ang = (TAU * si) / steps;
        const d = vec(Math.cos(ang), Math.sin(ang));
        const tR = modelRadiusTowardPx(gdInt(bmm(tm)), btype(tm), bdims(tm), d, brot(tm));
        const mR = modelRadiusTowardPx(gdInt(myMm), myType, myDims, { x: -d.x, y: -d.y }, myRot);
        const pos = add(tpos, mulS(d, tR + mR + gap * PIXELS_PER_INCH));
        const fz = cmFeasible(c, ctx, model, start, pos);
        if (fz.ok && fz.edge_in <= maxEdgeIn + 0.001 && fz.move_in < bestMove) {
          best = { pos, edge_in: fz.edge_in };
          bestMove = fz.move_in;
        }
      }
      if (best.pos !== undefined) return best;
    }
  }
  return {};
}

/** _cm_choose_endpoint: 1" band, then inside ER, then the longest legal advance, then a cohesion tuck. */
function cmChooseEndpoint(c: AiContext, ctx: CmCtx, model: Dict, start: V, covered: Map<string, boolean>): Candidate {
  const order: OrderEntry[] = ctx.target_models.map((te) => ({
    model: te.model, unit_id: te.unit_id,
    pr: !(covered.get(te.unit_id) ?? false) ? 0 : 1,
    d2: distSq(start, getModelPosition(te.model) as V),
  }));
  stableSort(order, (a, b) => (a.pr !== b.pr ? (a.pr as number) < (b.pr as number) : a.d2 < b.d2));
  const band = cmBestCandidate(c, ctx, model, start, order, [0.1, 0.4, 0.7, 0.98, 0.995], 1.0);
  if (band.pos !== undefined) return { ...band, kind: 'band' };
  if (ctx.er_in > 1.35) {
    const er = cmBestCandidate(c, ctx, model, start, order,
      [1.2, Math.min(ctx.er_in - 0.35, 1.6), ctx.er_in - 0.15, ctx.er_in - 0.03, ctx.er_in - 0.01], ctx.er_in - 0.005);
    if (er.pos !== undefined) return { ...er, kind: 'er' };
  }
  const dirs: V[] = [];
  if (order.length > 0) {
    const tv = sub(getModelPosition(order[0].model) as V, start);
    if (length(tv) > 0.001) dirs.push(normalized(tv));
  }
  if (ctx.placed.length > 0) {
    let cen = vec(0, 0);
    for (const pl of ctx.placed) cen = add(cen, getModelPosition(pl) as V);
    cen = divS(cen, ctx.placed.length);
    const cv = sub(cen, start);
    if (length(cv) > 1.0) dirs.push(normalized(cv));
  }
  for (const frac of [1.0, 0.85, 0.7, 0.55, 0.4, 0.25]) {
    for (const dirv of dirs) {
      const pos = add(start, mulS(mulS(mulS(dirv, ctx.roll_in), PIXELS_PER_INCH), frac));
      const fz = cmFeasible(c, ctx, model, start, pos);
      if (fz.ok) return { pos, edge_in: fz.edge_in, kind: 'advance' };
    }
  }
  if (dirs.length > 0) {
    for (const off of [0.35, -0.35, 0.7, -0.7]) {
      const dirv = rotatedF32(dirs[0], off);
      const pos = add(start, mulS(mulS(mulS(dirv, ctx.roll_in), PIXELS_PER_INCH), 0.6));
      const fz = cmFeasible(c, ctx, model, start, pos);
      if (fz.ok) return { pos, edge_in: fz.edge_in, kind: 'advance' };
    }
  }
  if (ctx.placed.length > 0) {
    const friends: OrderEntry[] = ctx.placed.map((pl) => ({ model: pl, unit_id: '', d2: distSq(start, getModelPosition(pl) as V) }));
    stableSort(friends, (a, b) => a.d2 < b.d2);
    if (friends.length > 3) friends.length = 3;
    const tuck = cmBestCandidate(c, ctx, model, start, friends, [0.3, 0.9, 1.5], Infinity);
    if (tuck.pos !== undefined) return { ...tuck, kind: 'cohesion' };
  }
  return {};
}

/** _cm_update_coverage */
function cmUpdateCoverage(ctx: CmCtx, placed: Dict, covered: Map<string, boolean>): void {
  for (const te of ctx.target_models) {
    if (covered.get(te.unit_id) ?? false) continue;
    if (cmInEr(ctx, placed, te.model)) covered.set(te.unit_id, true);
  }
}

/**
 * _cm_unit_coherent: every model within 2" of at least one other.
 * GODOT DEFECT AI2-C1: weaker than the charge phase's own check (ChargePhase._validate_unit_coherency_for_charge:
 * 11e 03.03, within 2" of a mate AND within 9" of every other model, over the attached unit with its CHARACTER
 * models riding the first model's delta). Formations that pass here can be refused by the phase; the driver then
 * skips the charge. Copied (Godot's AI has the same check).
 */
/** The final coherency test: Godot's (cmUnitCoherent), or with AI2-C1 fixed the engine's 11e check over the attached unit. */
function cmFormationCoherent(ctx: CmCtx, placed: Dict[]): boolean {
  return ctx.full_coherency ? checkUnitCoherency({ models: placed }, ctx.one_group).coherent : cmUnitCoherent(ctx.g, placed);
}

function cmUnitCoherent(g: CfGeometry, placed: Dict[]): boolean {
  if (placed.length < 2) return true;
  for (let i = 0; i < placed.length; i++) {
    let nb = false;
    for (let j = 0; j < placed.length; j++) {
      if (i === j) continue;
      if (g.withinCoherency(placed[i], placed[j])) {
        nb = true;
        break;
      }
    }
    if (!nb) return false;
  }
  return true;
}

interface ModelDist { model: Dict; id: unknown; pos: V; dist: number }

/** _cm_repair_close_obligation (11e 11.04 sweep over the final configuration). */
function cmRepairCloseObligation(c: AiContext, ctx: CmCtx, paths: Dict, mds: ModelDist[], targetIds: unknown[]): void {
  for (let sweep = 0; sweep < 2; sweep++) {
    let changed = false;
    for (const md of mds) {
      const mid = str(md.id);
      if (!Object.hasOwn(paths, mid)) continue;
      let selfIdx = -1;
      for (let i = 0; i < ctx.placed.length; i++) {
        if (get(ctx.placed[i], 'id', '') === md.id) {
          selfIdx = i;
          break;
        }
      }
      if (selfIdx === -1) continue;
      let cur = Infinity;
      for (const te of ctx.target_models) cur = Math.min(cur, cmEdgeIn(ctx.g, ctx.placed[selfIdx], te.model));
      if (cur <= 1.03) continue;
      const others = ctx.placed.slice();
      others.splice(selfIdx, 1);
      const sub2: CmCtx = { ...ctx, placed: others };
      const sp = md.pos;
      const order: OrderEntry[] = ctx.target_models.map((te) => ({ model: te.model, unit_id: te.unit_id, pr: 0, d2: distSq(sp, getModelPosition(te.model) as V) }));
      stableSort(order, (a, b) => a.d2 < b.d2);
      const band = cmBestCandidate(c, sub2, md.model, sp, order, [0.1, 0.4, 0.7, 0.98, 0.995], 1.045);
      if (band.pos === undefined) continue;
      const trial = withPos(md.model, band.pos);
      const trialPlaced = others.slice();
      trialPlaced.push(trial);
      let still = true;
      for (const tid of targetIds) {
        let cov = false;
        for (const pm of trialPlaced) {
          for (const te of ctx.target_models) {
            if (te.unit_id === tid && cmInEr(ctx, pm, te.model)) {
              cov = true;
              break;
            }
          }
          if (cov) break;
        }
        if (!cov) {
          still = false;
          break;
        }
      }
      if (!still) continue;
      if (!cmFormationCoherent(ctx, trialPlaced)) continue;
      paths[mid] = [[sp.x, sp.y], [band.pos.x, band.pos.y]];
      ctx.placed[selfIdx] = trial;
      changed = true;
      c.log(gdFormat('AI_CHARGE_DEBUG 11.04 repair: pulled model %s into the 1" band at (%.0f,%.0f)', [mid, band.pos.x, band.pos.y]));
    }
    if (!changed) break;
  }
}

/** The placement context of one charge move: obstacles, declared target models, other enemies; and the attached riders. */
function buildCmCtx(c: AiContext, snapshot: Dict, unitId: string, unit: Dict, rolled: number, targetIds: readonly unknown[], player: number,
  actionType: string, geometry?: CfGeometry): { ctx: CmCtx; riders: string[] } {
  const units = get(snapshot, 'units', {}) as Dict;
  const kws = get(get(unit, 'meta', {}), 'keywords', []) as unknown[];
  const ctx: CmCtx = {
    g: geometry ?? engineCfGeometry(c.engine, c.gameState.state),
    roll_in: rolled,
    er_in: ENGAGEMENT_RANGE_INCHES,
    has_fly: kws.includes('FLY'),
    keywords: kws,
    solid_terrain: !godotDefect(c.engine, 'AI2-CHARGE-SOLID-TERRAIN'), // GODOT DEFECT AI2-CHARGE-SOLID-TERRAIN (see cmFeasible)
    target_models: [],
    non_target_models: [],
    obstacles: [],
    placed: [],
    pen_memo: new Map(),
    start_min: new Map(),
    obstacle_discs: new Map(),
    // GODOT DEFECT AI2-C1: Godot checks only the unit's own models for a 2" mate (and never places the attached
    // CHARACTERs, which then ride the first model's delta); the charge phase applies 03.03 to the attached unit.
    // GODOT DEFECT AI2-HI-COHERENCY: the Heroic Intervention move has the same weak pre-check (AI2-C1's, on the HI path).
    full_coherency: actionType === 'APPLY_CHARGE_MOVE' ? !godotDefect(c.engine, 'AI2-C1') : !godotDefect(c.engine, 'AI2-HI-COHERENCY'),
    one_group: oneGroup(snapshot),
  };
  // AI2-C1 fixed: the attached CHARACTERs charge with the unit (11e 04.01), placed like its own models under
  // their charge path keys "<character unit>:<model>" (the phase then skips their auto-ride).
  const riders = ctx.full_coherency ? attachedCharacterIds(unitId, snapshot as never).map(String).filter((cid) => cid !== unitId) : [];
  for (const uid of Object.keys(units)) {
    if (uid === unitId) continue;
    const rider = riders.includes(uid);
    const u = units[uid] as Dict;
    const st = gdInt(get(u, 'status', 0));
    if (st === UnitStatus.UNDEPLOYED || st === UnitStatus.IN_RESERVES) continue;
    const isEnemy = get(u, 'owner', 0) !== player;
    const isTarget = targetIds.includes(uid);
    for (const m of get(u, 'models', []) as Dict[]) {
      if (!truthy(get(m, 'alive', true))) continue;
      if (getModelPosition(m) === null) continue;
      // AI2-C1 fixed: a rider's start stays an obstacle (the bodyguard must not land on it), under its path key so
      // the rider itself can leave it (cmFeasible skips a model's own start).
      const dup = rider ? { ...m, id: `${uid}:${str(get(m, 'id', ''))}` } : { ...m };
      ctx.obstacles.push(dup);
      if (isEnemy && isTarget) ctx.target_models.push({ model: dup, unit_id: uid });
      else if (isEnemy) ctx.non_target_models.push(dup);
    }
  }
  return { ctx, riders };
}

/**
 * AI5-CHARGE-REACH (not in Godot): the smallest charge roll with which some model of the unit has a legal straight
 * move into engagement range of `targetId` (inches, terrain cost included), or Infinity when a roll of 12 has none.
 * The same endpoints and checks the charge move itself uses; the 4 closest models against their 3 closest targets.
 */
export function chargeReachNeed(c: AiContext, snapshot: Dict, unitId: string, targetId: string, player: number): number {
  const unit = get(get(snapshot, 'units', {}), unitId, {}) as Dict;
  if (isEmpty(unit)) return Infinity;
  const { ctx } = buildCmCtx(c, snapshot, unitId, unit, 12.0 + 0.005, [targetId], player, 'APPLY_CHARGE_MOVE');
  if (ctx.target_models.length === 0) return Infinity;
  const pairs = getAliveModelsWithPositions(unit).map((model) => {
    const near = ctx.target_models.map((te) => ({ te, d: cmEdgeIn(ctx.g, model, te.model) }));
    stableSort(near, (a, b) => a.d < b.d);
    return { model, near };
  });
  stableSort(pairs, (a, b) => a.near[0].d < b.near[0].d);
  let best = Infinity;
  const steps = 24;
  for (const { model, near } of pairs.slice(0, 4)) {
    const start = getModelPosition(model) as V;
    for (const { te, d: startEdge } of near.slice(0, 3)) {
      if (startEdge > 12.0) continue;
      const tm = te.model;
      const tpos = getModelPosition(tm) as V;
      for (const gap of [ctx.er_in - 0.05, 0.98, 0.1]) {
        for (let si = 0; si < steps; si++) {
          const ang = (TAU * si) / steps;
          const d = vec(Math.cos(ang), Math.sin(ang));
          const tR = modelRadiusTowardPx(gdInt(bmm(tm)), btype(tm), bdims(tm), d, brot(tm));
          const mR = modelRadiusTowardPx(gdInt(bmm(model)), btype(model), bdims(model), { x: -d.x, y: -d.y }, brot(model));
          const pos = add(tpos, mulS(d, tR + mR + gap * PIXELS_PER_INCH));
          // Cheap cull: the straight line alone is no better than what is already found.
          if (dist(start, pos) / PIXELS_PER_INCH >= best) continue;
          const fz = cmFeasible(c, ctx, model, start, pos);
          if (!fz.ok) continue;
          // 11.02: the target itself must also be within the roll.
          best = Math.min(best, Math.max(fz.cost_in, startEdge));
        }
      }
    }
  }
  return best;
}

/** _compute_charge_move(snapshot, unit_id, rolled_distance, target_ids, player, action_type) */
export function computeChargeMove(c: AiContext, snapshot: Dict, unitId: string, rolled: number, targetIdsIn: readonly unknown[], player: number,
  actionType = 'APPLY_CHARGE_MOVE', geometry?: CfGeometry): Dict {
  const units = get(snapshot, 'units', {}) as Dict;
  const unit = get(units, unitId, {}) as Dict;
  if (isEmpty(unit)) return { type: 'SKIP_CHARGE', actor_unit_id: unitId, _ai_description: 'Skip charge (unit not found)' };
  const unitName = dn(unit, unitId);
  const alive = getAliveModelsWithPositions(unit);
  if (alive.length === 0) return { type: 'SKIP_CHARGE', actor_unit_id: unitId, _ai_description: `Skip charge for ${unitName} (no alive models)` };
  const targetIds = targetIdsIn.slice();
  const { ctx, riders } = buildCmCtx(c, snapshot, unitId, unit, rolled, targetIds, player, actionType, geometry);
  if (ctx.target_models.length === 0) return { type: 'SKIP_CHARGE', actor_unit_id: unitId, _ai_description: `Skip charge for ${unitName} (no target positions)` };

  const movers: Dict[] = alive.slice();
  for (const cid of riders) for (const m of getAliveModelsWithPositions(get(units, cid, {}) as Dict)) movers.push({ ...m, id: `${cid}:${str(get(m, 'id', ''))}` });
  const mds: ModelDist[] = [];
  for (const model of movers) {
    const mpos = getModelPosition(model) as V;
    let bestEdge = Infinity;
    for (const te of ctx.target_models) bestEdge = Math.min(bestEdge, cmEdgeIn(ctx.g, model, te.model));
    mds.push({ model, id: get(model, 'id', ''), pos: mpos, dist: bestEdge });
  }
  stableSort(mds, (a, b) => a.dist < b.dist);
  // AI2-C1 fixed: the bodyguard's models first, then the CHARACTERs, so a character never takes a spot a
  // bodyguard model later stays on (it is placed around the whole bodyguard formation).
  if (riders.length > 0) stableSort(mds, (a, b) => !str(a.id).includes(':') && str(b.id).includes(':'));

  const covered = new Map<string, boolean>();
  for (const tid of targetIds) covered.set(str(tid), false);
  const paths: Dict = {};
  for (const md of mds) {
    const chosen = cmChooseEndpoint(c, ctx, md.model, md.pos, covered);
    if (chosen.pos !== undefined) {
      const cp = chosen.pos;
      paths[str(md.id)] = [[md.pos.x, md.pos.y], [cp.x, cp.y]];
      const placedM = withPos(md.model, cp);
      ctx.placed.push(placedM);
      cmUpdateCoverage(ctx, placedM, covered);
      const mv = dist(md.pos, cp);
      c.log(gdFormat('AI_CHARGE_DEBUG model=%s start=(%.0f,%.0f) end=(%.0f,%.0f) move=%.1fpx(%.2f") kind=%s edge_to_target=%.2f"',
        [md.id, md.pos.x, md.pos.y, cp.x, cp.y, mv, mv / PIXELS_PER_INCH, chosen.kind ?? '?', chosen.edge_in ?? Infinity]));
    } else {
      ctx.placed.push({ ...md.model });
      c.log(gdFormat('AI_CHARGE_DEBUG model=%s stays at (%.0f,%.0f) — no legal advance found', [md.id, md.pos.x, md.pos.y]));
    }
  }

  const uncovered: unknown[] = [];
  for (const tid of targetIds) if (!(covered.get(str(tid)) ?? false)) uncovered.push(tid);
  if (uncovered.length > 0) {
    if (uncovered.length >= targetIds.length) {
      if (actionType === 'APPLY_CHARGE_MOVE') {
        c.log(`AIDecisionMaker: No legal charge move reaches any target for ${unitName} — failing the charge`);
        return { type: 'SKIP_CHARGE', actor_unit_id: unitId, _ai_description: `${unitName} cannot complete the charge move — charge fails` };
      }
      c.log(`AIDecisionMaker: Heroic intervention move cannot reach ER for ${unitName} — aborting the intervention`);
      return {
        type: 'ABORT_HEROIC_INTERVENTION_MOVE', actor_unit_id: unitId, payload: { reason: 'could not reach engagement range' },
        _ai_description: `${unitName} cannot reach engagement range — Heroic Intervention fails`,
      };
    }
    for (const tid of uncovered) {
      const i = targetIds.indexOf(tid);
      if (i >= 0) targetIds.splice(i, 1);
    }
    c.log(`AIDecisionMaker: Charge move for ${unitName} could not reach ${str(uncovered)} — proceeding against ${str(targetIds)}`);
  }

  cmRepairCloseObligation(c, ctx, paths, mds, targetIds);

  if (actionType === 'APPLY_CHARGE_MOVE' && !cmFormationCoherent(ctx, ctx.placed)) {
    c.log(`AIDecisionMaker: Charge placement for ${unitName} breaks unit coherency — failing the charge`);
    return { type: 'SKIP_CHARGE', actor_unit_id: unitId, _ai_description: `${unitName} cannot complete the charge move in coherency — charge fails` };
  }
  const names = targetIds.map((tid) => dn(get(units, str(tid), {}), tid));
  let desc = gdFormat('%s charges into %s (rolled %d")', [unitName, names.join(', '), rolled]);
  if (actionType === 'APPLY_HEROIC_INTERVENTION_MOVE') desc = gdFormat('%s heroic intervention into %s (rolled %d")', [unitName, names.join(', '), rolled]);
  const payload: Dict = { per_model_paths: paths, per_model_rotations: {} };
  if (actionType === 'APPLY_CHARGE_MOVE') payload.target_unit_ids = targetIds;
  return { type: actionType, actor_unit_id: unitId, payload, _ai_description: desc };
}

/**
 * GODOT DEFECT AI2-CHARGE-VALIDATE fixed: the charge move the planner built, checked by the Charge phase's own
 * validator before it is sent. The planner's coherency / 11.04 checks are its own (unmoved riders, the 1" sweep), and
 * Godot sends what they pass; a refused move then fails the charge (the driver's SKIP_CHARGE). Fixed: when the phase
 * would refuse it, models are taken back (they stay where they are: the validator skips unmoved models), one, then two
 * at a time, newest first; the first set the phase accepts is sent, else the charge fails here (SKIP_CHARGE, which
 * AI2-CHARGE-FAIL-LISTED lists).
 */
export function validateChargeMove(c: AiContext, snapshot: Dict, action: Dict, player: number): Dict {
  if (str(get(action, 'type', '')) !== 'APPLY_CHARGE_MOVE') return action;
  const handler = c.engine.registry.get(Number(get(get(snapshot, 'meta', {}), 'phase', -1)));
  if (handler === undefined) return action;
  const payload = (get(action, 'payload', {}) ?? {}) as Dict;
  const paths = (get(payload, 'per_model_paths', {}) ?? {}) as Dict;
  const rots = (get(payload, 'per_model_rotations', {}) ?? {}) as Dict;
  const without = (drop: readonly string[]): Dict => {
    const p: Dict = {}, r: Dict = {};
    for (const k of Object.keys(paths)) if (!drop.includes(k)) p[k] = paths[k];
    for (const k of Object.keys(rots)) if (!drop.includes(k)) r[k] = rots[k];
    return { ...action, payload: { ...payload, per_model_paths: p, per_model_rotations: r } };
  };
  const check = (a: Dict): { valid: boolean; errors: string[] } => {
    const v = handler.validate(c.engine, snapshot as never, { ...a, player } as never) as { valid?: boolean; errors?: unknown[] };
    return { valid: v.valid === true, errors: (v.errors ?? []).map(String) };
  };
  const first = check(action);
  if (first.valid) return action;
  const unitId = str(get(action, 'actor_unit_id', ''));
  const keys = Object.keys(paths).reverse();
  const tries: string[][] = [];
  for (let i = 0; i < keys.length; i++) tries.push([keys[i]]);
  for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) tries.push([keys[i], keys[j]]);
  for (const drop of tries) {
    if (drop.length >= keys.length) continue;
    const cand = without(drop);
    if (check(cand).valid) {
      c.log(`AIDecisionMaker: [AI2-CHARGE-VALIDATE] ${unitId}: ${drop.join(', ')} hold(s) — the phase would refuse the planned move (${first.errors[0] ?? ''})`);
      return cand;
    }
  }
  c.log(`AIDecisionMaker: [AI2-CHARGE-VALIDATE] ${unitId}: no accepted charge move (${first.errors[0] ?? ''}) — the charge fails`);
  return { type: 'SKIP_CHARGE', actor_unit_id: unitId, _ai_description: `${dn(get(get(snapshot, 'units', {}), unitId, {}) as Dict, unitId)} cannot complete the charge move — charge fails (${first.errors[0] ?? 'refused'})` };
}
