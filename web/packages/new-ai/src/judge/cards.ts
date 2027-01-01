// What a secondary card would score if the turn ended with the board like this. Cards whose points
// cannot be read from the board (actions, kills already made) are left to the experts and the engine.
import { hypot, PX, inPolygon } from '../facts/geometry.ts';
import { centre, isAircraft, side } from '../facts/world.ts';
import type { Body, World } from '../facts/world.ts';
import { other } from '../position.ts';
import type { Dict, Seat } from '../position.ts';

const counts = (b: Body): boolean => b.where === 'table' && !b.shocked && !isAircraft(b);
const whollyIn = (b: Body, poly: readonly { x: number; y: number }[]): boolean => poly.length > 2 && b.models.every((m) => inPolygon(m.base, poly));

/** Expected points of the card's best matching condition. `now`: who controls each objective. */
export function cardValue(card: Dict, w: World, seat: Seat, now: readonly number[]): number {
  const rules = (card.scoring_11e ?? card.scoring ?? {}) as Dict;
  let best = 0;
  let sum = 0;
  for (const c of (rules.conditions ?? []) as Dict[]) {
    if (c.mode && card.mode && c.mode !== card.mode) continue;
    if (c.timing === 'opponent_turn') continue;
    const n = conditionCount(String(c.check), c, card, w, seat, now);
    if (n <= 0) continue;
    const vp = Math.min(Number(c.vp_max ?? 5), Number(c.vp ?? 0) * (c.per_count ? n : 1));
    if (c.cumulative) sum += vp;
    else best = Math.max(best, vp);
  }
  return Math.min(5, best + sum);
}

function conditionCount(check: string, c: Dict, card: Dict, w: World, seat: Seat, now: readonly number[]): number {
  const foe = other(seat);
  const need = Number(c.params?.count ?? 1);
  const mine = side(w, seat).filter(counts);
  const held = (f: (i: number) => boolean): number => now.filter((o, i) => o === seat && f(i)).length;
  const obj = w.table.objectives;
  switch (check) {
    case 'units_wholly_in_opponent_deployment_zone': return mine.filter((b) => whollyIn(b, w.table.zones[foe])).length;
    case 'presence_in_table_quarters': {
      const mid = { x: w.table.width / 2, y: w.table.height / 2 };
      const q = new Set<string>();
      for (const b of mine) {
        const p = centre(b);
        if (b.models.every((m) => hypot(m.base.x - mid.x, m.base.y - mid.y) > 6 * PX + m.base.r) && b.models.every((m) => m.base.x > mid.x === p.x > mid.x && m.base.y > mid.y === p.y > mid.y)) q.add(`${p.x > mid.x}${p.y > mid.y}`);
      }
      return q.size >= need ? 1 : 0;
    }
    case 'more_units_wholly_in_no_mans_land_than_opponent': {
      const inNml = (s: Seat): number => side(w, s).filter(counts).filter((b) => b.models.every((m) => !inPolygon(m.base, w.table.zones[1]) && !inPolygon(m.base, w.table.zones[2]))).length;
      return inNml(seat) > inNml(foe) ? 1 : 0;
    }
    case 'control_objectives_in_own_deployment_zone': return held((i) => obj[i].home === seat) >= need ? 1 : 0;
    case 'control_objectives_in_no_mans_land': return held((i) => obj[i].noMansLand) >= need ? 1 : 0;
    case 'control_tempting_target': return held((i) => obj[i].id === String(card.mission_data?.objective_id ?? card.mission_data?.tempting_target ?? '')) > 0 ? 1 : 0;
    case 'control_center_objective':
    case 'control_central_objective': return held((i) => obj[i].central) > 0 ? 1 : 0;
    case 'control_enemy_home_objective': return held((i) => obj[i].home === foe) > 0 ? 1 : 0;
    case 'holds_enemy_home_or_each_expansion': {
      const each = obj.flatMap((o, i) => (o.noMansLand && !o.central ? [i] : []));
      return held((i) => obj[i].home === foe) > 0 || (each.length > 0 && each.every((i) => now[i] === seat)) ? 1 : 0;
    }
    case 'enemy_units_destroyed_this_turn':
    case 'enemy_unit_destroyed_this_turn': return w.kills[seat];
    default: return 0;
  }
}
