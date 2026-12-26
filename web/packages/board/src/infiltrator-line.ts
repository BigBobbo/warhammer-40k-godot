// Board parity #11, row 51: Godot's InfiltratorExclusionVisual as SVG. While a unit with Infiltrators is being
// deployed (DeploymentController.begin_deploy :342-346 -> _show_infiltrator_exclusion :3394-3407), the boundary it may
// not cross: the enemy deployment zone grown by GameConstants.infiltrators_min_enemy_distance_inches (8" in 11e, 9"
// before) with Geometry2D.offset_polygon's default JOIN_SQUARE (Clipper: a convex corner is squared off at the offset
// distance along its bisector, a concave one mitred), clipped to the board; edges lying on the table edge are not
// drawn. Each edge: an 8 px glow (INVALID_RED at 0.15) under a marching-ants dash (12 / 8 px, 2.5 px, 0.8 alpha,
// 25 px/s); the longest edge (at least 40 px) carries the label, 14 px outside the polygon. Everything pulses 0.7..1.0.
// GODOT DEFECT Z3-5 (copied): the label reads "9\" exclusion" in every edition (InfiltratorExclusionVisual.gd:214)
// while the line is drawn at 8" in 11e.
import { clipToRect } from './reserves-band.ts';
import { godotDefectOn } from '@w40k/engine/engine';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state), as in view.ts
type Dict = { [key: string]: any };
type P = { x: number; y: number };

const PX_PER_INCH = 40;
const n = (v: number): string => String(Math.round(v * 100) / 100);
const RED = 'rgb(230,51,51)'; // UIConstants.INVALID_RED Color(0.90, 0.20, 0.20)
const LABEL_BG = 'rgb(26,20,13)'; // UIConstants.OVERLAY_LABEL_BG Color(0.10, 0.08, 0.05)

/** GameConstants.infiltrators_min_enemy_distance_inches */
export function infiltratorsDistanceInches(edition: number): number {
  return edition >= 11 ? 8 : 9;
}

const area = (p: readonly P[]): number => p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]!; return s + a.x * b.y - b.x * a.y; }, 0) / 2;

/** Geometry2D.offset_polygon(poly, delta) with JOIN_SQUARE, delta > 0 growing the polygon. */
export function offsetPolygonSquare(input: readonly P[], delta: number): P[] {
  const poly = area(input) >= 0 ? [...input] : [...input].reverse();
  const len = poly.length;
  if (len < 3) return [];
  // outward unit normals of each edge i -> i+1 (positive area: (dy, -dx))
  const norms: P[] = poly.map((a, i) => {
    const b = poly[(i + 1) % len]!;
    const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { x: (b.y - a.y) / l, y: -(b.x - a.x) / l };
  });
  const dirs: P[] = norms.map((q) => ({ x: -q.y, y: q.x })); // the edge directions
  const out: P[] = [];
  // where the line a + t e meets the line through q perpendicular to v
  const meet = (a: P, e: P, q: P, v: P): P => {
    const t = ((q.x - a.x) * v.x + (q.y - a.y) * v.y) / (e.x * v.x + e.y * v.y);
    return { x: a.x + e.x * t, y: a.y + e.y * t };
  };
  for (let j = 0; j < len; j++) {
    const k = (j + len - 1) % len;
    const v = poly[j]!;
    const nk = norms[k]!;
    const nj = norms[j]!;
    const cross = nk.x * nj.y - nk.y * nj.x;
    const dot = nk.x * nj.x + nk.y * nj.y;
    if (Math.abs(cross) < 1e-9 && dot > 0) {
      out.push({ x: v.x + nj.x * delta, y: v.y + nj.y * delta });
    } else if (cross > 0) {
      // convex: DoSquare — Q on the bisector at the offset distance, the square edge through Q across it
      const bl = Math.hypot(nk.x + nj.x, nk.y + nj.y) || 1;
      const vec = { x: (nk.x + nj.x) / bl, y: (nk.y + nj.y) / bl };
      const q = { x: v.x + vec.x * delta, y: v.y + vec.y * delta };
      out.push(meet({ x: v.x + nk.x * delta, y: v.y + nk.y * delta }, dirs[k]!, q, vec));
      out.push(meet({ x: v.x + nj.x * delta, y: v.y + nj.y * delta }, dirs[j]!, q, vec));
    } else {
      // concave: the two offset edges meet (Clipper's union of the join leaves their intersection)
      const a = { x: v.x + nk.x * delta, y: v.y + nk.y * delta };
      const b = { x: v.x + nj.x * delta, y: v.y + nj.y * delta };
      const ek = dirs[k]!;
      const ej = dirs[j]!;
      const den = ek.x * ej.y - ek.y * ej.x;
      if (Math.abs(den) < 1e-12) out.push(b);
      else {
        const t = ((b.x - a.x) * ej.y - (b.y - a.y) * ej.x) / den;
        out.push({ x: a.x + ek.x * t, y: a.y + ek.y * t });
      }
    }
  }
  return out;
}

