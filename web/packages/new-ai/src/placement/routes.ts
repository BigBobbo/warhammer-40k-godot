// Routes for one model that cannot walk through walls: every point it can reach with its move, and
// the turns it takes to get there (03.01: a move is a series of straight lines whose lengths add up).
import { dist, PX } from '../facts/geometry.ts';
import type { Pt } from '../facts/geometry.ts';
import type { Model } from '../facts/world.ts';
import type { Ground, Spot } from './ground.ts';

const STEP = 1.25 * PX;
const AROUND = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]] as const;

export interface Reached { readonly spot: Spot; readonly inches: number; readonly path: readonly Spot[] }

export function reachable(g: Ground, m: Model, inches: number, rot: number): Reached[] {
  const start: Spot = { x: m.base.x, y: m.base.y, rot };
  if (rot !== m.base.rot && !g.free(m, start)) return [];
  const out: Reached[] = [{ spot: start, inches: 0, path: [start] }];
  // straight lines first: they are the shortest and cover open ground
  const best = new Map<string, Reached>();
  const key = (i: number, j: number): string => `${i},${j}`;
  best.set(key(0, 0), out[0]);
  const queue: { i: number; j: number; r: Reached }[] = [{ i: 0, j: 0, r: out[0] }];
  while (queue.length > 0) {
    let k = 0;
    for (let q = 1; q < queue.length; q++) if (queue[q].r.inches < queue[k].r.inches) k = q;
    const [{ i, j, r }] = queue.splice(k, 1);
    if (best.get(key(i, j)) !== r) continue;
    for (const [di, dj] of AROUND) {
      const ni = i + di;
      const nj = j + dj;
      const to: Spot = { x: start.x + ni * STEP, y: start.y + nj * STEP, rot };
      // pull the string tight: go straight from the last corner when nothing is in the way
      const corner = r.path.length > 1 ? r.path[r.path.length - 2] : r.path[0];
      const before = r.inches - (r.path.length > 1 ? dist(corner, r.spot) / PX : 0);
      const direct = before + dist(corner, to) / PX;
      const known = best.get(key(ni, nj));
      if (direct > inches || (known && known.inches <= direct + 1e-6)) continue;
      if (!known && !g.free(m, to)) { best.set(key(ni, nj), { spot: to, inches: -1, path: [] }); continue; }
      let next: Reached | null = null;
      if (g.leg(m, corner, to)) next = { spot: to, inches: direct, path: [...r.path.slice(0, Math.max(1, r.path.length - 1)), to] };
      else {
        const long = r.inches + dist(r.spot, to) / PX;
        if (long <= inches && (!known || known.inches > long) && g.leg(m, r.spot, to)) next = { spot: to, inches: long, path: [...r.path, to] };
      }
      if (!next) continue;
      best.set(key(ni, nj), next);
      queue.push({ i: ni, j: nj, r: next });
      out.push(next);
    }
  }
  return [...new Set(best.values())].filter((r) => r.inches >= 0);
}

/** The reached point nearest to `to`. */
export function nearest(all: readonly Reached[], to: Pt): Reached | null {
  let b: Reached | null = null;
  let d = Infinity;
  for (const r of all) { const x = dist(r.spot, to); if (x < d) { d = x; b = r; } }
  return b;
}
