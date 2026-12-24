// Board parity #11, row 65: Godot's DisembarkController._draw_range_indicator (DisembarkController.gd:173-243) as SVG.
// While an embarked unit is being set up (the 'disembark' board move), the transport's base grown by the set-up
// range (setup_range_inches: 3", or the disembark template's distance) is outlined in light blue (RANGE_COLOR
// Color(0.3, 0.6, 1.0, 0.3), 2 px, z -1): a circle for a round base (radius + range), a rounded rectangle for a
// rectangular hull (the four corners arcs of the range), the oval offset along its normals for an oval; with no
// base, a 32 mm base's radius + range. Pure; BoardUI draws it under the draft ghosts.
import { baseView } from './view.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state), as in view.ts
type Dict = { [key: string]: any };

const PX_PER_INCH = 40;
const n = (v: number): string => String(Math.round(v * 100) / 100);
/** RANGE_COLOR (:49) */
const RANGE = 'rgb(77,153,255)';

/** The outline points (board px) round the transport of `unitId`, `rangeInches` out; [] when it is not embarked. */
export function disembarkRangePoints(state: Dict, unitId: string, rangeInches = 3): Array<{ x: number; y: number }> {
  const transportId = String(state?.units?.[unitId]?.embarked_in ?? '');
  const t = state?.units?.[transportId];
  const m = ((t?.models ?? []) as Dict[]).find((q) => q.alive !== false && q.position);
  if (!m) return [];
  const range = rangeInches * PX_PER_INCH;
  const cx = Number(m.position.x);
  const cy = Number(m.position.y);
  const rot = Number(m.rotation ?? 0);
  const world = (x: number, y: number): { x: number; y: number } => ({ x: cx + x * Math.cos(rot) - y * Math.sin(rot), y: cy + x * Math.sin(rot) + y * Math.cos(rot) });
  const b = baseView(m);
  const out: Array<{ x: number; y: number }> = [];
  if (b.type === 'rectangular') {
    // _draw_rounded_rect_range: a 12-segment quarter arc of the range round each corner
    const hl = b.length / 2;
    const hw = b.width / 2;
    const corners: Array<[number, number, number]> = [[hl, -hw, -Math.PI / 2], [hl, hw, 0], [-hl, hw, Math.PI / 2], [-hl, -hw, Math.PI]];
    for (const [x0, y0, a0] of corners) for (let i = 0; i <= 12; i++) { const a = a0 + (i / 12) * (Math.PI / 2); out.push(world(x0 + Math.cos(a) * range, y0 + Math.sin(a) * range)); }
    out.push(out[0]!); // close the outline (the top offset edge)
  } else if (b.type === 'oval') {
    // _draw_oval_offset_range: each edge point pushed out along the (unnormalised semi-axis) normal
    for (let i = 0; i <= 64; i++) {
      const t2 = (i / 64) * 2 * Math.PI;
      const ex = b.rx * Math.cos(t2);
      const ey = b.ry * Math.sin(t2);
      let nx = b.ry * Math.cos(t2);
      let ny = b.rx * Math.sin(t2);
      const l = Math.hypot(nx, ny);
      if (l > 0.001) { nx /= l; ny /= l; }
      out.push(world(ex + nx * range, ey + ny * range));
    }
  } else {
    const r = b.r + range;
    for (let i = 0; i <= 64; i++) { const a = (i / 64) * 2 * Math.PI; out.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r }); }
  }
  return out;
}

export function disembarkRangeSvg(points: ReadonlyArray<{ x: number; y: number }>, transportId = ''): string {
  if (points.length < 3) return '';
  return `<g class="disembark-range" data-transport="${transportId}" pointer-events="none"><polyline points="${points.map((p) => `${n(p.x)},${n(p.y)}`).join(' ')}" fill="none" stroke="${RANGE}" stroke-opacity="0.3" stroke-width="2"/></g>`;
}
