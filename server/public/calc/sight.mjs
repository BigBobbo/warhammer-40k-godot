// Line of sight, benefit of cover and next-turn threat on the board planner,
// following the game's 11e terrain model (40k/autoloads/EnhancedLineOfSight.gd
// _check_single_line_of_sight_11e and TerrainManager.gd), in 2D:
//   13.10 Obscuring: a sight line crossing a LIGHT or DENSE terrain AREA is
//         blocked, unless one of the two models is within that area (any part
//         of its base; an area = the boundary piece plus the features linked
//         to it).
//   13.11 Solid: a DENSE terrain FEATURE blocks ground-level sight lines
//         through it, unless one of the two models stands in it (base centre).
//   13.08 Benefit of cover vs a ranged attack: every target model is
//         INFANTRY / BEASTS / SWARM within a terrain area, or not fully
//         visible to the attacker.
//   13.09 Hidden: INFANTRY / BEASTS / SWARM within an area holding a LIGHT or
//         DENSE feature (errata) is only visible within its detection range,
//         15", while its unit has not shot this turn or the turn before.
//   13.11.01 Gone to Ground: 3" less while it is also not fully visible
//         because of dense features.
//   24.24 Lone Operative: not visible from more than 12" (not in an attached
//         unit).
// Model heights, windows and floors are not modelled: answers close to the
// line are flagged "check on the table" (see sightVerdict).
//
// Units: { x, y, models: [{ dx, dy, fp, rot }], keywords: [...] } in inches.
// Pieces: terrain-11e.mjs layout pieces ({ id, cls, cat, parent, link, poly }).
// Pure module, unit-tested (tests/calc-sight.test.mjs).

import { edgeRadius } from './board.mjs';
import { goesRound, walls, route } from './paths.mjs';

export const HIDDEN_RANGE = 15;       // 13.09: detection range
export const GONE_TO_GROUND = 3;      // 13.11.01
export const LONE_OPERATIVE = 12;     // 24.24
const COVER_KW = /^(INFANTRY|BEASTS|SWARM)$/i;

// ---------------------------------------------------------------------------
// geometry

function inPoly(px, py, poly) {
  const bb = bbox(poly);
  if (px < bb[0] || px > bb[2] || py < bb[1] || py > bb[3]) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function segsCross(ax, ay, bx, by, cx, cy, dx, dy) {
  const d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  const d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
}

/** Segment touches the polygon: crosses an edge or starts / ends inside. */
export function segHitsPoly(a, b, poly) {
  if (inPoly(a[0], a[1], poly) || inPoly(b[0], b[1], poly)) return true;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    if (segsCross(a[0], a[1], b[0], b[1], poly[j][0], poly[j][1], poly[i][0], poly[i][1])) return true;
  }
  return false;
}

function distToSeg(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy || 1)));
  return Math.hypot(px - ax - t * vx, py - ay - t * vy);
}

/** A model's base overlaps the polygon (any part: the 01.04 "within" convention). */
function baseInPoly(cx, cy, r, poly) {
  if (inPoly(cx, cy, poly)) return true;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    if (distToSeg(cx, cy, poly[j][0], poly[j][1], poly[i][0], poly[i][1]) <= r) return true;
  }
  return false;
}

const baseR = (fp) => fp.r ?? Math.min(fp.rx ?? fp.hw ?? 0.6, fp.ry ?? fp.hh ?? 0.6);

/** Points a sight line may be drawn from / to on one base: centre + 4 near the rim. */
export function sightPoints(x, y, fp, rot = 0) {
  const pts = [[x, y]];
  for (const deg of [0, 90, 180, 270]) {
    const a = ((deg + rot) * Math.PI) / 180, ux = Math.cos(a), uy = Math.sin(a);
    const r = edgeRadius(fp, ux, uy, rot) * 0.85;
    pts.push([x + ux * r, y + uy * r]);
  }
  return pts;
}

// ---------------------------------------------------------------------------
// terrain areas

// A polygon's bounding box [x0, y0, x1, y1], worked out once per polygon (the layouts' polygons never change).
const BBOX = new WeakMap();
function bbox(poly) {
  let b = BBOX.get(poly);
  if (!b) {
    b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const q of poly) { if (q[0] < b[0]) b[0] = q[0]; if (q[1] < b[1]) b[1] = q[1]; if (q[0] > b[2]) b[2] = q[0]; if (q[1] > b[3]) b[3] = q[1]; }
    BBOX.set(poly, b);
  }
  return b;
}

