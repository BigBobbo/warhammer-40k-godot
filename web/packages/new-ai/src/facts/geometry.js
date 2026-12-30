// Plain board geometry for the AI's own estimates. Positions are board pixels (40 px = 1").
// Legality is never decided here: the placement tool asks the engine's rules for that.
import { modelDistancePxState } from '@w40k/engine/rules/state-geometry';
import { placement } from '@w40k/engine/phases/setup';
export const PX = 40;
export const MM = PX / 25.4;
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export function inPolygon(p, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i];
        const b = poly[j];
        if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
            inside = !inside;
    }
    return inside;
}
export function pointToSegment(p, a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / l2, 0, 1) : 0;
    return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}
/** 0 inside the polygon, else the distance to its nearest edge. */
export function pointToPolygon(p, poly) {
    if (inPolygon(p, poly))
        return 0;
    let best = Infinity;
    for (let i = 0; i < poly.length; i++)
        best = Math.min(best, pointToSegment(p, poly[i], poly[(i + 1) % poly.length]));
    return best;
}
export function segmentsCross(a, b, c, d) {
    const o = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
    return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}
export function segmentTouches(a, b, poly) {
    if (inPolygon(a, poly) || inPolygon(b, poly))
        return true;
    for (let i = 0; i < poly.length; i++)
        if (segmentsCross(a, b, poly[i], poly[(i + 1) % poly.length]))
            return true;
    return false;
}
export function baseOf(m, at, rot) {
    const p = at ?? m.position ?? { x: 0, y: 0 };
    const type = String(m.base_type ?? 'circular');
    const round = type !== 'oval' && type !== 'rectangular';
    const d = m.base_dimensions ?? {};
    const w = Number(d.width ?? m.base_mm ?? 32);
    const l = Number(d.length ?? m.base_mm ?? 32);
    const r = round ? (Number(m.base_mm ?? 32) / 2) * MM : (type === 'oval' ? Math.max(w, l) / 2 : Math.hypot(w, l) / 2) * MM;
    const rotation = Number(rot ?? m.rotation ?? 0);
    return { x: Number(p.x), y: Number(p.y), rot: rotation, round, r, geo: { base_mm: m.base_mm, base_type: type, base_dimensions: d, elevation_inches: m.elevation_inches ?? 0 } };
}
export const moveBase = (b, at, rot = b.rot) => ({ ...b, x: at.x, y: at.y, rot });
/** Half the width and height of the smallest upright box round the base, turned as it is. */
export function halfSpan(b) {
    if (b.round)
        return { x: b.r, y: b.r };
    const d = b.geo.base_dimensions;
    const l = (Number(d.length ?? b.geo.base_mm) / 2) * MM;
    const w = (Number(d.width ?? b.geo.base_mm) / 2) * MM;
    const c = Math.abs(Math.cos(b.rot));
    const s = Math.abs(Math.sin(b.rot));
    return b.geo.base_type === 'rectangular' ? { x: l * c + w * s, y: l * s + w * c } : { x: Math.hypot(l * c, w * s), y: Math.hypot(l * s, w * c) };
}
/** Edge-to-edge distance in px (0 when the bases touch or overlap). */
export function gap(a, b) {
    const c = Math.hypot(a.x - b.x, a.y - b.y);
    if (a.round && b.round)
        return Math.max(0, c - a.r - b.r);
    const far = c - a.r - b.r;
    if (far > 6 * PX)
        return far; // far apart the circle round the base is close enough
    // the engine's distance is between outlines: it is above 0 for bases that overlap, so rule that out first
    if (a.geo.base_type === 'rectangular' && b.round)
        return toRectangle(a, b);
    if (b.geo.base_type === 'rectangular' && a.round)
        return toRectangle(b, a);
    if (modelsOverlap(a, b))
        return 0;
    return modelDistancePxState(dictOf(a), dictOf(b));
}
/** px from a round base to a rectangular hull. */
function toRectangle(hull, o) {
    const c = Math.cos(-hull.rot);
    const s = Math.sin(-hull.rot);
    const dx = o.x - hull.x;
    const dy = o.y - hull.y;
    const d = hull.geo.base_dimensions;
    const u = Math.max(0, Math.abs(dx * c - dy * s) - (Number(d.length ?? hull.geo.base_mm) / 2) * MM);
    const v = Math.max(0, Math.abs(dx * s + dy * c) - (Number(d.width ?? hull.geo.base_mm) / 2) * MM);
    return Math.max(0, Math.hypot(u, v) - o.r);
}
const dictOf = (b) => ({ ...b.geo, position: { x: b.x, y: b.y }, rotation: b.rot });
const modelsOverlap = (a, b) => placement.modelsOverlapPx(dictOf(a), dictOf(b));
