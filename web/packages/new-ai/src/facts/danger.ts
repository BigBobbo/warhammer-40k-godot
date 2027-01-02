// The danger map: from how close an enemy unit could shoot at each spot of the board after its next move.
// Terrain never changes, so who sees whom is worked out once per game (a grid of 1", row by row, only the rows asked for).
// Units only move in their own turn, so a unit's map is made once and kept while it stands where it stands.
// Looking up a spot is then a read from a table. Left out: advancing with [ASSAULT] guns, and units in the way.
import { halfSpan, inPolygon, pointToPolygon, PX } from './geometry.ts';
import type { Pt } from './geometry.ts';
import type { Table } from './table.ts';
import { has, isAircraft } from './world.ts';
import type { Body } from './world.ts';

/** Further than any gun reaches: cannot be seen from anywhere the unit can get to. */
export const SAFE = 255;
const FAR = SAFE;
const WALKS = ['INFANTRY', 'BEASTS', 'SWARM', 'MOBILE'];
/** Steps of the flood: 16 directions, so that a way round is at most 3% too long. */
const STEPS = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1], [2, 1], [1, 2], [-1, 2], [-2, 1], [-2, -1], [-1, -2], [1, -2], [2, -1]].map(([x, y]) => ({ x, y, d: Math.hypot(x, y) }));

interface Wall { readonly group: number; readonly area: boolean; /** ax, ay, bx, by of every edge, inches, the same way round for all. */ readonly edges: Float64Array; readonly inside: Uint8Array }

export class DangerGrid {
  readonly w: number;
  readonly h: number;
  private walls: Wall[] = [];
  /** For each cell, 1 per sight row already worked out: which cells it sees. */
  private readonly rows: (Uint8Array | undefined)[] = [];
  private readonly blocked = new Map<number, Uint8Array>();
  private readonly maps = new Map<string, Uint8Array>();
  private readonly reached = new Map<string, Uint16Array[]>();
  /** Not the table itself: a grid outlives its game (`boards`), and the table holds on to everything worked out about that game. */
  private readonly blockers: ReturnType<Table['blockers']>;

  constructor(table: Table) {
    this.blockers = table.blockers();
    this.w = Math.ceil(table.width / PX);
    this.h = Math.ceil(table.height / PX);
    const groups = new Map<string, number>();
    const cells = this.w * this.h;
    const inGroup: Uint8Array[] = [];
    for (const p of this.blockers) {
      if (!p.area && !p.dense) continue;
      const inside = new Uint8Array(cells);
      for (let c = 0; c < cells; c++) if (inPolygon(this.middle(c), p.poly)) inside[c] = 1;
      let g = -1;
      if (p.area) {
        g = groups.get(p.group) ?? groups.size;
        groups.set(p.group, g);
        const all = (inGroup[g] ??= new Uint8Array(cells));
        for (let c = 0; c < cells; c++) all[c] |= inside[c];
      }
      const edges = new Float64Array(p.poly.length * 4);
      const area = p.poly.reduce((q, a, i) => { const b = p.poly[(i + 1) % p.poly.length]; return q + a.x * b.y - b.x * a.y; }, 0);
      const poly = area > 0 ? p.poly : [...p.poly].reverse();
      poly.forEach((a, i) => { const b = poly[(i + 1) % poly.length]; edges.set([a.x / PX, a.y / PX, b.x / PX, b.y / PX], i * 4); });
      this.walls.push({ group: g, area: p.area, edges, inside });
    }
    // 13.10: an area does not block the sight of, or to, whoever is within it (all its linked parts)
    this.walls = this.walls.map((x) => (x.area ? { ...x, inside: inGroup[x.group] } : x));
  }

  middle(c: number): Pt { return { x: ((c % this.w) + 0.5) * PX, y: (Math.floor(c / this.w) + 0.5) * PX }; }
  cell(x: number, y: number): number {
    const i = x <= 0 ? 0 : Math.min(this.w - 1, Math.floor(x / PX));
    const j = y <= 0 ? 0 : Math.min(this.h - 1, Math.floor(y / PX));
    return j * this.w + i;
  }