/** Area group key per piece: link group, else the parent area, else itself (13.01). Kept per layout (the same pieces array gives the same map). */
const GROUPS = new WeakMap();
export function areaGroups(pieces) {
  let g = GROUPS.get(pieces);
  if (!g) { g = areaGroupsOf(pieces); GROUPS.set(pieces, g); }
  return g;
}
function areaGroupsOf(pieces) {
  const byId = new Map(pieces.map(p => [p.id, p]));
  const key = (p, depth = 0) => {
    if (p.link) return `lg:${p.link}`;
    if (p.parent) return depth < 4 && byId.has(p.parent) ? key(byId.get(p.parent), depth + 1) : `id:${p.parent}`;
    return `id:${p.id}`;
  };
  return new Map(pieces.map(p => [p.id, key(p)]));
}

const obscures = (p) => p.cls !== 'feature' && (p.cat === 'light' || p.cat === 'dense');
const solid = (p) => p.cls !== 'area' && p.cat === 'dense';

function modelAbs(u, m) {
  return { x: u.x + m.dx, y: u.y + m.dy, fp: m.fp, rot: m.rot ?? 0, r: baseR(m.fp) };
}

/** Which areas / features a model is in: groups (any part of base) and features it stands in (centre). */
function modelTerrain(m, pieces, groups) {
  const g = new Set(), f = new Set();
  for (const p of pieces) {
    if (p.poly.length < 3) continue;
    // (a base that does not reach the piece's bounding box is not in it: the same answer, far fewer edge tests)
    const bb = bbox(p.poly);
    if (m.x + m.r < bb[0] || m.x - m.r > bb[2] || m.y + m.r < bb[1] || m.y - m.r > bb[3]) continue;
    const centre = inPoly(m.x, m.y, p.poly);
    if (centre || baseInPoly(m.x, m.y, m.r, p.poly)) {
      g.add(groups.get(p.id));
      if (centre) f.add(p.id);
    }
  }
  return { g, f };
}

/** Is one sight line blocked, given the pair's exclusions? */
export function lineBlocked(a, b, pieces, groups, exGroups, exFeats) {
  const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
  for (const p of pieces) {
    // (a line whose bounding box misses the piece's cannot touch it)
    const bb = bbox(p.poly);
    if (x1 < bb[0] || x0 > bb[2] || y1 < bb[1] || y0 > bb[3]) continue;
    const ob = obscures(p) && !exGroups.has(groups.get(p.id));
    const so = solid(p) && !exFeats.has(p.id);
    if ((ob || so) && segHitsPoly(a, b, p.poly)) return true;
  }
  return false;
}

/** Can model a see model b: { any: some sight line clear, full: every sight line clear }. */
export function modelSight(ma, mb, pieces, groups, ta, tb) {
  const exG = new Set([...ta.g, ...tb.g]), exF = new Set([...ta.f, ...tb.f]);
  // quick accept / reject on the centre line keeps big units fast
  const pa = sightPoints(ma.x, ma.y, ma.fp, ma.rot), pb = sightPoints(mb.x, mb.y, mb.fp, mb.rot);
  let clear = 0, total = 0;
  for (const a of pa) for (const b of pb) {
    total++;
    if (!lineBlocked(a, b, pieces, groups, exG, exF)) clear++;
  }
  return { any: clear > 0, full: clear === total };
}

const gapBetween = (ma, mb) => {
  const d = Math.hypot(mb.x - ma.x, mb.y - ma.y);
  if (d === 0) return 0;
  const ux = (mb.x - ma.x) / d, uy = (mb.y - ma.y) / d;
  return Math.max(0, d - edgeRadius(ma.fp, ux, uy, ma.rot) - edgeRadius(mb.fp, -ux, -uy, mb.rot));
};

/**
 * Sight from one unit to another.
 * opts.range: attacker models only count when within this many inches (base to base).
 * -> { targetSeen, targetTotal, attackersSeeing, attackerTotal, cover, coverWhy, hidden }
 */
