// RulesEngine.get_grenade_eligible_targets (RulesEngine.gd:17537): the enemy
// units a GRENADE / EXPLOSIVES thrower may name, as the AI's grenade heuristic
// (AIDecisionMaker.evaluate_grenade_usage) asks for them. Added for the AI port
// (session AI1, Phase 4.1) as an engine query; nothing in the engine calls it.
//
// GODOT DEFECT (copied as-is): the docstring says "within 8\" and visible", but
// the body only compares model CENTRES (Vector2.distance_to, float32) against
// 8" = 320 px — no line of sight, no base sizes, engaged targets included. The
// stratagem's own target list (StratagemManager.get_stratagem_enemy_targets
// 'explosives', src/stratagems/core/shooting-command.ts) is the rules-true one.
// A model whose position is missing or exactly (0, 0) is skipped
// (_get_model_position returns Vector2.ZERO for both).

import { dist, vec, type V } from '../compat/f32.ts';

type Dict = { [key: string]: any };

export interface GrenadeTarget {
  unit_id: string;
  unit_name: unknown;
  model_count: number;
}

/** RulesEngine._get_model_position: Vector2 of position (dict or {x,y}), ZERO when missing. */
function modelPos(model: Dict): V {
  const p = model.position;
  if (p === null || p === undefined || typeof p !== 'object') return vec(0, 0);
  return vec(Number(p.x ?? 0), Number(p.y ?? 0));
}

const isZero = (v: V): boolean => v.x === 0 && v.y === 0;
const alive = (m: Dict): boolean => m.alive === undefined || m.alive === null ? true : Boolean(m.alive);

/** get_grenade_eligible_targets(actor_unit_id, board) -> [{unit_id, unit_name, model_count}] in board order. */
export function getGrenadeEligibleTargets(actorUnitId: string, board: Dict): GrenadeTarget[] {
  const eligible: GrenadeTarget[] = [];
  const units: Dict = board.units ?? {};
  const actor: Dict | undefined = units[actorUnitId];
  if (actor === undefined || actor === null || Object.keys(actor).length === 0) return eligible;
  const actorOwner = actor.owner ?? 0;
  const rangePx = 8 * 40.0; // Measurement.inches_to_px(8)
  for (const tid of Object.keys(units)) {
    const target: Dict = units[tid];
    if ((target.owner ?? 0) === actorOwner) continue;
    if (target.attached_to !== undefined && target.attached_to !== null) continue;
    let aliveCount = 0;
    for (const m of (target.models ?? []) as Dict[]) if (alive(m)) aliveCount += 1;
    if (aliveCount === 0) continue;
    let ok = false;
    for (const am of (actor.models ?? []) as Dict[]) {
      if (!alive(am)) continue;
      const ap = modelPos(am);
      if (isZero(ap)) continue;
      for (const tm of (target.models ?? []) as Dict[]) {
        if (!alive(tm)) continue;
        const tp = modelPos(tm);
        if (isZero(tp)) continue;
        if (dist(ap, tp) <= rangePx) {
          ok = true;
          break;
        }
      }
      if (ok) break;
    }
    if (ok) {
      const meta: Dict = target.meta ?? {};
      const name = Object.hasOwn(meta, 'display_name') ? meta.display_name : Object.hasOwn(meta, 'name') ? meta.name : tid;
      eligible.push({ unit_id: tid, unit_name: name, model_count: aliveCount });
    }
  }
  return eligible;
}
