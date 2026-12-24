// Snap to Contact's fallback (G5, AI4's app-turn finding): Godot's player Snap to Contact
// (ChargeController._on_auto_path_charge, flows.snapToContact) places each model on its own and can leave the unit
// in a formation the phase refuses as a whole — coherency broken, not every target in engagement range, a model that
// could end within 1" of a target and does not (11.04). Godot's other charge mover, AIDecisionMaker._compute_charge_move
// (@w40k/ai move/charge-move: the AI's charge, with its coherency and 11.04 repairs), builds a formation the phase
// takes; the board offers it when the per-model snap is refused, so a successful charge roll is never stranded.
import type { EngineContext } from "@w40k/engine/engine";
import {
  chargeTargetsFromMoves,
  pendingCharge,
} from "@w40k/engine/preview/charge";
import { createAiContext } from "@w40k/ai/context";
import type { AiContextOptions } from "@w40k/ai/context";
import { computeChargeMove } from "@w40k/ai/move/charge-move";
import { attachedCharacterIds } from "@w40k/engine/rules";
import { modelOverlapsAnyWallMemo } from "@w40k/engine/rules/wall-overlap";
import { modelDistance } from "@w40k/engine/geometry";
import type { Dict } from "./flows.ts";

/**
 * ChargeController._infer_11e_targets_from_moves (ISS-049): the charge targets an APPLY_CHARGE_MOVE carries in 11e —
 * the enemy units its models end engaged with (filtered by the phase's selectable list), set on the payload when there
 * are any (the phase then keeps them; with none it falls back to the declared targets).
 */
export function withInferredTargets(state: Dict, action: Dict): Dict {
  if (action.type !== "APPLY_CHARGE_MOVE") return action;
  const paths = (action.payload?.per_model_paths ?? {}) as Dict;
  const inferred = chargeTargetsFromMoves(
    state as never,
    String(action.actor_unit_id ?? ""),
    paths,
  );
  if (inferred.length === 0) return action;
  return {
    ...action,
    payload: { ...(action.payload ?? {}), target_unit_ids: inferred },
  };
}

/** A model's base radius in px (the larger base dimension for an oval: a conservative footprint). */
function radiusPx(m: Dict): number {
  const mm = Math.max(
    Number(m.base_mm ?? 32),
    Number(m.base_dimensions?.length ?? 0),
    Number(m.base_dimensions?.width ?? 0),
  );
  return (mm / 2 / 25.4) * 40;
}

const PX = 40;
const live = (m: Dict): boolean =>
  m.alive !== false && m.position !== null && m.position !== undefined;

/**
 * The AI's formation moves only the bodyguard's own models; an attached CHARACTER then rides by the first model's
 * delta (ChargePhase._charge_attached_character_changes) and can end out of coherency with the formation. Place each
 * attached character explicitly: base to base (0.3" gap) beside a formation model, within the roll, off every other
 * base, nearest a charge target first; `accept` (the phase's verdict) picks the first placement it takes.
 */
