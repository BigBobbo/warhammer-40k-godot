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
import { fightEffectiveMoveCap } from '@w40k/engine/phases/fight';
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

/** Whether the drag by (dx, dy) over `only` is a legal move (the caller's engine check: the drop / the draft). */
export type FightDragLegal = (dx: number, dy: number, only: ReadonlySet<string> | null) => boolean;

/**
 * The pile-in / consolidate drag of `unitId` by (dx, dy) over `only` (flows group keys; null = the unit and its
 * attached characters), from `base` (the drafted positions; missing = where the model stands). `pivotCost` (draft key ->
 * inches): FightController._effective_pile_in_cap_inches — a pivoted model's cap is the unit's cap less its pivot cost.
 */
export function fightDragAdjust(ctx: EngineContext, state: Dict, unitId: string, kind: 'pile_in' | 'consolidate', base: FightMoveDraft | null, dx: number, dy: number, only: ReadonlySet<string> | null, pivotCost: { readonly [key: string]: number } | null = null, legal: FightDragLegal | null = null): FightDragAdjust {
  const aids = fightMoveAids(ctx, state, unitId, kind, null);
  if (!aids) return { dx, dy, only, locked: [], snapped: '', clamped: false };
  const picked = aids.models.filter((m) => !only || only.has(`${m.unitId}/${m.modelId}`));
  const locked = picked.filter((m) => m.locked).map((m) => m.key);
  const moving = picked.filter((m) => !m.locked);
  const outOnly = locked.length ? new Set(moving.map((m) => `${m.unitId}/${m.modelId}`)) : only;
  if (moving.length === 0) return { dx: 0, dy: 0, only: outOnly, locked, snapped: '', clamped: false };
  const capOf = (m: { key: string }): number => Math.max(0, aids.capInches - (pivotCost?.[m.key] ?? 0)) * PX;
  const start = (m: { key: string; original: V }): V => (base?.[m.key] ? { x: Number(base[m.key].x), y: Number(base[m.key].y) } : m.original);
  const over = (s: number, ddx: number, ddy: number): number => {
    let worst = -Infinity;
    for (const m of moving) {
      const p = start(m);
      worst = Math.max(worst, Math.hypot(p.x + s * ddx - m.original.x, p.y + s * ddy - m.original.y) - capOf(m));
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
        const cap = capOf(mv);
        if (off > cap) q = { x: mv.original.x + ((q.x - mv.original.x) / off) * cap, y: mv.original.y + ((q.y - mv.original.y) / off) * cap };
        // Y1 cf_g01 #769 (Warbikers C's 75 mm oval, 0.6" from a Custodian Guard behind a wall): the board measures the
        // contact on the oval itself (Godot's snap takes the base as a circle of base_mm / 2, so its pull is shorter), and
        // the full pull put the model into the wall and the enemy base, where the drop the player made was legal. The snap
        // is an aid, not a rule: it is kept only when it does not turn a legal drop into an illegal one.
        const r2 = (z: number): number => Math.round(z * 100) / 100;
        if (!legal || legal(r2(q.x - s0.x), r2(q.y - s0.y), outOnly) || !legal(r2(p.x - s0.x), r2(p.y - s0.y), outOnly)) {
          p = q;
          snapped = enemy.uid;
        }
      }
    }
    ex = p.x - s0.x;
    ey = p.y - s0.y;
  }
  return { dx: Math.round(ex * 100) / 100, dy: Math.round(ey * 100) / 100, only: outOnly, locked, snapped, clamped };
}

// ------------------------------------------------------------------ pivots (Z2 gap row 59)
// FightController._rotate_pile_in_model_by_angle / _start_model_rotation_pile_in .. _end_model_rotation_pile_in: a
// non-round base turned in the pile-in / consolidate draft pays the pivot cost out of the 3" cap
// (_effective_pile_in_cap_inches = cap - _pivot_cost_inches), and _enforce_effective_cap_after_pivot pulls an
// already-moved model back along its move line to the reduced cap. The turns go out as the action's `rotations`.