/** _show_infiltrator_exclusion's polygon for the deploying player: the enemy zone grown and clipped to the board. */
export function infiltratorExclusion(state: Dict, player: number, edition = 11): P[] {
  const enemy = 3 - player;
  const z = ((state?.board?.deployment_zones ?? []) as Dict[]).find((d) => Number(d.player) === enemy);
  const pts = (z ? (Array.isArray(z.poly) ? z.poly : Array.isArray(z.polygon) ? z.polygon : []) : []) as Dict[];
  const px = pts.map((p) => (Array.isArray(p) ? { x: Number(p[0]) * PX_PER_INCH, y: Number(p[1]) * PX_PER_INCH } : { x: Number(p.x) * PX_PER_INCH, y: Number(p.y) * PX_PER_INCH }));
  if (px.length < 3) return [];
  // Godot's board rectangle is the fixed 44" x 60" (show_exclusion :66-73)
  return clipToRect(offsetPolygonSquare(px, infiltratorsDistanceInches(edition) * PX_PER_INCH), 0, 0, 44 * PX_PER_INCH, 60 * PX_PER_INCH);
}

/** _is_board_edge: both ends on the same board side (5 px). */
function onBoardEdge(a: P, b: P): boolean {
  const W = 44 * PX_PER_INCH;
  const H = 60 * PX_PER_INCH;
  const t = 5;
  return (Math.abs(a.x) < t && Math.abs(b.x) < t) || (Math.abs(a.x - W) < t && Math.abs(b.x - W) < t) || (Math.abs(a.y) < t && Math.abs(b.y) < t) || (Math.abs(a.y - H) < t && Math.abs(b.y - H) < t);
}

/**
 * InfiltratorExclusionVisual._draw ('' with no polygon). `label.state` / `label.edition`: the game (its rules profile) and
 * edition the label is for — GODOT DEFECT Z3-5: Godot labels it "9\" exclusion" in every edition; fixed, the label gives
 * the distance the line is drawn at (infiltratorsDistanceInches: 8" at 11e). Without a state: Godot-faithful.
 */
export function infiltratorLineSvg(poly: readonly P[], label: { state?: unknown; edition?: number } = {}): string {
  if (poly.length < 3) return '';
  const pulse = `<animate attributeName="opacity" values="${[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => n(0.7 + (0.3 * (1 + Math.sin((2 * Math.PI * i) / 8))) / 2)).join(';')}" dur="${n(Math.PI)}s" repeatCount="indefinite"/>`;
  const out = [`<g class="infiltrator-line" pointer-events="none">${pulse}`];
  let best: [P, P] | null = null;
  let bestLen = 0;
  let edges = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    if (onBoardEdge(a, b)) continue;
    edges++;
    out.push(`<line class="glow" x1="${n(a.x)}" y1="${n(a.y)}" x2="${n(b.x)}" y2="${n(b.y)}" stroke="${RED}" stroke-opacity="0.15" stroke-width="8"/>`);
    out.push(`<line class="dash" x1="${n(a.x)}" y1="${n(a.y)}" x2="${n(b.x)}" y2="${n(b.y)}" stroke="${RED}" stroke-opacity="0.8" stroke-width="2.5" stroke-dasharray="12 8"><animate attributeName="stroke-dashoffset" from="0" to="-20" dur="0.8s" repeatCount="indefinite"/></line>`);
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l > bestLen) {
      bestLen = l;
      best = [a, b];
    }
  }
  if (best && bestLen >= 40) {
    const [a, b] = best;
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const d = { x: (b.x - a.x) / bestLen, y: (b.y - a.y) / bestLen };
    let perp = { x: -d.y, y: d.x };
    const c = poly.reduce((s, q) => ({ x: s.x + q.x / poly.length, y: s.y + q.y / poly.length }), { x: 0, y: 0 });
    if (Math.hypot(mid.x - c.x, mid.y - c.y) > Math.hypot(mid.x + perp.x * 10 - c.x, mid.y + perp.y * 10 - c.y)) perp = { x: -perp.x, y: -perp.y };
    const at = { x: mid.x + perp.x * 14, y: mid.y + perp.y * 14 };
    // GODOT DEFECT Z3-5: "9\" exclusion" in every edition (InfiltratorExclusionVisual.gd:214); fixed: the line's own distance
    const inches = godotDefectOn(label.state, 'Z3-5') ? 9 : infiltratorsDistanceInches(label.edition ?? 11);
    const text = `${inches}" exclusion`;
    const tw = text.length * 13 * 0.5;
    out.push(`<g class="infiltrator-label"><rect x="${n(at.x - tw / 2 - 6)}" y="${n(at.y - 13 - 3)}" width="${n(tw + 12)}" height="${n(13 + 6)}" fill="${LABEL_BG}" fill-opacity="0.85"/><text x="${n(at.x)}" y="${n(at.y)}" text-anchor="middle" font-family="sans-serif" font-weight="600" font-size="13" fill="${RED}">${inches}&quot; exclusion</text></g>`);
  }
  out.push('</g>');
  return edges > 0 ? out.join('').replace('<g class="infiltrator-line"', `<g class="infiltrator-line" data-edges="${edges}"`) : '';
}