function placeAttachedCharacters(
  state: Dict,
  unitId: string,
  paths: Dict,
  rolled: number,
  targets: unknown[],
  accept: (paths: Dict) => boolean,
): Dict | null {
  const chars = attachedCharacterIds(unitId, state as never).map(String);
  if (chars.length === 0) return null;
  const units = (state.units ?? {}) as Dict;
  const own = units[unitId] as Dict;
  const ends: Array<{ x: number; y: number; r: number }> = [];
  for (const m of (own.models ?? []) as Dict[]) {
    if (!live(m)) continue;
    const p = paths[String(m.id)];
    const e =
      Array.isArray(p) && p.length
        ? p[p.length - 1]
        : [m.position.x, m.position.y];
    ends.push({ x: Number(e[0]), y: Number(e[1]), r: radiusPx(m) });
  }
  const blockers: Array<{ x: number; y: number; r: number }> = [...ends];
  for (const [uid, u] of Object.entries(units) as Array<[string, Dict]>) {
    if (uid === unitId || chars.includes(uid)) continue;
    for (const m of (u.models ?? []) as Dict[])
      if (live(m))
        blockers.push({
          x: Number(m.position.x),
          y: Number(m.position.y),
          r: radiusPx(m),
        });
  }
  const targetModels: Array<{ x: number; y: number; r: number }> = [];
  for (const t of targets)
    for (const m of ((units[String(t)] as Dict)?.models ?? []) as Dict[])
      if (live(m))
        targetModels.push({
          x: Number(m.position.x),
          y: Number(m.position.y),
          r: radiusPx(m),
        });
  const toTarget = (x: number, y: number, r: number): number =>
    Math.min(
      Infinity,
      ...targetModels.map((t) => Math.hypot(t.x - x, t.y - y) - t.r - r),
    );
  const out: Dict = { ...paths };
  for (const cid of chars) {
    for (const m of ((units[cid] as Dict)?.models ?? []) as Dict[]) {
      if (!live(m)) continue;
      const r = radiusPx(m);
      const sx = Number(m.position.x);
      const sy = Number(m.position.y);
      const spots: Array<{ x: number; y: number; d: number }> = [];
      for (const e of ends) {
        for (let k = 0; k < 24; k++) {
          const a = (k / 24) * Math.PI * 2;
          const x = e.x + Math.cos(a) * (e.r + r + 0.3 * PX);
          const y = e.y + Math.sin(a) * (e.r + r + 0.3 * PX);
          if (Math.hypot(x - sx, y - sy) > rolled * PX) continue;
          if (
            blockers.some((b) => Math.hypot(b.x - x, b.y - y) < b.r + r + 0.5)
          )
            continue;
          spots.push({ x, y, d: toTarget(x, y, r) });
        }
      }
      spots.sort((p, q) => p.d - q.d);
      const key = `${cid}:${String(m.id)}`;
      let placed = false;
      for (const s of spots.slice(0, 48)) {
        const trial = {
          ...out,
          [key]: [
            [sx, sy],
            [s.x, s.y],
          ],
        };
        if (!accept(trial)) continue;
        out[key] = trial[key];
        blockers.push({ x: s.x, y: s.y, r });
        ends.push({ x: s.x, y: s.y, r });
        placed = true;
        break;
      }
      if (!placed) return null;
    }
  }
  return out;
}

/**
 * The AI's charge move for `unitId` after its successful roll (pending_charges[unitId].distance): APPLY_CHARGE_MOVE
 * (per_model_paths, the inferred targets) + COMPLETE_UNIT_CHARGE, or null when it would not move (it skips). With
 * `accept` (the phase's verdict on an APPLY_CHARGE_MOVE), a formation the phase refuses because an attached CHARACTER
 * would ride out of coherency gets the character placed beside the formation instead.
 */
export function aiChargeMoveActions(
  ctx: EngineContext,
  state: Dict,
  unitId: string,
  accept?: (apply: Dict) => boolean,
): Dict[] | null {
  const pend = pendingCharge(state as never, unitId);
  const rolled = Number(pend.distance ?? 0);
  if (!(rolled > 0)) return null;
  const targets =
    ((pend.targets ?? []) as unknown[]).length > 0
      ? (pend.targets as unknown[])
      : ((pend.selectable_targets ?? []) as unknown[]);
  const player = Number(
    state.units?.[unitId]?.owner ?? state.meta?.active_player ?? 0,
  );
  // computeChargeMove reads only the engine, the game state, the terrain port and the log
  const c = createAiContext({
    mem: {} as AiContextOptions["mem"],
    data: {} as AiContextOptions["data"],
    abilityEffects: {} as AiContextOptions["abilityEffects"],
    engine: ctx,
    state: state as never,
  });
  let a: Dict;
  try {
    a = computeChargeMove(
      c,
      structuredClone(state),
      unitId,
      rolled,
      targets,
      player,
    ) as Dict;
  } catch {
    return null;
  }
  if (
    a.type !== "APPLY_CHARGE_MOVE" ||
    Object.keys((a.payload?.per_model_paths ?? {}) as Dict).length === 0
  )
    return null;
  const rot = a.payload.per_model_rotations
    ? { per_model_rotations: a.payload.per_model_rotations }
    : {};
  const build = (paths: Dict): Dict =>
    withInferredTargets(state, {
      type: "APPLY_CHARGE_MOVE",
      actor_unit_id: unitId,
      payload: { per_model_paths: paths, ...rot },
    });
  let apply = build(a.payload.per_model_paths as Dict);
  if (accept && !accept(apply)) {
    const paths = placeAttachedCharacters(
      state,
      unitId,
      a.payload.per_model_paths as Dict,
      rolled,
      targets,
      (p) => accept(build(p)),
    );
    if (paths) apply = build(paths);
  }
  return [apply, { type: "COMPLETE_UNIT_CHARGE", actor_unit_id: unitId }];
}