export function unitSight(att, tgt, pieces, { range = Infinity, groups = areaGroups(pieces) } = {}) {
  const A = att.models.map(m => modelAbs(att, m)), T = tgt.models.map(m => modelAbs(tgt, m));
  const tA = A.map(m => modelTerrain(m, pieces, groups)), tT = T.map(m => modelTerrain(m, pieces, groups));
  const seenBy = T.map(() => ({ any: false, full: false }));
  const seeing = A.map(() => false);
  // seeGap: each attacker model's gap to the closest target model it can see (Infinity: none) - for the
  // weapons of shorter range than `range` (a 12" plasma gun among 24" bolt guns)
  const seeGap = A.map(() => Infinity);
  for (const [i, ma] of A.entries()) {
    for (const [j, mb] of T.entries()) {
      const g = gapBetween(ma, mb);
      if (g > range) continue;
      const s = modelSight(ma, mb, pieces, groups, tA[i], tT[j]);
      if (s.any) { seeing[i] = true; seenBy[j].any = true; if (g < seeGap[i]) seeGap[i] = g; }
      if (s.full) seenBy[j].full = true;
    }
  }
  // 13.08: every target model in a terrain area (if it has the keyword) or not fully visible
  const kwCover = (tgt.keywords ?? []).some(k => COVER_KW.test(k));
  const inArea = T.map((m, j) => tT[j].g.size > 0 && pieces.some(p => inPoly(m.x, m.y, p.poly)));
  const coverEach = T.map((m, j) => (kwCover && inArea[j]) || !seenBy[j].full);
  const cover = T.length > 0 && coverEach.every(Boolean);
  const coverWhy = !cover ? '' : T.every((m, j) => kwCover && inArea[j]) ? 'in a terrain area' : T.every((m, j) => !seenBy[j].full) ? 'not fully visible' : 'in a terrain area / not fully visible';
  // 13.09: could the target be Hidden from this attacker? Every model in an area that holds a light or
  // dense feature; then only models within its detection range can see it (while it has not shot).
  const hideG = hideGroups(pieces, groups), denseG = hideGroups(pieces, groups, true);
  const hiddenCapable = kwCover && T.length > 0 && T.every((m, j) => [...tT[j].g].some(g => hideG.has(g)));
  // 13.11.01: gone to ground - also not fully visible to the attacker, in an area with a dense feature
  const goneToGround = hiddenCapable && T.every((m, j) => !seenBy[j].full && [...tT[j].g].some(g => denseG.has(g)));
  const detect = HIDDEN_RANGE - (goneToGround ? GONE_TO_GROUND : 0);
  const nearest = Math.min(...A.flatMap(ma => T.map(mb => gapBetween(ma, mb))));
  return {
    targetSeen: seenBy.filter(s => s.any).length, targetTotal: T.length,
    attackersSeeing: seeing.filter(Boolean).length, attackerTotal: A.length, seeingMask: seeing, seeGap,
    cover, coverWhy,
    hiddenCapable, goneToGround, detect, nearest,
    hidden: hiddenCapable && nearest > detect,
  };
}

/**
 * What a unit can see: for each square of a grid over the battlefield, could any of its models see a model on a
 * 32 mm base standing in the middle of it (the same sight lines as unitSight, so the same answer, ~7x faster: a
 * bounding-box test first, and it stops at the first clear line). Geometric only: no rule that changes visibility.
 * -> { cols, rows, step, cells: Uint8Array (col-major: cells[i * rows + j] = 1 if seen) }
 */
export function visibleCells(u, pieces, { step = 1, w = 44, h = 60, r = 32 / 25.4 / 2, groups = areaGroups(pieces) } = {}) {
  const g = sightGrid(pieces, { step, w, h, r, groups });
  const cells = new Uint8Array(g.cols * g.rows);
  const obs = u.models.map(m => g.observer(modelAbs(u, m)));
  for (let k = 0; k < cells.length; k++) if (obs.some(o => g.sees(o, k))) cells[k] = 1;
  return { cols: g.cols, rows: g.rows, step, cells };
}

