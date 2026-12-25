// A plan made on one layout, carried to another (1.195.0, Plan › 🗺 Layouts). Every 11e layout has the same kinds
// of objective - a home objective in each deployment zone, an expansion objective in each player's territory and one
// or two central ones - so a unit is moved by the objective it was planned around: it keeps where it stood from its
// nearest objective (ahead / behind and left / right, seen from its own side of the table), around the objective of
// the same kind and side on the new layout. Its facing turns with the table. On the Deploy step a unit that ends up
// outside its deployment zone is put at the nearest place inside it. Pure module: tests/calc-layoutcopy.test.mjs.
import { BOARD, DEPLOYMENTS, objectiveSides, inPoly } from '@w40k/geometry/board';

/** A unit further than this from every objective was placed by the nearest one anyway: the player checks it. */
export const FAR = 12;
/** A unit moved more than this to get inside its deployment zone: the player checks it. */
export const NUDGE = 1;

/** The objectives of a layout, by kind and side: [{ id, x, y, cls: 'home'|'exp'|'central', side: 'A'|'B'|null }]. */
export function roleObjectives(layout, zoneA = 1) {
  const dep = DEPLOYMENTS[layout?.deployment];
  const sides = new Map(objectiveSides(layout, dep, zoneA).map(o => [o.id, o]));
  return (layout?.objectives ?? []).map(o => ({ id: o.id, x: o.x, y: o.y, cls: sides.get(o.id)?.cls ?? 'central', side: sides.get(o.id)?.side ?? null }));
}

/** The table as side A sees it: origin between the two home objectives, `u` from A's home towards B's. */
export function frameOf(objs) {
  const a = objs.find(o => o.cls === 'home' && o.side === 'A'), b = objs.find(o => o.cls === 'home' && o.side === 'B');
  if (!a || !b) return { ox: BOARD.w / 2, oy: BOARD.h / 2, ux: 0, uy: 1, ang: 90 };
  const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1;
  return { ox: (a.x + b.x) / 2, oy: (a.y + b.y) / 2, ux: dx / L, uy: dy / L, ang: (Math.atan2(dy, dx) * 180) / Math.PI };
}
const toLocal = (f, x, y) => ({ a: (x - f.ox) * f.ux + (y - f.oy) * f.uy, c: -(x - f.ox) * f.uy + (y - f.oy) * f.ux });
const fromLocal = (f, a, c) => ({ x: f.ox + a * f.ux - c * f.uy, y: f.oy + a * f.uy + c * f.ux });

/** Each objective of the old layout -> the objective of the same kind and side on the new one (the nearest, seen from A's side, where there are two). */
export function pairObjectives(src, dst, fs = frameOf(src), fd = frameOf(dst)) {
  const out = new Map();
  for (const s of src) {
    let cands = dst.filter(d => d.cls === s.cls && d.side === s.side);
    if (!cands.length) cands = dst.filter(d => d.cls === s.cls);
    if (!cands.length) cands = dst;
    const ls = toLocal(fs, s.x, s.y);
    let best = null, bd = Infinity;
    for (const d of cands) { const ld = toLocal(fd, d.x, d.y), dd = Math.hypot(ld.a - ls.a, ld.c - ls.c); if (dd < bd) { bd = dd; best = d; } }
    if (best) out.set(s.id, best);
  }
  return out;
}

const segDist = (px, py, [ax, ay], [bx, by]) => {
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};
const edgeDist = (px, py, poly) => { let d = Infinity; for (let i = 0; i < poly.length; i++) d = Math.min(d, segDist(px, py, poly[i], poly[(i + 1) % poly.length])); return d; };
const roomMemo = new Map();
/** Points of a deployment zone at least r from its edges, on a ½" grid (where a unit of that size fits). */
function roomIn(poly, r) {
  const key = `${JSON.stringify(poly)}|${r.toFixed(1)}`;
  if (roomMemo.has(key)) return roomMemo.get(key);
  const pts = [];
  for (let x = 0.25; x < BOARD.w; x += 0.5) for (let y = 0.25; y < BOARD.h; y += 0.5) if (inPoly(x, y, poly) && edgeDist(x, y, poly) >= r) pts.push([x, y]);
  roomMemo.set(key, pts);
  return pts;
}
/** Gap kept between the bases of two units put in a zone. */
const SPACE = 0.5;
/**
 * The nearest place to (x, y) for a unit whose models are `shape` ([{ dx, dy, r }] from its centre, facing included):
 * every model inside the zone and clear of the models already there (taken: [{ x, y, r }]). The point itself when it
 * already is; with no clear place left, the nearest place where the whole unit is inside; else the nearest point inside.
 */
