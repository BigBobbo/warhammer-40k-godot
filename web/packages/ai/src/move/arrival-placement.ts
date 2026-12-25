// AI5-RESERVE-PLACE (not in Godot): where a reserve unit is set up, checked with the Movement phase's own
// validation before the AI commits to it. Godot's planner (phases/reserves.ts, evaluate_rapid_ingress) tests
// model CENTRES against the 6" edge band, never looks at walls and knows one formation (a block spaced by the
// round base size), so the phase refuses the set-up, the five random retries fail the same way and the unit is
// destroyed at the end of round 3 without arriving.
//
// Here every ranked spot is tried with rows / columns / blocks spaced by the true base shape, each at a couple
// of facings, and the first one the engine accepts is used.

import { gdFormat, vec, type V } from '@w40k/engine/compat';
import { Phase } from '@w40k/engine/state';
import type { AiContext } from '../context.ts';
import { gdFloat, get, truthy, type Dict } from '../gd.ts';
import { modelRadiusTowardPx } from '../eval/damage.ts';
import { BOARD_HEIGHT_PX, BOARD_WIDTH_PX, PIXELS_PER_INCH } from '../util.ts';

export interface ArrivalPlacement { full_positions: (V | null)[]; rotations: number[]; centroid: V }

/** Gap between neighbouring bases in a formation (inside the 2" coherency distance). */
const GAP_PX = 0.25 * PIXELS_PER_INCH;
/** 20.04: more than 8" from enemy models (the engine measures with the round base size). */
const STANDOFF_PX = 8.0 * PIXELS_PER_INCH;

interface Formation { offsets: V[]; rot: number; halfX: number; halfY: number }

/** Rows, blocks and columns of `n` bases for one model shape, at 0 and (non-round bases) 90 degrees. */
function formations(model: Dict, n: number): Formation[] {
  const mm = gdFloat(get(model, 'base_mm', 32));
  const type = get(model, 'base_type', 'circular');
  const dims = get(model, 'base_dimensions', {});
  const out: Formation[] = [];
  const seen = new Set<string>();
  for (const rot of type === 'circular' ? [0.0] : [0.0, Math.PI / 2.0]) {
    const rx = modelRadiusTowardPx(mm, type, dims, vec(1, 0), rot);
    const ry = modelRadiusTowardPx(mm, type, dims, vec(0, 1), rot);
    const dx = rx * 2.0 + GAP_PX;
    const dy = ry * 2.0 + GAP_PX;
    for (const cols of [n, Math.ceil(n / 2), Math.ceil(n / 3), 2, 1]) {
      const rows = Math.ceil(n / cols);
      const key = `${rot}|${cols}`;
      // 03.03: every model within 9" of every other one.
      if (cols > n || seen.has(key) || Math.hypot((cols - 1) * dx - 2 * rx, (rows - 1) * dy - 2 * ry) > 9.0 * PIXELS_PER_INCH && cols * rows > 2) continue;
      seen.add(key);
      const offsets: V[] = [];
      for (let i = 0; i < n; i++) offsets.push(vec(((i % cols) - (cols - 1) / 2.0) * dx, (Math.trunc(i / cols) - (rows - 1) / 2.0) * dy));
      out.push({ offsets, rot, halfX: ((cols - 1) * dx) / 2.0 + rx, halfY: ((rows - 1) * dy) / 2.0 + ry });
    }
  }
  return out;
}

/** The phase's validation of a set-up action on the live state, without dispatching it. */
/**
 * The Movement phase's selection of a Rapid Ingress unit, as USE_RAPID_INGRESS leaves it (written into `movement`,
 * phase_state.movement or a copy of it). Shared by this planner and the driver's commit-time guard
 * (driver/reactive.ts, AI4-RI-PLACE), so both validate the same selection.
 */
