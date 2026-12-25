// snapshot.gd (40k/tools/llm_commander/snapshot.gd): the commander-view board (positions in inches,
// OC per objective, units), shared by the LLM commander (plan-game.ts) and the LLM critic
// (critic-collect.ts).
import { getLevelOfControl, missionState, terrainPiecesFromPx } from '@w40k/engine/missions';
import { isUnitEngaged } from '@w40k/engine/targeting';
import { PHASE_NAMES, UnitStatus } from '@w40k/engine/state';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped Godot state
type Dict = { [key: string]: any };

export const snapped = (v: number): number => Math.floor(v / 0.1 + 0.5) * 0.1; // snappedf(v, 0.1)
export const r1 = (v: number): number => Number(snapped(v).toFixed(1));

/** snapshot.gd: the commander-view board (positions in inches, OC per objective, units). */
export function snapshot(state: Dict, ctx: unknown): Dict {
  const meta = state.meta ?? {};
  const players = state.players ?? {};
  const phase = Math.trunc(Number(meta.phase ?? 0));
  const ms = missionState(state) as Dict;
  const removed = new Set<string>([...((ms.removed_objectives ?? []) as string[]), ...((ms.burned_objectives_arr ?? []) as string[])]);
  const features = terrainPiecesFromPx(state.board?.terrain_features ?? state.board?.terrain ?? []);
  const snap: Dict = {
    round: Math.trunc(Number(meta.battle_round ?? 1)),
    phase: phase >= 0 && phase < PHASE_NAMES.length ? PHASE_NAMES[phase] : String(phase),
    active_player: Math.trunc(Number(meta.active_player ?? 1)),
    vp: { p1: Math.trunc(Number(players['1']?.vp ?? 0)), p2: Math.trunc(Number(players['2']?.vp ?? 0)) },
    cp: { p1: Math.trunc(Number(players['1']?.cp ?? 0)), p2: Math.trunc(Number(players['2']?.cp ?? 0)) },
    objectives: [] as Dict[],
    units: [] as Dict[],
  };
  const units = (state.units ?? {}) as Dict;
  for (const obj of (state.board?.objectives ?? []) as Dict[]) {
    const oid = String(obj.id ?? '');
    if (removed.has(oid)) continue;
    const p = obj.position ?? { x: 0, y: 0 };
    const loc = getLevelOfControl(obj, state, ctx as never, features, units);
    snap.objectives.push({
      id: oid, pos_inches: [r1(Number(p.x) / 40), r1(Number(p.y) / 40)], designation: String(obj.designation ?? ''),
      oc_p1: Math.trunc(loc[1]), oc_p2: Math.trunc(loc[2]), holder: Math.trunc(Number(ms.objective_control_state?.[oid] ?? 0)),
    });
  }
  for (const [uid, u] of Object.entries<Dict>(units)) {
    if ((u.meta?.keywords ?? []).includes('UNKNOWN')) continue; // GameState.is_placeholder_unit
    const models = (u.models ?? []) as Dict[];
    let alive = 0, wl = 0, cx = 0, cy = 0, npos = 0;
    for (const m of models) {
      if (m.alive === false) continue;
      alive += 1;
      wl += Math.trunc(Number(m.current_wounds ?? m.wounds ?? 1));
      if (m.position != null) {
        cx += Number(m.position.x);
        cy += Number(m.position.y);
        npos += 1;
      }
    }
    const st = Math.trunc(Number(u.status ?? 0));
    const embarked = u.embarked_in != null;
    const inRes = st === UnitStatus.IN_RESERVES || st === UnitStatus.UNDEPLOYED;
    const engaged = alive > 0 && npos > 0 && !inRes && !embarked && isUnitEngaged(uid, state);
    const row: Dict = { id: uid, name: String(u.meta?.display_name ?? u.meta?.name ?? uid), owner: Math.trunc(Number(u.owner ?? 0)), alive, total: models.length, wounds_left: wl };
    if (inRes) row.in_reserve = true;
    if (engaged) row.engaged = true;
    if (npos > 0) row.centroid_inches = [r1(cx / npos / 40), r1(cy / npos / 40)];
    if (embarked) row.embarked_in = String(u.embarked_in);
    snap.units.push(row);
  }
  return snap;
}

