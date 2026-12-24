// Z2 gap sweep rows 60 / 61 (FightController pile-in / consolidate drag):
//  - _detect_locked_base_contact_models (T4-5): a model already in base contact (<= 0.1") with an enemy model is locked;
//    it cannot be picked up, and a whole-unit drag leaves it where it stands.
//  - _update_model_drag_pile_in: the drag is held inside each model's remaining cap WHILE dragging
//    (_clamp_pile_in_to_budget, the same clamp the drop applies), and a single dragged model snaps magnetically to base
//    contact with the closest enemy model within PILEIN_SNAP_ZONE_INCHES (0.6") beyond contact (_maybe_snap_to_b2b),
//    clamped again so the preview never shows a spot the release would take back.
// The board drags by a common delta (dx, dy) over a model filter, so the result is a delta and a filter: locked models
// are dropped from the filter, the delta is scaled back to the cap, and a single model's delta lands on the snap point.
import type { EngineContext } from '@w40k/engine/core';
import { modelDistancePxState } from '@w40k/engine/rules/state-geometry';
import { fightMoveAids } from './engagement.ts';
import type { FightMoveDraft } from './engagement.ts';
import type { Dict } from './flows.ts';

const PX = 40;
/** FightController.PILEIN_SNAP_ZONE_INCHES */
export const PILEIN_SNAP_ZONE_INCHES = 0.6;

export interface FightDragAdjust {
  dx: number;
  dy: number;
  /** The models that move (`unitId/modelId`), null = the whole unit (nothing locked, nothing picked). */
  only: ReadonlySet<string> | null;
  /** Draft keys of the picked models left behind because they are locked in base contact. */
  locked: string[];
  /** The enemy unit the single dragged model snapped to ('' when none). */
  snapped: string;
  /** The common delta was shortened to hold every moving model inside its cap. */
  clamped: boolean;
}

type V = { x: number; y: number };

/**
 * The pile-in / consolidate drag of `unitId` by (dx, dy) over `only` (flows group keys; null = the unit and its
 * attached characters), from `base` (the drafted positions; missing = where the model stands).
 */
export function fightDragAdjust(ctx: EngineContext, state: Dict, unitId: string, kind: 'pile_in' | 'consolidate', base: FightMoveDraft | null, dx: number, dy: number, only: ReadonlySet<string> | null): FightDragAdjust {
  const aids = fightMoveAids(ctx, state, unitId, kind, null);
  if (!aids) return { dx, dy, only, locked: [], snapped: '', clamped: false };
  const picked = aids.models.filter((m) => !only || only.has(`${m.unitId}/${m.modelId}`));
  const locked = picked.filter((m) => m.locked).map((m) => m.key);
  const moving = picked.filter((m) => !m.locked);
  const outOnly = locked.length ? new Set(moving.map((m) => `${m.unitId}/${m.modelId}`)) : only;
  if (moving.length === 0) return { dx: 0, dy: 0, only: outOnly, locked, snapped: '', clamped: false };
  const cap = aids.capInches * PX;
  const start = (m: { key: string; original: V }): V => (base?.[m.key] ? { x: Number(base[m.key].x), y: Number(base[m.key].y) } : m.original);
  const over = (s: number, ddx: number, ddy: number): number => {
    let worst = -Infinity;
    for (const m of moving) {
      const p = start(m);
      worst = Math.max(worst, Math.hypot(p.x + s * ddx - m.original.x, p.y + s * ddy - m.original.y) - cap);
    }
    return worst;
  };
  let ex = dx;
  let ey = dy;
  let clamped = false;
  // _clamp_pile_in_to_budget, for every moving model at once (a model already past its cap is left to the drop's check)
  if (over(1, dx, dy) > 1e-6 && over(0, dx, dy) <= 1e-6) {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2;
      if (over(mid, dx, dy) <= 1e-6) lo = mid;
      else hi = mid;
    }
    ex = dx * lo;
    ey = dy * lo;
    clamped = true;
  }
  let snapped = '';
  if (moving.length === 1) {
    const mv = moving[0];
    const model = ((state.units?.[mv.unitId]?.models ?? []) as Dict[]).find((q) => String(q.id ?? '') === mv.modelId);
    const owner = Number(state.units?.[unitId]?.owner ?? 0);
    const s0 = start(mv);
    let p: V = { x: s0.x + ex, y: s0.y + ey };
    if (model) {
      // _maybe_snap_to_b2b: the enemy model whose base edge is nearest, 0..0.6" beyond contact
      let best: { gap: number; at: V; uid: string } | null = null;
      for (const [uid, u] of Object.entries((state.units ?? {}) as Dict)) {
        if (!u || Number(u.owner ?? 0) === owner) continue;
        for (const em of (u.models ?? []) as Dict[]) {
          if (!em || em.alive === false || !em.position) continue;
          const gap = modelDistancePxState({ ...model, position: p }, em);
          if (gap >= 0 && gap <= PILEIN_SNAP_ZONE_INCHES * PX && (!best || gap < best.gap)) best = { gap, at: { x: Number(em.position.x), y: Number(em.position.y) }, uid };
        }
      }
      if (best) {
        const enemy = best;
        let q = p;
        // walk along the centre line until the bases just touch (+1 px, as Godot); ovals need a second step
        for (let i = 0; i < 4; i++) {
          const em = ((state.units[enemy.uid].models ?? []) as Dict[]).find((z) => z && z.alive !== false && z.position && Number(z.position.x) === enemy.at.x && Number(z.position.y) === enemy.at.y)!;
          const gap = modelDistancePxState({ ...model, position: q }, em);
          if (gap < 0.5 && gap >= 0) break;
          const vx = q.x - enemy.at.x;
          const vy = q.y - enemy.at.y;
          const len = Math.hypot(vx, vy) || 1;
          q = { x: q.x - (vx / len) * (gap - 1), y: q.y - (vy / len) * (gap - 1) };
        }
        // clamp the snapped point too
        const off = Math.hypot(q.x - mv.original.x, q.y - mv.original.y);
        if (off > cap) q = { x: mv.original.x + ((q.x - mv.original.x) / off) * cap, y: mv.original.y + ((q.y - mv.original.y) / off) * cap };
        p = q;
        snapped = enemy.uid;
      }
    }
    ex = p.x - s0.x;
    ey = p.y - s0.y;
  }
  return { dx: Math.round(ex * 100) / 100, dy: Math.round(ey * 100) / 100, only: outOnly, locked, snapped, clamped };
}