/** The 0-2 crossing points of two circles. */
function circleCross(ax: number, ay: number, ar: number, bx: number, by: number, br: number): Array<{ x: number; y: number }> {
  const d = Math.hypot(bx - ax, by - ay);
  if (d < 1e-6 || d > ar + br || d < Math.abs(ar - br)) return [];
  const a = (ar * ar - br * br + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, ar * ar - a * a));
  const mx = ax + (a * (bx - ax)) / d;
  const my = ay + (a * (by - ay)) / d;
  return [
    { x: mx + (h * (by - ay)) / d, y: my - (h * (bx - ax)) / d },
    { x: mx - (h * (by - ay)) / d, y: my + (h * (bx - ax)) / d },
  ];
}

/**
 * A compact charge formation (web, no Godot counterpart; G5's last resort): models nearest a target first, each to the
 * free spot nearest a charge target that it can reach in the roll — base to base with a target model, else 0.3"
 * beside an already placed model, so the unit ends one tight block (2" mates and the 9" envelope, 03.03). Attached
 * CHARACTERs are placed with the bodyguard (composite path keys). Off every other base and outside 2" of any
 * non-target enemy; a model with no such spot stays put. The phase still judges the result (trial).
 */
export function compactChargeMoveActions(
  ctx: EngineContext,
  state: Dict,
  unitId: string,
  refusal?: (apply: Dict) => string | null,
): Dict[] | null {
  const pend = pendingCharge(state as never, unitId);
  const rolled = Number(pend.distance ?? 0);
  const targets = ((pend.targets ?? []) as unknown[]).map(String);
  if (!(rolled > 0) || targets.length === 0) return null;
  const units = (state.units ?? {}) as Dict;
  const owner = Number(units[unitId]?.owner ?? 0);
  const group = [
    unitId,
    ...attachedCharacterIds(unitId, state as never).map(String),
  ];
  type Disc = { x: number; y: number; r: number };
  const disc = (m: Dict): Disc => ({
    x: Number(m.position.x),
    y: Number(m.position.y),
    r: radiusPx(m),
  });
  const tgt: Disc[] = [];
  const others: Disc[] = [];
  const hostile: Disc[] = [];
  const hostileModels: Dict[] = [];
  for (const [uid, u] of Object.entries(units) as Array<[string, Dict]>) {
    if (group.includes(uid)) continue;
    for (const m of (u.models ?? []) as Dict[]) {
      if (!live(m)) continue;
      others.push(disc(m));
      if (targets.includes(uid)) tgt.push(disc(m));
      else if (Number(u.owner ?? 0) !== owner) {
        hostile.push(disc(m));
        hostileModels.push(m);
      }
    }
  }
  if (tgt.length === 0) return null;
  const edge = (a: Disc, b: Disc): number =>
    Math.hypot(a.x - b.x, a.y - b.y) - a.r - b.r;
  const toTarget = (d: Disc): number => Math.min(...tgt.map((t) => edge(d, t)));
  // the true edge-to-edge distance to the nearest target model (oval / rectangular bases as the phase measures them)
  const targetModels: Dict[] = [];
  for (const t of targets) for (const m of ((units[t] as Dict)?.models ?? []) as Dict[]) if (live(m)) targetModels.push(m);
  // @w40k/engine/geometry measures inch positions (modelPosPx scales by 40): the state's px positions / PX
  const inchAt = (m: Dict, x: number, y: number): never => ({ ...m, position: { x: x / PX, y: y / PX } }) as never;
  const trueToTarget = (m: Dict, x: number, y: number): number =>
    Math.min(...targetModels.map((t) => modelDistance(inchAt(m, x, y), inchAt(t, Number(t.position.x), Number(t.position.y))) * PX));
  const movers: Array<{ key: string; d: Disc; m: Dict; kws: unknown[] }> = [];
  for (const uid of group) {
    const kws = ((units[uid] as Dict)?.meta?.keywords ?? []) as unknown[];
    for (const m of ((units[uid] as Dict)?.models ?? []) as Dict[])
      if (live(m))
        movers.push({
          key: uid === unitId ? String(m.id) : `${uid}:${String(m.id)}`,
          d: disc(m),
          m,
          kws,
        });
  }
  movers.sort((a, b) => toTarget(a.d) - toTarget(b.d));
  const reach = rolled * PX - 1;
  const build = (order: typeof movers): Dict | null => {
    const placed: Disc[] = [];
    const paths: Dict = {};
    for (const { key, d, m, kws } of order) {
      const start = trueToTarget(m, d.x, d.y);
      let best: Disc | null = null;
      let bestScore = Infinity;
      const consider = (x: number, y: number): void => {
        const c = { x, y, r: d.r };
        if (Math.hypot(x - d.x, y - d.y) > reach) return;
        if (
          others.some((o) => edge(c, o) < 0.5) ||
          placed.some((o) => edge(c, o) < 0.5)
        )
          return;
        // never within Engagement Range (2") of a non-target enemy: the discs decide clear cases, the true shapes the
        // band where a legal spot can be a sliver between a target's ER and a non-target's (G5, phone t7)
        for (let hi = 0; hi < hostile.length; hi++) {
          const e = edge(c, hostile[hi]!);
          if (e < 2 * PX - 3) return;
          if (e <= 2 * PX + 3) {
            const hm = hostileModels[hi]!;
            if (modelDistance(inchAt(m, x, y), inchAt(hm, Number(hm.position.x), Number(hm.position.y))) <= 2.0 + 0.003) return;
          }
        }
        if (toTarget(c) >= start + 2 * PX) return;
        const tt = trueToTarget(m, x, y);
        if (tt >= start || tt >= bestScore) return;
        if (
          modelOverlapsAnyWallMemo(
            ctx,
            state as never,
            m,
            { x, y },
            Number(m.rotation ?? 0),
            kws,
          )
        )
          return;
        {
          bestScore = tt;
          best = c;
        }
      };
      // base to base, else within 1" of a target model (11.04: a model that can end within 1" must), else just inside
      // engagement range (2"): a roll that only reaches engagement range still engages (G5, AI4's strict gate)
      for (const t of tgt)
        for (const gap of [1, 0.5 * PX, 0.95 * PX, 1.45 * PX, 1.9 * PX])
          for (let k = 0; k < 96; k++)
            consider(
              t.x + Math.cos((k / 96) * Math.PI * 2) * (t.r + d.r + gap),
              t.y + Math.sin((k / 96) * Math.PI * 2) * (t.r + d.r + gap),
            );
      // the slivers: just inside a target model's ER where it meets just outside a non-target's (circle intersections)
      for (const t of tgt)
        for (const h of hostile) {
          if (Math.hypot(t.x - h.x, t.y - h.y) > t.r + h.r + 2 * d.r + 4 * PX + 2) continue;
          for (const ein of [1.97, 1.985])
            for (const oin of [2.006, 2.012])
              for (const q of circleCross(t.x, t.y, t.r + d.r + ein * PX, h.x, h.y, h.r + d.r + oin * PX)) consider(q.x, q.y);
        }
      for (const p of placed)
        for (let k = 0; k < 24; k++)
          consider(
            p.x + Math.cos((k / 24) * Math.PI * 2) * (p.r + d.r + 0.3 * PX),
            p.y + Math.sin((k / 24) * Math.PI * 2) * (p.r + d.r + 0.3 * PX),
          );
      const end: Disc = best ?? d;
      placed.push(end);
      if (best)
        paths[key] = [
          [d.x, d.y],
          [end.x, end.y],
        ];
    }
    if (Object.keys(paths).length === 0) return null;
    return withInferredTargets(state, {
      type: "APPLY_CHARGE_MOVE",
      actor_unit_id: unitId,
      payload: { per_model_paths: paths },
    });
  };
  // the phase's 11.04 verdict names the models that could have ended within 1" of a target: place them first, retry
  let order = movers;
  let apply = build(order);
  for (let i = 0; apply && refusal && i < 6; i++) {
    const why = refusal(apply);
    if (why === null) break;
    const first = new Set(
      [...why.matchAll(/Model (\S+) could end within 1"/g)].map((x) => x[1]),
    );
    if (first.size === 0) break;
    order = [
      ...order.filter((x) => first.has(x.key)),
      ...order.filter((x) => !first.has(x.key)),
    ];
    apply = build(order);
  }
  return apply
    ? [apply, { type: "COMPLETE_UNIT_CHARGE", actor_unit_id: unitId }]
    : null;
}