export function rapidIngressSelected(movement: Dict, unitId: unknown, player: number): void {
  movement._rapid_ingress_unit_id = unitId;
  movement._rapid_ingress_player = player;
  movement._awaiting_rapid_ingress = false;
  movement._rapid_ingress_eligible_units = [];
}

function phaseAccepts(c: AiContext, action: Dict, player: number, rapidIngress: boolean): boolean {
  const handler = c.engine.registry.get(Phase.MOVEMENT);
  if (handler === undefined) return true;
  let state = c.gameState.state as Dict;
  if (rapidIngress) {
    // As if USE_RAPID_INGRESS had selected the unit. Shallow copies of the path it edits (a deep copy per candidate
    // is too dear here): validate only reads the state, which the AI5 tests check (live state unchanged after planning).
    const ps = (state.phase_state ?? {}) as Dict;
    const movement: Dict = { ...(ps.movement ?? {}) };
    rapidIngressSelected(movement, action.unit_id, player);
    state = { ...state, phase_state: { ...ps, movement } };
  }
  return handler.validate(c.engine, state as never, { ...action, player } as never).valid === true;
}

/**
 * The first of `spots` (best first) where the unit can be set up under `placementType`, or null.
 * `enemyModels` are alive enemy models on the table ({position, base_mm}), for the cheap stand-off cull.
 */
export function findArrivalPlacement(c: AiContext, unit: Dict, unitId: string, placementType: string, spots: readonly V[],
  enemyModels: readonly { position: V; base_mm: unknown }[], player: number, rapidIngress: boolean): ArrivalPlacement | null {
  const models = get(unit, 'models', []) as Dict[];
  const aliveIdx: number[] = [];
  models.forEach((m, i) => { if (truthy(get(m, 'alive', true))) aliveIdx.push(i); });
  if (aliveIdx.length === 0) return null;
  const shape = models[aliveIdx[0]];
  const forms = formations(shape, aliveIdx.length);
  const myR = (gdFloat(get(shape, 'base_mm', 32)) / 2.0 / 25.4) * PIXELS_PER_INCH;
  const type = rapidIngress ? 'PLACE_RAPID_INGRESS_REINFORCEMENT' : 'PLACE_REINFORCEMENT';
  let tried = 0;
  for (const spot of spots) {
    for (const f of forms) {
      // Keep the whole formation on the table.
      const cx = Math.min(Math.max(spot.x, f.halfX + 2.0), BOARD_WIDTH_PX - f.halfX - 2.0);
      const cy = Math.min(Math.max(spot.y, f.halfY + 2.0), BOARD_HEIGHT_PX - f.halfY - 2.0);
      const pts = f.offsets.map((o) => vec(cx + o.x, cy + o.y));
      const tooClose = pts.some((p) => enemyModels.some((e) =>
        Math.hypot(p.x - e.position.x, p.y - e.position.y) - myR - (gdFloat(e.base_mm) / 2.0 / 25.4) * PIXELS_PER_INCH <= STANDOFF_PX));
      if (tooClose) continue;
      const full: (V | null)[] = models.map(() => null);
      aliveIdx.forEach((mi, k) => { full[mi] = pts[k]; });
      const rotations = models.map(() => f.rot);
      tried += 1;
      if (!phaseAccepts(c, { type, unit_id: unitId, model_positions: full, model_rotations: rotations, placement_type: placementType }, player, rapidIngress)) continue;
      c.log(gdFormat('AIDecisionMaker: [AI5-RESERVE-PLACE] %s (%s): legal set-up at (%.0f, %.0f) after %d engine check(s)', [unitId, placementType, cx, cy, tried]));
      return { full_positions: full, rotations, centroid: vec(cx, cy) };
    }
  }
  c.log(gdFormat('AIDecisionMaker: [AI5-RESERVE-PLACE] %s (%s): the engine refuses all %d set-ups tried over %d spot(s)', [unitId, placementType, tried, spots.length]));
  return null;
}