export function placeIn(x, y, poly, shape = [{ dx: 0, dy: 0, r: 1.5 }], taken = []) {
  const inside = (cx, cy) => shape.every(m => inPoly(cx + m.dx, cy + m.dy, poly) && edgeDist(cx + m.dx, cy + m.dy, poly) >= m.r);
  const clear = (cx, cy) => shape.every(m => taken.every(t => Math.hypot(t.x - cx - m.dx, t.y - cy - m.dy) >= t.r + m.r + SPACE));
  if (inside(x, y) && clear(x, y)) return { x, y, ok: 'clear' };
  const pts = roomIn(poly, 0).map(([px, py]) => [px, py, Math.hypot(px - x, py - y)]).sort((a, b) => a[2] - b[2]);
  let whole = null;
  for (const [px, py] of pts) {
    if (!inside(px, py)) continue;
    whole ??= { x: px, y: py, ok: 'inside' };
    if (clear(px, py)) return { x: px, y: py, ok: 'clear' };
  }
  return whole ?? (pts.length ? { x: pts[0][0], y: pts[0][1], ok: 'none' } : { x, y, ok: 'none' });
}
/** A unit as one round base of radius r (placeIn with a single model). */
export function intoZone(x, y, poly, r = 1.5, taken = []) { const { x: px, y: py } = placeIn(x, y, poly, [{ dx: 0, dy: 0, r }], taken); return { x: px, y: py }; }
/** A token turned by `deg` degrees more (its facing and the models moved one by one). */
function turned(p, deg) {
  if (!deg) return p;
  const a = (deg * Math.PI) / 180, cs = Math.cos(a), sn = Math.sin(a), q = { ...p };
  q.rot = Math.round(((((p.rot ?? 0) + deg) % 360) + 360) % 360 * 10) / 10;
  if (p.mo) { q.mo = {}; for (const k of Object.keys(p.mo)) { const [dx, dy] = p.mo[k]; q.mo[k] = [r2(dx * cs - dy * sn), r2(dx * sn + dy * cs)]; } }
  return q;
}

const r2 = (v) => Math.round(v * 100) / 100;
const zoneOfSide = (dep, side, zoneA) => dep?.zones.find(z => z.player === (side === 'A' ? zoneA : 3 - zoneA))?.poly ?? null;

/**
 * One step's tokens, carried from layout `from` to layout `to`. Side B's units are moved the same way, by their own
 * objectives. deploy: the Deploy step (units are put inside their zone, clear of each other). models(tk, pos): the
 * unit's models [{ dx, dy, r }] from its centre as it now faces, for that (radius(tk): one round base instead).
 * -> { tokens, flags: { [tk]: 'zone' | 'far' } }
 */