  /** Which cells the cell sees (06.01, 13.10, 13.11). */
  row(s: number): Uint8Array {
    const known = this.rows[s];
    if (known) return known;
    const { w, h } = this;
    const out = new Uint8Array(w * h).fill(1);
    const sx = (s % w) + 0.5;
    const sy = Math.floor(s / w) + 0.5;
    for (const wall of this.walls) {
      if (wall.inside[s] === 1) continue;
      const { edges, inside } = wall;
      for (let e = 0; e < edges.length; e += 4) {
        const cx = edges[e] - sx, cy = edges[e + 1] - sy, dx = edges[e + 2] - sx, dy = edges[e + 3] - sy;
        // the cells behind this edge: between the two lines from the cell through its ends, on the far side
        const turn = cx * dy - cy * dx;
        // only the edges facing the viewer: whatever is behind a far edge is behind a near one too
        if (turn >= 0) continue;
        const k = -1;
        const ex = dx - cx, ey = dy - cy;
        const j0 = cy < 0 || dy < 0 ? 0 : Math.max(0, Math.ceil(Math.min(cy, dy) + sy - 0.5));
        const j1 = cy > 0 || dy > 0 ? h - 1 : Math.min(h - 1, Math.floor(Math.max(cy, dy) + sy - 0.5));
        for (let j = j0; j <= j1; j++) {
          const ty = j + 0.5 - sy;
          // three straight lines cut a stretch out of this row of cells: p * x < q for each of them
          let lo = -sx, hi = w - sx;
          // (a line of sight right through a corner belongs to one of its two edges: hence the hair)
          let p = k * cy, q = k * cx * ty + 1e-7;
          if (p > 0) hi = Math.min(hi, q / p); else if (p < 0) lo = Math.max(lo, q / p); else if (q <= 0) continue;
          p = -k * dy; q = -k * ty * dx;
          if (p > 0) hi = Math.min(hi, q / p); else if (p < 0) lo = Math.max(lo, q / p); else if (q <= 0) continue;
          p = -k * ey; q = -k * (ex * (ty - cy) + ey * cx);
          if (p > 0) hi = Math.min(hi, q / p); else if (p < 0) lo = Math.max(lo, q / p); else if (q <= 0) continue;
          const i1 = Math.min(w - 1, Math.ceil(hi + sx - 0.5) - 1);
          for (let i = Math.max(0, Math.floor(lo + sx - 0.5) + 1), t = j * w + i; i <= i1; i++, t++) if (inside[t] === 0) out[t] = 0;
        }
      }
    }
    return (this.rows[s] = out);
  }

  /** Cells a base this wide (inches, half its narrow side) cannot stand in for the walls. */
  private noRoom(half: number): Uint8Array {
    const key = Math.round(half * 2);
    let b = this.blocked.get(key);
    if (!b) {
      b = new Uint8Array(this.w * this.h);
      for (const p of this.blockers) {
        if (p.area || !p.dense) continue;
        const pad = (key / 2) * PX;
        for (let j = Math.max(0, Math.floor((p.y0 - pad) / PX)); j <= Math.min(this.h - 1, Math.floor((p.y1 + pad) / PX)); j++) {
          for (let i = Math.max(0, Math.floor((p.x0 - pad) / PX)); i <= Math.min(this.w - 1, Math.floor((p.x1 + pad) / PX)); i++) {
            const c = j * this.w + i;
            if (b[c] === 0 && pointToPolygon(this.middle(c), p.poly) < pad) b[c] = 1;
          }
        }
      }
      this.blocked.set(key, b);
    }
    return b;
  }

  /** Every cell the unit can shoot from after a normal move (or without one). */
  reach(a: Body): Iterable<number> {
    if (a.models.length === 1) return this.reachFrom(this.cell(a.models[0].base.x, a.models[0].base.y), a);
    const all = new Set<number>();
    for (const m of a.models) for (const c of this.reachFrom(this.cell(m.base.x, m.base.y), a)) all.add(c);
    return all;
  }

  /** The same for one model of the unit that starts in this cell. Worked out once for each cell and way of moving. */
  reachFrom(start: number, a: Body): Uint16Array {
    const way = wayOf(a);
    let known = this.reached.get(way.key);
    if (!known) this.reached.set(way.key, (known = []));
    return (known[start] ??= this.spread(start, way));
  }

