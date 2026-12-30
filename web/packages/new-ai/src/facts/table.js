// The battlefield as the AI reads it: sight blockers, objectives and deployment zones. Fixed for the
// whole game, so it is worked out once.
import { halfSpan, inPolygon, pointToPolygon, segmentTouches, PX } from './geometry.ts';
import { other } from '../position.ts';
const pts = (v) => (Array.isArray(v) ? v : (v?.data ?? [])).map((p) => (Array.isArray(p) ? { x: Number(p[0]), y: Number(p[1]) } : { x: Number(p.x), y: Number(p.y) }));
export class Table {
    width;
    height;
    objectives;
    zones;
    pieces;
    areas;
    sightCache = new Map();
    constructor(board) {
        this.width = Number(board.size?.width ?? 44) * PX;
        this.height = Number(board.size?.height ?? 60) * PX;
        const zone = (p) => pts((board.deployment_zones ?? []).find((z) => Number(z.player) === p)?.poly ?? []).map((q) => ({ x: q.x * PX, y: q.y * PX }));
        this.zones = { 1: zone(1), 2: zone(2) };
        const raw = (board.terrain_features ?? board.terrain ?? []);
        this.pieces = raw.map((t) => {
            const poly = pts(t.polygon);
            const xs = poly.map((p) => p.x);
            const ys = poly.map((p) => p.y);
            return {
                id: String(t.id),
                group: String(t.link_group ?? t.id),
                area: String(t.piece_class ?? 'area') !== 'feature',
                dense: t.category === 'dense',
                solid: t.category === 'light' || t.category === 'dense',
                poly,
                x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys),
            };
        }).filter((p) => p.poly.length >= 3 && p.solid);
        this.areas = this.pieces.filter((p) => p.area);
        this.objectives = (board.objectives ?? []).map((o) => {
            const src = new Set((o.source_pieces ?? []).map(String));
            return {
                id: String(o.id),
                at: { x: Number(o.position.x), y: Number(o.position.y) },
                areas: raw.filter((t) => src.has(String(t.id))).map((t) => pts(t.polygon)),
                home: o.designation === 'home' ? Number(String(o.zone).replace('player', '')) || 0 : 0,
                central: o.designation === 'central',
                noMansLand: String(o.zone) === 'no_mans_land',
            };
        });
    }
    /** Whether a straight line of sight between two points is clear (06.01, 13.10). Checked on a half-inch grid. */
    sees(a, b) {
        const g = PX / 2;
        const ax = Math.round(a.x / g), ay = Math.round(a.y / g), bx = Math.round(b.x / g), by = Math.round(b.y / g);
        const ka = ax * 128 + ay, kb = bx * 128 + by;
        const key = ka < kb ? ka * 16384 + kb : kb * 16384 + ka;
        let hit = this.sightCache.get(key);
        if (hit === undefined) {
            if (this.sightCache.size > 400000)
                this.sightCache.clear();
            hit = this.clear({ x: ax * g, y: ay * g }, { x: bx * g, y: by * g });
            this.sightCache.set(key, hit);
        }
        return hit;
    }
    clear(a, b) {
        const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
        const inside = new Set();
        for (const p of this.areas)
            if ((this.near(p, a) && inPolygon(a, p.poly)) || (this.near(p, b) && inPolygon(b, p.poly)))
                inside.add(p.group);
        for (const p of this.pieces) {
            if (p.x1 < x0 || p.x0 > x1 || p.y1 < y0 || p.y0 > y1)
                continue;
            if (p.area ? inside.has(p.group) : !p.dense || inPolygon(a, p.poly) || inPolygon(b, p.poly))
                continue;
            if (segmentTouches(a, b, p.poly))
                return false;
        }
        return true;
    }
    near(p, q) {
        return q.x >= p.x0 && q.x <= p.x1 && q.y >= p.y0 && q.y <= p.y1;
    }
    /** The base touches a dense terrain area (13.08 cover, 13.09 hidden). */
    inDense(b) {
        for (const p of this.areas) {
            if (!p.dense || b.x + b.r < p.x0 || b.x - b.r > p.x1 || b.y + b.r < p.y0 || b.y - b.r > p.y1)
                continue;
            if (pointToPolygon(b, p.poly) < b.r)
                return true;
        }
        return false;
    }
    /** px from the base's edge to being within range of the objective (0: within range, 14.02). */
    toObjective(b, o) {
        let best = Infinity;
        if (o.areas.length === 0)
            best = Math.max(0, Math.hypot(b.x - o.at.x, b.y - o.at.y) - 3.8 * PX);
        else
            for (const a of o.areas)
                best = Math.min(best, pointToPolygon(b, a));
        return Math.max(0, best - (b.round ? b.r : b.r * 0.75));
    }
    onBoard(b) {
        const { x, y } = halfSpan(b);
        return b.x >= x && b.y >= y && b.x <= this.width - x && b.y <= this.height - y;
    }
    /** The middle of a seat's deployment zone. */
    zoneCentre(seat) {
        const z = this.zones[seat];
        if (z.length === 0)
            return { x: this.width / 2, y: this.height / 2 };
        return { x: z.reduce((s, p) => s + p.x, 0) / z.length, y: z.reduce((s, p) => s + p.y, 0) / z.length };
    }
    /** px from the point to the enemy's deployment zone. */
    toEnemyZone(p, seat) {
        return pointToPolygon(p, this.zones[other(seat)]);
    }
}