export function carryTokens(tokens, from, to, { zoneA = 1, deploy = false, radius = () => 1.5, models = null } = {}) {
  const src = roleObjectives(from, zoneA), dst = roleObjectives(to, zoneA);
  const fs = frameOf(src), fd = frameOf(dst), pair = pairObjectives(src, dst, fs, fd), turn = fd.ang - fs.ang;
  const a = (turn * Math.PI) / 180, cs = Math.cos(a), sn = Math.sin(a);
  const dep = DEPLOYMENTS[to?.deployment];
  const out = {}, flags = {};
  const carry = (x, y) => {
    let near = null, nd = Infinity;
    for (const o of src) { const d = Math.hypot(o.x - x, o.y - y); if (d < nd) { nd = d; near = o; } }
    const o2 = near && pair.get(near.id);
    if (!o2) return { x, y, d: nd };
    // the offset from the objective, in the old table's frame, laid out again in the new one
    const ls = toLocal(fs, x, y), lo = toLocal(fs, near.x, near.y), ld = toLocal(fd, o2.x, o2.y);
    const p = fromLocal(fd, ld.a + (ls.a - lo.a), ld.c + (ls.c - lo.c));
    return { ...p, d: nd };
  };
  const fit = [];
  for (const [tk, pos] of Object.entries(tokens ?? {})) {
    const p = JSON.parse(JSON.stringify(pos ?? {}));
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) { out[tk] = p; continue; }
    const r = radius(tk);
    const c = carry(p.x, p.y);
    if (c.d > FAR) flags[tk] = 'far';
    const was = p.rot ?? 0;
    if (turn) Object.assign(p, turned(p, turn));
    if (p.scout && Number.isFinite(p.scout.x)) { const s = carry(p.scout.x, p.scout.y); p.scout = { x: r2(s.x), y: r2(s.y) }; }
    p.x = r2(Math.max(r, Math.min(BOARD.w - r, c.x)));
    p.y = r2(Math.max(r, Math.min(BOARD.h - r, c.y)));
    out[tk] = p;
    fit.push({ tk, p, r, was });
  }
  // the Deploy step: each unit inside its own zone and clear of the others (the ones that fit where they are first)
  if (deploy) {
    const polyOf = (tk) => zoneOfSide(dep, tk.split(':')[0], zoneA);
    const shapeOf = (f, p) => models?.(f.tk, p) ?? [{ dx: 0, dy: 0, r: f.r }];
    for (const f of fit) f.shape = shapeOf(f, f.p);
    const fits = (f) => { const poly = polyOf(f.tk); return !poly || f.shape.every(m => inPoly(f.p.x + m.dx, f.p.y + m.dy, poly)); };
    /** Every unit in its zone, in this order: -> [{ f, z, q (the token as placed), sh }] and how many overlap. */
    const placeAll = (order) => {
      const taken = [], res = [];
      let crowded = 0;
      for (const f of order) {
        const poly = polyOf(f.tk);
        let z = { x: f.p.x, y: f.p.y, ok: 'clear' }, q = f.p, sh = f.shape;
        if (poly) {
          z = placeIn(f.p.x, f.p.y, poly, f.shape, taken);
          // turned with the table a unit may not fit (a long line across a narrow zone): its old facing, then square
          // to the table edges, the nearest that does (a facing other than the turned one counts 1" further away)
          if (z.ok !== 'clear') {
            let best = null;
            const tryAll = (pers) => {
              for (const per of pers) for (const deg of [f.was - f.p.rot, ...[0, 90, 180, 270].map(t => t - (f.p.rot ?? 0))]) {
                const qq = turned(per == null ? f.p : { ...f.p, per }, ((deg % 360) + 360) % 360), s2 = shapeOf(f, qq), zz = placeIn(f.p.x, f.p.y, poly, s2, taken);
                const d = Math.hypot(zz.x - f.p.x, zz.y - f.p.y) + 1 + (per == null ? 0 : 2);
                if (zz.ok === 'clear' && (!best || d < best.d)) best = { z: zz, q: qq, sh: s2, d };
              }
            };
            tryAll([null]);
            // still no room: rows of another width (not for a unit whose models were moved one by one)
            if (!best && !f.p.mo) tryAll([2, 3, 4, 6, 8, 10].filter(n => n !== (f.p.per ?? 5) && n < f.shape.length));
            if (best) ({ z, q, sh } = best);
          }
          if (z.ok !== 'clear') crowded++;
        }
        res.push({ f, z, q, sh });
        for (const m of sh) taken.push({ x: z.x + m.dx, y: z.y + m.dy, r: m.r });
      }
      return { res, crowded };
    };
    // first the units that fit where they land (they stay put); if that leaves some with no room, the biggest first
    const area = (f) => f.shape.reduce((n, m) => n + m.r * m.r, 0);
    let run = placeAll([...fit].sort((a, b) => Number(fits(b)) - Number(fits(a)) || area(b) - area(a)));
    if (run.crowded) {
      const big = placeAll([...fit].sort((a, b) => area(b) - area(a)));
      console.log(`[layoutcopy] ${run.crowded} unit(s) with no clear room; biggest first: ${big.crowded}`);
      if (big.crowded < run.crowded) run = big;
    }
    for (const { f, z, q } of run.res) {
      if (z.ok !== 'clear') console.log(`[layoutcopy] ${f.tk}: no clear room in its zone (${f.shape.length} models): it overlaps`);
      if (Math.hypot(z.x - f.p.x, z.y - f.p.y) > NUDGE || q !== f.p) flags[f.tk] = 'zone';
      if (z.ok !== 'clear') flags[f.tk] = 'crowded';
      if (q !== f.p) { f.p.rot = q.rot; if (q.mo) f.p.mo = q.mo; if (q.per != null) f.p.per = q.per; }
      f.p.x = r2(z.x); f.p.y = r2(z.y);
    }
  }
  return { tokens: out, flags };
}