  private spread(start: number, way: Way): Uint16Array {
    const { w, h } = this;
    const walls = this.noRoom(way.half);
    const seen = new Uint8Array(w * h);
    const x0 = start % w, y0 = (start - x0) / w;
    const disc = (inches: number): void => {
      for (let j = Math.max(0, Math.ceil(y0 - inches)); j <= Math.min(h - 1, Math.floor(y0 + inches)); j++) {
        const wide = Math.sqrt(Math.max(0, inches * inches - (j - y0) ** 2));
        for (let i = Math.max(0, Math.ceil(x0 - wide)); i <= Math.min(w - 1, Math.floor(x0 + wide)); i++) if (walls[j * w + i] === 0) seen[j * w + i] = 1;
      }
    };
    if (way.walks) disc(way.move);
    else {
      if (way.flies) disc(way.move - 2); // 21.03
      this.flood(start, way.move, walls, seen);
    }
    seen[start] = 1;
    // it sees from the edge of its base as well as from the middle (06.01: any part of the model)
    let on = seen;
    if (way.edge >= 0.5) {
      const k = Math.round(way.edge), round = Array.from({ length: 2 * k + 1 }, (_x, i) => Math.floor(Math.sqrt((k + 0.4) ** 2 - (i - k) ** 2)));
      on = new Uint8Array(w * h);
      for (let c = 0; c < seen.length; c++) {
        if (seen[c] === 0) continue;
        const i = c % w, j = (c - i) / w;
        for (let y = Math.max(0, j - k); y <= Math.min(h - 1, j + k); y++) { const q = round[y - j + k]; for (let x = Math.max(0, i - q); x <= Math.min(w - 1, i + q); x++) on[y * w + x] = 1; }
      }
    }
    // every other cell, like the white squares of a chess board: half the work, and measured to be just as good
    const out = [start];
    for (let j = 0, c = 0; j < h; j++) for (let i = 0; i < w; i++, c++) if (on[c] === 1 && ((i + j) & 1) === 0 && c !== start) out.push(c);
    return Uint16Array.from(out);
  }

  /** Round the walls, not through them (03.01). */
  private flood(start: number, move: number, walls: Uint8Array, seen: Uint8Array): void {
    const { w, h } = this;
    const cost = new Float32Array(w * h).fill(Infinity);
    // buckets of a quarter inch: no sorting needed
    const buckets: number[][] = Array.from({ length: Math.ceil(move * 4) + 1 }, () => []);
    cost[start] = 0;
    buckets[0].push(start);
    for (let b = 0; b < buckets.length; b++) for (let n = 0; n < buckets[b].length; n++) {
      const c = buckets[b][n];
      const have = cost[c];
      if (Math.floor(have * 4) < b) continue;
      seen[c] = 1;
      const i = c % w, j = (c - i) / w;
      for (const s of STEPS) {
        const x = i + s.x, y = j + s.y;
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const t = y * w + x;
        const next = have + s.d;
        if (next > move || walls[t] === 1 || cost[t] <= next + 1e-4) continue;
        // a long step may not jump a wall
        if (s.d > 2 && walls[(j + (s.y >> 1)) * w + i + (s.x >> 1)] === 1 && walls[(j + Math.ceil(s.y / 2)) * w + i + Math.ceil(s.x / 2)] === 1) continue;
        cost[t] = next;
        buckets[Math.floor(next * 4)].push(t);
      }
    }
  }

  /** For every cell, whole inches (rounded down) to the closest of `from` that sees it; SAFE: none within `cap`. */
  seenFrom(from: Iterable<number>, cap = FAR - 1): Uint8Array {
    const { w, h } = this;
    const out = new Uint8Array(w * h).fill(FAR);
    for (const s of from) {
      const row = this.row(s);
      const si = s % w, sj = (s - si) / w;
      const j1 = Math.min(h - 1, sj + cap);
      const i0 = Math.max(0, si - cap), i1 = Math.min(w - 1, si + cap);
      for (let j = Math.max(0, sj - cap); j <= j1; j++) {
        const far = lengths[Math.abs(j - sj)];
        for (let i = i0, t = j * w + i0; i <= i1; i++, t++) {
          const d = far[i < si ? si - i : i - si];
          if (d < out[t] && row[t] === 1 && d <= cap) out[t] = d;
        }
      }
    }
    return out;
  }

  /** For every cell, whole inches (rounded down) from the closest spot the unit could see it from after its move; SAFE: none within `range`. */
  map(a: Body, range: number): Uint8Array {
    const key = `${wayOf(a).key}|${range}|${a.models.map((m) => this.cell(m.base.x, m.base.y)).join(' ')}`;
    const known = this.maps.get(key);
    if (known) return known;
    const out = this.seenFrom(this.reach(a), Math.min(FAR - 1, Math.ceil(range + 3)));
    if (this.maps.size > 600) this.maps.clear();
    this.maps.set(key, out);
    return out;
  }
}

/** How a unit gets about, inches. `half`: the room it needs beside it; `edge`: how far from its middle a model still sees from. */
interface Way { readonly key: string; readonly move: number; readonly walks: boolean; readonly flies: boolean; readonly half: number; readonly edge: number }
const ways = new WeakMap<object, Way>();
function wayOf(a: Body): Way {
  let v = ways.get(a.stats);
  if (!v) {
    const span = halfSpan({ ...a.models[0].base, rot: 0 });
    const narrow = Math.min(span.x, span.y) / PX;
    const air = isAircraft(a);
    const move = air ? 20 : a.stats.move;
    const walks = air || WALKS.some((k) => has(a, k));
    const flies = has(a, 'FLY');
    v = { key: `${move}${walks ? 'w' : flies ? 'f' : ''}${narrow.toFixed(2)}`, move, walks, flies, half: narrow + 0.25, edge: narrow * 0.8 };
    ways.set(a.stats, v);
  }
  return v;
}