/** The shared sight-line machinery of visibleCells / shotReachCells: terrain by bounding box, one 32 mm target per square. */
function sightGrid(pieces, { step, w, h, r, groups }) {
  const P = pieces.filter(p => p.poly.length >= 3).map(p => {
    const xs = p.poly.map(q => q[0]), ys = p.poly.map(q => q[1]);
    return { p, g: groups.get(p.id), x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys), ob: obscures(p), so: solid(p) };
  });
  const terr = (x, y, rr) => {
    const g = new Set(), f = new Set();
    for (const q of P) {
      if (x < q.x0 - rr || x > q.x1 + rr || y < q.y0 - rr || y > q.y1 + rr) continue;
      const c = inPoly(x, y, q.p.poly);
      if (c || baseInPoly(x, y, rr, q.p.poly)) { g.add(q.g); if (c) f.add(q.p.id); }
    }
    return { g, f };
  };
  const blocking = P.filter(q => q.ob || q.so);
  const blocked = (a, b, exG, exF) => {
    const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
    for (const q of blocking) {
      if (q.x1 < x0 || q.x0 > x1 || q.y1 < y0 || q.y0 > y1) continue;
      if (((q.ob && !exG.has(q.g)) || (q.so && !exF.has(q.p.id))) && segHitsPoly(a, b, q.p.poly)) return true;
    }
    return false;
  };
  const fp = { shape: 'round', r };
  const cols = Math.round(w / step), rows = Math.round(h / step);
  // each square's target (sight points + the terrain it is in), worked out once and only when asked for
  const tgt = new Array(cols * rows);
  const target = (k) => {
    if (tgt[k]) return tgt[k];
    const x = (Math.floor(k / rows) + 0.5) * step, y = (k % rows + 0.5) * step;
    return (tgt[k] = { t: terr(x, y, r), pts: sightPoints(x, y, fp, 0) });
  };
  return {
    cols, rows, step,
    /** A model as a viewer: { x, y, fp, rot } (absolute). */
    observer: (a, centreOnly = false) => ({ x: a.x, y: a.y, pts: centreOnly ? [[a.x, a.y]] : sightPoints(a.x, a.y, a.fp, a.rot ?? 0), t: terr(a.x, a.y, a.r ?? baseR(a.fp)) }),
    /** Can this viewer see the model on square k (any clear line)? */
    sees(o, k) {
      const tt = target(k);
      const exG = new Set([...o.t.g, ...tt.t.g]), exF = new Set([...o.t.f, ...tt.t.f]);
      for (const a of o.pts) for (const b of tt.pts) if (!blocked(a, b, exG, exF)) return true;
      return false;
    },
  };
}

/**
 * Where a unit can shoot next turn: the squares (a 32 mm model in the middle) that one of its models could SEE and
 * have within `range` (base edge to the middle of the square) from somewhere it can stand after a normal move of
 * `move` inches - where it stands now, and the points of a `moveStep` grid and a ring at full move that a model can
 * reach. A unit that has to go round dense walls (paths.goesRound) is measured along its way round them
 * (paths.route) and cannot end inside one. Other units, and engagement range, are not taken into account.
 * -> { cols, rows, step, cells, spots (the number of places it was looked from) }
 */