/** The model a fight-move draft key names (`i` the unit's model i, `uid:i` an attached character's). */
export function fightDraftModel(state: Dict, unitId: string, key: string): { unitId: string; model: Dict } | null {
  const sep = key.indexOf(':');
  const uid = sep < 0 ? unitId : key.slice(0, sep);
  const model = (state.units?.[uid]?.models ?? [])[Number(sep < 0 ? key : key.slice(sep + 1))] as Dict | undefined;
  return model && model.alive !== false ? { unitId: uid, model } : null;
}

/** The draft key of model `modelId` of unit `src` (the piling unit or one of its attached characters), '' if none. */
export function fightDraftKeyOf(state: Dict, unitId: string, src: string, modelId: string): string {
  const i = ((state.units?.[src]?.models ?? []) as Dict[]).findIndex((m) => String(m?.id ?? '') === modelId);
  if (i < 0) return '';
  return src === unitId ? String(i) : `${src}:${i}`;
}

/** Inches each turned model's cap loses (FightPhase._fight_effective_move_cap: the pivot cost, once a facing changed). */
export function fightPivotCosts(ctx: EngineContext, state: Dict, unitId: string, rotations: { readonly [key: string]: number }): { [key: string]: number } {
  const out: { [key: string]: number } = {};
  for (const [key, rot] of Object.entries(rotations)) {
    const r = fightDraftModel(state, unitId, key);
    if (!r) continue;
    const unit = state.units[r.unitId];
    const cost = fightEffectiveMoveCap(ctx, state as never, unit, r.model, {}, key) - fightEffectiveMoveCap(ctx, state as never, unit, r.model, { [key]: rot }, key);
    if (cost > 1e-9) out[key] = cost;
  }
  return out;
}

/** _enforce_effective_cap_after_pivot: the drafted model `key` held inside its cap after its turn (a new draft, or the same one). */
export function clampAfterPivot(ctx: EngineContext, state: Dict, unitId: string, kind: 'pile_in' | 'consolidate', draft: FightMoveDraft, rotations: { readonly [key: string]: number }, key: string): FightMoveDraft {
  const at = draft[key];
  const r = fightDraftModel(state, unitId, key);
  const aids = fightMoveAids(ctx, state, unitId, kind, null);
  if (!at || !r || !aids || !r.model.position) return draft;
  const o = { x: Number(r.model.position.x), y: Number(r.model.position.y) };
  const cap = Math.max(0, aids.capInches - (fightPivotCosts(ctx, state, unitId, { [key]: rotations[key] ?? Number(r.model.rotation ?? 0) })[key] ?? 0));
  const d = Math.hypot(Number(at.x) - o.x, Number(at.y) - o.y);
  if (d / PX <= cap + 0.02) return draft;
  const c = { x: Math.round((o.x + ((Number(at.x) - o.x) / d) * cap * PX) * 100) / 100, y: Math.round((o.y + ((Number(at.y) - o.y) / d) * cap * PX) * 100) / 100 };
  console.info(`[board] FightController: Pivot cost clamped ${key} move to ${cap.toFixed(1)}"`);
  return { ...draft, [key]: c };
}

/**
 * FightController get_pile_in_movements / get_pile_in_rotations from a draft whose entries may carry the model's new
 * facing (`rotation`): `movements` holds the placed models (a model only turned where it stands is not a movement),
 * `rotations` the turned ones — the PILE_IN / CONSOLIDATE payload Godot's Confirm sends.
 */
export function splitFightDraft(state: Dict, unitId: string, draft: { readonly [key: string]: { x: number; y: number; rotation?: number } }): { movements: Dict; rotations: Dict } {
  const movements: Dict = {};
  const rotations: Dict = {};
  for (const [key, e] of Object.entries(draft)) {
    const turned = typeof e.rotation === 'number';
    if (turned) rotations[key] = e.rotation;
    const p = fightDraftModel(state, unitId, key)?.model.position;
    const still = !!p && Math.hypot(Number(e.x) - Number(p.x), Number(e.y) - Number(p.y)) <= 0.01;
    if (!(turned && still)) movements[key] = { x: Number(e.x), y: Number(e.y) };
  }
  return { movements, rotations };
}
