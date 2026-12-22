// A whole-unit drag as engine MOVEMENT actions (Godot's UI does the same:
// begin the move, stage every model, confirm). Pure.

type Dict = { [key: string]: any };

/**
 * STAGE_MODEL_MOVE for every alive model of `unitId` shifted by (dx, dy) px,
 * leading model first (so no model is staged onto a team-mate that has not
 * moved yet), then CONFIRM_UNIT_MOVE; BEGIN_NORMAL_MOVE first when `begin`.
 */
export function unitMoveActions(state: Dict, unitId: string, dx: number, dy: number, begin: boolean): Dict[] {
  const u = state.units?.[unitId];
  if (!u) return [];
  const models = (Array.isArray(u.models) ? u.models : []).filter((m: Dict) => m && m.alive !== false && m.position);
  const proj = (m: Dict) => Number(m.position.x) * dx + Number(m.position.y) * dy;
  const ordered = [...models].sort((a: Dict, b: Dict) => proj(b) - proj(a));
  const out: Dict[] = [];
  if (begin) out.push({ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: unitId });
  for (const m of ordered) out.push({ type: 'STAGE_MODEL_MOVE', actor_unit_id: unitId, payload: { model_id: String(m.id), dest: [Number(m.position.x) + dx, Number(m.position.y) + dy], rotation: Number(m.rotation ?? 0) } });
  out.push({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: unitId });
  return out;
}