export function shotReachCells(u, pieces, { move = 0, range = 0, step = 1, w = 44, h = 60, r = 32 / 25.4 / 2, moveStep = 2, groups = areaGroups(pieces) } = {}) {
  const g = sightGrid(pieces, { step, w, h, r, groups });
  const cells = new Uint8Array(g.cols * g.rows);
  const abs = u.models.map(m => ({ ...modelAbs(u, m), ext: Math.max(m.fp.r ?? 0, m.fp.rx ?? 0, m.fp.hw ?? 0) }));
  if (!abs.length || !(range > 0)) return { cols: g.cols, rows: g.rows, step, cells, spots: 0 };
  // the places it can shoot from: where its outermost models stand (every sight point of the base), then where a
  // model can move to (sight from the middle of the base: the grid is coarse, a model can shuffle along it anyway)
  const spots = outermost(abs).map(a => ({ ...a }));
  if (move > 0) {
    const round = goesRound(u), wl = round ? walls(pieces) : [];
    const inWall = (x, y) => wl.some(p => inPoly(x, y, p.poly));
    // for a unit that goes round walls the way is measured from its outermost models (paths are slow)
    const from = round ? outermost(abs) : abs;
    const reach = (x, y, rr) => {
      if (x < rr || y < rr || x > w - rr || y > h - rr || inWall(x, y)) return null;
      for (const a of from) {
        const d = Math.hypot(x - a.x, y - a.y);
        if (d > move + 1e-9) continue;
        if (round && d > 1e-9 && route({ x: a.x, y: a.y, keywords: u.keywords, models: [{ fp: a.fp }] }, x, y, pieces, { w, h }).len > move + 1e-9) continue;
        return a;
      }
      return null;
    };
    const seen = new Set();
    const add = (x, y) => {
      const key = `${x.toFixed(2)},${y.toFixed(2)}`;
      if (seen.has(key)) return;
      seen.add(key);
      const a = reach(x, y, 0);
      if (a && x >= a.ext && y >= a.ext && x <= w - a.ext && y <= h - a.ext) spots.push({ ...a, x, y, moved: true });
    };
    // a ring at full move round the outermost models: the furthest it can get
    for (const a of outermost(abs)) for (let k = 0; k < 16; k++) {
      const ang = (k * Math.PI) / 8;
      add(a.x + Math.cos(ang) * move, a.y + Math.sin(ang) * move);
    }
    const xs = abs.map(a => a.x), ys = abs.map(a => a.y);
    for (let x = Math.floor((Math.min(...xs) - move) / moveStep) * moveStep; x <= Math.max(...xs) + move; x += moveStep) {
      for (let y = Math.floor((Math.min(...ys) - move) / moveStep) * moveStep; y <= Math.max(...ys) + move; y += moveStep) add(x, y);
    }
  }
  for (const s of spots) {
    const o = g.observer(s, !!s.moved), lim = range + s.ext;
    const i0 = Math.max(0, Math.floor((s.x - lim) / step)), i1 = Math.min(g.cols - 1, Math.floor((s.x + lim) / step));
    const j0 = Math.max(0, Math.floor((s.y - lim) / step)), j1 = Math.min(g.rows - 1, Math.floor((s.y + lim) / step));
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const k = i * g.rows + j;
      if (cells[k] || Math.hypot((i + 0.5) * step - s.x, (j + 0.5) * step - s.y) > lim) continue;
      if (g.sees(o, k)) cells[k] = 1;
    }
  }
  return { cols: g.cols, rows: g.rows, step, cells, spots: spots.length };
}

/** Up to 6 models that mark a unit's outline: its left-, right-, top- and bottom-most, its first and its middle one. */
function outermost(ms) {
  if (ms.length <= 6) return ms;
  const by = (f) => ms.reduce((a, m) => (f(m) < f(a) ? m : a));
  return [...new Set([by(m => m.x), by(m => -m.x), by(m => m.y), by(m => -m.y), ms[0], ms[Math.floor(ms.length / 2)]])];
}

/** The area groups that hold a light or dense terrain FEATURE (13.09 with its errata); denseOnly: a dense one. */
function hideGroups(pieces, groups, denseOnly = false) {
  return new Set(pieces.filter(p => p.cls === 'feature' && (p.cat === 'dense' || (!denseOnly && p.cat === 'light'))).map(p => groups.get(p.id)));
}

/**
 * Can this unit be Hidden where it stands (13.09)? Every model is INFANTRY / BEASTS / SWARM and within
 * a terrain area that holds a light or dense feature. (It is then hidden while it has not shot this
 * turn or the turn before.)
 */
export function canHide(unit, pieces, groups = areaGroups(pieces)) {
  if (!(unit.keywords ?? []).some(k => COVER_KW.test(k)) || !unit.models?.length) return false;
  const hideG = hideGroups(pieces, groups);
  return unit.models.every(m => [...modelTerrain(modelAbs(unit, m), pieces, groups).g].some(g => hideG.has(g)));
}

/** Clear / partial / blocked from a unitSight result. */
export function sightClass(s) {
  if (s.targetSeen === 0 || s.attackersSeeing === 0) return 'blocked';
  return s.targetSeen === s.targetTotal ? 'clear' : 'partial';
}

