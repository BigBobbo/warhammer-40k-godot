// Guides for deployment: places that are often worth a look. They only add places to the list. They never score one,
// and never take another place off the list (.llm/new-ai-phase-models.md, addition 3).
import { gridOf, SAFE } from '../facts/danger.ts';
import type { DangerGrid } from '../facts/danger.ts';
import { dist, inPolygon, pointToPolygon, PX } from '../facts/geometry.ts';
import type { Pt } from '../facts/geometry.ts';
import { isAircraft, side } from '../facts/world.ts';
import type { Body, World } from '../facts/world.ts';
import { other } from '../position.ts';
import type { Seat } from '../position.ts';
import type { Look } from './types.ts';

/** From how close each cell can be seen from the zone of `seat`, once its units have moved `inches` further. */
const seenAfter = new WeakMap<DangerGrid, Map<string, Uint8Array>>();
function viewFrom(w: World, seat: Seat, inches: number): Uint8Array {
  const grid = gridOf(w.table);
  let m = seenAfter.get(grid);
  if (!m) seenAfter.set(grid, (m = new Map()));
  const zone = w.table.zones[seat];
  const key = `${zone.map((p) => `${p.x},${p.y}`).join(' ')}|${inches}`;
  let v = m.get(key);
  if (!v) {
    const from: number[] = [];
    for (let j = 0; j < grid.h; j += 2) for (let i = (j / 2) % 2; i < grid.w; i += 2) {
      const c = j * grid.w + i;
      const p = grid.middle(c);
      if (inPolygon(p, zone) || pointToPolygon(p, zone) <= inches * PX) from.push(c);
    }
    m.set(key, (v = grid.seenFrom(from)));
  }
  return v;
}

/** For one unit, given its places on the grid: the places the guides point at. */
export function setupGuides(look: Look, zone: readonly Pt[]): (b: Body, spots: readonly Pt[]) => { at: Pt; guide: string }[] {
  const { world, seat } = look;
  const { table } = world;
  const grid = gridOf(table);
  const foe = other(seat);
  // how far the enemy's first move goes: that of its fastest unit with guns that is not an aircraft
  const inches = Math.round(Math.max(5, ...side(world, foe).filter((f) => !isAircraft(f) && f.stats.ranged.length > 0).map((f) => f.stats.move)));
  const now = viewFrom(world, foe, 0);
  const later = viewFrom(world, foe, inches);
  const goals = table.objectives.filter((o) => o.home !== seat && o.home !== foe);
  const homes = table.objectives.filter((o) => o.home === seat);
  const at = (p: Pt): number => grid.cell(p.x, p.y);
  const toGoal = (p: Pt): number => Math.min(...goals.map((o) => dist(p, o.at)), 1e6);
  const front = (p: Pt): number => pointToPolygon(p, table.zones[foe]);
  const least = (list: readonly Pt[], f: (p: Pt) => number): Pt | null => { let best: Pt | null = null; let low = Infinity; for (const p of list) { const v = f(p); if (v < low) { low = v; best = p; } } return best; };
  return (b, spots) => {
    const out: { at: Pt; guide: string }[] = [];
    const add = (guide: string, p: Pt | null): void => { if (p) out.push({ at: p, guide }); };
    add('out of sight after its first move, near an objective', least(spots.filter((p) => later[at(p)] === SAFE), toGoal));
    add('out of sight at the start, near an objective', least(spots.filter((p) => now[at(p)] === SAFE), toGoal));
    // 13.09: hidden units are not seen from more than 15"
    add('in dark ground, out of 15" of its first move', least(spots.filter((p) => later[at(p)] > 15 && table.inTerrain({ ...b.models[0].base, x: p.x, y: p.y }, true)), toGoal));
    add('as far forward as it goes', least(spots, front));
    if (b.oc > 0) for (const o of homes) add('on the home objective, out of sight if it can be', least(spots.filter((p) => table.toObjective({ ...b.models[0].base, x: p.x, y: p.y }, o) <= 0), (p) => (later[at(p)] === SAFE ? 0 : 1e5 - 100 * later[at(p)]) + dist(p, o.at)));
    // a gun line: sees the most objectives from as far back as its range allows
    const range = Math.max(0, ...b.stats.ranged.map((c) => c.weapon.range));
    if (range >= 24) add('looks over the most objectives', least(spots, (p) => -goals.filter((o) => grid.row(at(o.at))[at(p)] === 1 && dist(p, o.at) <= range * PX).length * 1e4 - front(p)));
    return out.filter((x) => inPolygon(x.at, zone));
  };
}