const lengths = Array.from({ length: 128 }, (_a, y) => Uint8Array.from({ length: 128 }, (_b, x) => Math.min(FAR - 1, Math.floor(Math.hypot(x, y)))));

const grids = new WeakMap<Table, DangerGrid>();
/** The last few boards by their terrain: games on the same board share what has been worked out. */
const boards = new Map<string, DangerGrid>();
export function gridOf(table: Table): DangerGrid {
  let g = grids.get(table);
  if (!g) {
    const key = `${table.width}x${table.height}|${table.blockers().map((p) => `${p.group}${p.area}${p.dense}${p.poly.map((q) => `${q.x},${q.y}`).join(' ')}`).join('|')}`;
    g = boards.get(key) ?? new DangerGrid(table);
    if (boards.size >= 6) boards.clear();
    boards.set(key, g);
    grids.set(table, g);
  }
  return g;
}

const mapOf = new WeakMap<object, Uint8Array>();
export function dangerMap(a: Body, table: Table): Uint8Array {
  let m = mapOf.get(a.spot);
  if (!m) mapOf.set(a.spot, (m = gridOf(table).map(a, a.stats.ranged.reduce((s, x) => Math.max(s, x.weapon.range), 0))));
  return m;
}
const sightOf = new WeakMap<object, Uint8Array>();
const partsOf = new WeakMap<object, readonly number[]>();

/** The last unit asked about, and the cells its models could shoot from, none of them twice: a unit imagined somewhere is held against every enemy in turn. */
let reaching: { readonly grid: DangerGrid; readonly models: object; readonly from: Uint16Array } | null = null;
function reachOf(grid: DangerGrid, a: Body): Uint16Array {
  if (reaching?.models === a.models && reaching.grid === grid) return reaching.from;
  const starts = new Set<number>();
  for (const { base } of a.models) starts.add(grid.cell(base.x, base.y));
  const all = [...starts].map((c) => grid.reachFrom(c, a));
  let from = all[0];
  if (all.length > 1) {
    const seen = new Uint8Array(grid.w * grid.h);
    from = new Uint16Array(all.reduce((n, l) => n + l.length, 0));
    let n = 0;
    for (const l of all) for (let i = 0; i < l.length; i++) if (seen[l[i]] === 0) { seen[l[i]] = 1; from[n++] = l[i]; }
    from = from.subarray(0, n);
  }
  reaching = { grid, models: a.models, from };
  return from;
}

/** The cells some part of the unit is in. */
function parts(grid: DangerGrid, d: Body): readonly number[] {
  let c = partsOf.get(d.spot);
  if (!c) {
    const all = new Set<number>();
    for (const { base: { x, y, r } } of d.models) {
      const e = r * 0.7;
      all.add(grid.cell(x, y)).add(grid.cell(x - e, y - e)).add(grid.cell(x + e, y - e)).add(grid.cell(x - e, y + e)).add(grid.cell(x + e, y + e));
    }
    partsOf.set(d.spot, (c = [...all]));
  }
  return c;
}

/**
 * Inches, base to base, from the closest spot `a` could shoot at `d` from after its next move; SAFE: there is none.
 * Any part of a model will do (06.01). Range is not looked at. A unit that stands has a map of its own; for one
 * imagined somewhere else (each of a hundred spots it might go to) it is quicker to ask from where `d` can be seen.
 */
export function closestShot(a: Body, d: Body, table: Table): number {
  if (a.stats.ranged.length === 0) return SAFE;
  const grid = gridOf(table);
  let q = SAFE;
  if (a.stands) {
    const map = dangerMap(a, table);
    for (const c of parts(grid, d)) if (map[c] < q) q = map[c];
  } else {
    let sight = sightOf.get(d.spot);
    if (!sight) sightOf.set(d.spot, (sight = grid.seenFrom(parts(grid, d))));
    const from = reachOf(grid, a);
    for (let i = 0; i < from.length && q > 0; i++) if (sight[from[i]] < q) q = sight[from[i]];
  }
  if (q === SAFE) return SAFE;
  const edge = wayOf(a).edge;
  return Math.max(0, q - (d.models[0].base.r * 0.3 + a.models[0].base.r) / PX + (edge >= 0.5 ? edge : 0));
}