/**
 * Sight with a robustness check: the answer is "borderline" when moving
 * either unit 0.5" any way changes it (model heights, windows and a
 * finger-placed token are all less precise than that).
 * -> { ...unitSight, verdict: 'clear' | 'partial' | 'blocked', borderline }
 */
export function sightVerdict(att, tgt, pieces, opts = {}) {
  const groups = areaGroups(pieces);
  const base = unitSight(att, tgt, pieces, { ...opts, groups });
  const v = sightClass(base);
  let borderline = false;
  const J = 0.5;
  for (const [dx, dy] of [[J, 0], [-J, 0], [0, J], [0, -J]]) {
    for (const which of ['att', 'tgt']) {
      const a2 = which === 'att' ? { ...att, x: att.x + dx, y: att.y + dy } : att;
      const t2 = which === 'tgt' ? { ...tgt, x: tgt.x + dx, y: tgt.y + dy } : tgt;
      const s = unitSight(a2, t2, pieces, { ...opts, groups });
      if (sightClass(s) !== v || s.cover !== base.cover) { borderline = true; break; }
    }
    if (borderline) break;
  }
  return { ...base, verdict: v, borderline };
}

// ---------------------------------------------------------------------------
// next-turn threat (ignores terrain and moving around it: a planning envelope)

/** P(2D6 >= n). */
export function p2d6(n) {
  let c = 0;
  for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) if (a + b >= n) c++;
  return c / 36;
}

/**
 * How unit `enemy` threatens unit `me` next turn.
 * shoot: enemy's longest range reaches me after a normal move (gap <= M + range);
 * charge: P(the charge roll after a normal move is enough). 11.04: the charge
 *   target must be within the charge roll (and within 12") before the charge
 *   move, so the roll must be at least the gap that is left after the normal
 *   move — not that gap minus the 2" engagement range. A normal move cannot
 *   end engaged, so more than 2" are always left: at least a 3 is needed.
 *   Units that are already engaged (gap <= engagement) fight without a charge.
 * detect: `me` can only be seen from this many inches (Hidden 15" / gone to ground 12" / Lone
 *   Operative 12"): the enemy must get that close to shoot, whatever its range.
 * -> { gap, shoot: { range, margin } | null, unseen: in range but not close enough to see,
 *      charge: number | null, engaged: boolean }
 */
export function threatTo(enemy, me, { move, ranges = [], melee = false, engagement = 2, detect = Infinity }) {
  let gap = Infinity;
  for (const ma of enemy.models) for (const mb of me.models) gap = Math.min(gap, gapBetween(modelAbs(enemy, ma), modelAbs(me, mb)));
  const maxR = ranges.length ? Math.max(...ranges) : 0;
  const reach = Math.min(maxR, detect);
  const shoot = maxR > 0 && gap <= move + reach ? { range: maxR, margin: move + reach - gap } : null;
  const unseen = maxR > 0 && !shoot && gap <= move + maxR;
  const engaged = gap <= engagement + 1e-9;
  const need = Math.max(3, Math.ceil(gap - move - 1e-9));
  const charge = !melee ? null : engaged ? 1 : need <= 12 ? p2d6(need) : null;
  return { gap, shoot, unseen, charge, engaged };
}

/**
 * Charge reach (inches from the enemy's bases) achieved with at least probability p:
 * a normal move, then a charge roll of at least what is left (11.04).
 */
/**
 * The chance an Advance (10.05: M + D6) gets at least `need` inches further than the unit's Move, with its rules
 * (adapter.advanceRules): +bonus to the roll, a roll it can change to a 6, a re-roll of a roll that falls short.
 */
export function advanceOdds(need, { bonus = 0, six = false, reroll = false } = {}) {
  if (need <= 0) return 1;
  if (six) return 6 + bonus >= need ? 1 : 0;
  const p = Math.max(0, Math.min(6, 7 - Math.ceil(need - bonus - 1e-9))) / 6;
  return reroll ? 1 - (1 - p) ** 2 : p;
}
/** The furthest an Advance can add: 6 on the dice plus its bonuses. */
export const advanceMax = (adv = {}) => 6 + (adv.bonus ?? 0);

export function chargeReach(move, p) {
  let best = null;
  for (let n = 2; n <= 12; n++) if (p2d6(n) >= p) best = n;
  return best == null ? null : move + best;
}
