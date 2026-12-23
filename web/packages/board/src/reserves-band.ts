// Board parity #11, row 53: Godot's StrategicReservesZoneVisual as SVG — while a unit arriving from Strategic Reserves
// is being set up (Main._is_strategic_reserves_placement :3610-3626: the placement-type override wins, else the unit's
// reserve_type, default strategic_reserves), the band where a model's centre may sit wholly within 6" of a board
// edge: the 6" line pulled in by the base radius of the model about to be placed and the table edge pushed out by it
// (_band_rect_polys). Before battle round 3 (GameState.ingress_opponent_dz_ban_applies, 20.04) the slice inside the
// opponent's deployment zone is carved out and drawn red with "Opponent's DZ — barred until battle round 3"; the rest
// is a faint green fill, the inner 6" boundary a glowing green marching-ants line (12 / 8 px dashes, 25 px/s) and a
// "Reserves: wholly within 6\" of edge" caption on the top band; everything pulses 0.7..1.0 (sin 2t).
// Pure; BoardUI draws it under the tokens (z -4) while such a placement is open.

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state), as in view.ts
type Dict = { [key: string]: any };
type P = { x: number; y: number };

const PX_PER_INCH = 40;
const EDGE_IN = 6;
const n = (v: number): string => String(Math.round(v * 100) / 100);
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** LINE_COLOR / GLOW_COLOR / FILL_COLOR / BANNED_* (:33-47) */
const GREEN = 'rgb(77,255,115)'; // Color(0.3, 1.0, 0.45)
const BANNED_FILL = 'rgb(255,71,71)'; // Color(1.0, 0.28, 0.28, 0.13)
const BANNED_LINE = 'rgb(255,89,89)'; // Color(1.0, 0.35, 0.35, 0.9)

/** Main._is_strategic_reserves_placement for the unit being placed with an optional placement-type override. */
export function isStrategicReservesPlacement(state: Dict, unitId: string, placementType = ''): boolean {
  if (unitId === '') return false;
  if (placementType !== '') return placementType === 'strategic_reserves';
  const u = state?.units?.[unitId];
  if (!u) return false;
  return String(u.reserve_type ?? 'strategic_reserves') === 'strategic_reserves';
}

/** Sutherland–Hodgman: `subject` (any simple polygon) clipped to the axis-aligned rectangle. */
export function clipToRect(subject: readonly P[], x0: number, y0: number, x1: number, y1: number): P[] {
  const edges: Array<[(p: P) => boolean, (a: P, b: P) => P]> = [
    [(p) => p.x >= x0, (a, b) => ({ x: x0, y: a.y + ((b.y - a.y) * (x0 - a.x)) / (b.x - a.x) })],
    [(p) => p.x <= x1, (a, b) => ({ x: x1, y: a.y + ((b.y - a.y) * (x1 - a.x)) / (b.x - a.x) })],
    [(p) => p.y >= y0, (a, b) => ({ x: a.x + ((b.x - a.x) * (y0 - a.y)) / (b.y - a.y), y: y0 })],
    [(p) => p.y <= y1, (a, b) => ({ x: a.x + ((b.x - a.x) * (y1 - a.y)) / (b.y - a.y), y: y1 })],
  ];
  let out: P[] = [...subject];
  for (const [inside, cut] of edges) {
    const input = out;
    out = [];
    for (let i = 0; i < input.length; i++) {
      const cur = input[i]!;
      const prev = input[(i + input.length - 1) % input.length]!;
      if (inside(cur)) {
        if (!inside(prev)) out.push(cut(prev, cur));
        out.push(cur);
      } else if (inside(prev)) out.push(cut(prev, cur));
    }
    if (out.length === 0) break;
  }
  return out;
}

/** GameState.get_deployment_zone_poly_px(player): board.deployment_zones[].poly (inches) in px. */
function zonePx(state: Dict, player: number): P[] {
  for (const z of (state?.board?.deployment_zones ?? []) as Dict[]) {
    if (Number(z.player) !== player) continue;
    const pts = (Array.isArray(z.poly) ? z.poly : Array.isArray(z.polygon) ? z.polygon : []) as Dict[];
    return pts.map((p) => (Array.isArray(p) ? { x: Number(p[0]) * PX_PER_INCH, y: Number(p[1]) * PX_PER_INCH } : { x: Number(p.x) * PX_PER_INCH, y: Number(p.y) * PX_PER_INCH }));
  }
  return [];
}

export interface ReservesBand {
  w: number;
  h: number;
  /** nearest / furthest a centre may sit from its edge, px */
  outer: number;
  inner: number;
  /** the four band rectangles [x0, y0, x1, y1] */
  rects: Array<[number, number, number, number]>;
  /** the carved-out opponent-DZ slices (empty from round 3) */
  banned: P[][];
  /** the opponent's zone the slices come from (for masking the legal part) */
  zone: P[];
}

/** StrategicReservesZoneVisual.show_zone's geometry for the unit being placed (its first live model's base). */
export function reservesBand(state: Dict, unitId: string, arrivingOwner = 0): ReservesBand | null {
  const u = state?.units?.[unitId];
  if (!u) return null;
  const size = state?.board?.size ?? {};
  const w = (Number(size.width) > 0 ? Number(size.width) : 44) * PX_PER_INCH;
  const h = (Number(size.height) > 0 ? Number(size.height) : 60) * PX_PER_INCH;
  const bandPx = Math.min(EDGE_IN * PX_PER_INCH, Math.min(w, h) / 2);
  // current_placement_base_radius_inches: base_mm / 2 of the model about to be placed (the formation's first)
  const m = ((u.models ?? []) as Dict[]).find((q) => q.alive !== false) ?? {};
  const r = Math.min(Math.max(((Number(m.base_mm ?? 32) / 2) / 25.4) * PX_PER_INCH, 0), bandPx);
  const outer = r;
  const inner = bandPx - r;
  if (inner <= outer) return null;
  const rects: Array<[number, number, number, number]> = [
    [outer, outer, w - outer, inner],
    [outer, h - inner, w - outer, h - outer],
    [outer, inner, inner, h - inner],
    [w - inner, inner, w - outer, h - inner],
  ];
  const round = Number(state?.meta?.battle_round ?? 1);
  const arriving = arrivingOwner > 0 ? arrivingOwner : Number(state?.meta?.active_player ?? 1);
  const zone = round < 3 ? zonePx(state, 3 - arriving) : [];
  const banned = zone.length >= 3 ? rects.map(([x0, y0, x1, y1]) => clipToRect(zone, x0, y0, x1, y1)).filter((p) => p.length >= 3) : [];
  return { w, h, outer, inner, rects, banned, zone: banned.length > 0 ? zone : [] };
}

const poly = (pts: readonly P[]): string => pts.map((p) => `${n(p.x)},${n(p.y)}`).join(' ');

/** StrategicReservesZoneVisual._draw ('' when there is no band). */
export function reservesBandSvg(b: ReservesBand | null, id = 'sr'): string {
  if (!b) return '';
  const { w, h, outer, inner } = b;
  const pulse = `<animate attributeName="opacity" values="${[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => n(0.7 + (0.3 * (1 + Math.sin((2 * Math.PI * i) / 8))) / 2)).join(';')}" dur="${n(Math.PI)}s" repeatCount="indefinite"/>`;
  const march = `<animate attributeName="stroke-dashoffset" from="0" to="-20" dur="0.8s" repeatCount="indefinite"/>`;
  // the frame: the outer rectangle less the inner one (even-odd)
  const frame = `M${n(outer)} ${n(outer)}H${n(w - outer)}V${n(h - outer)}H${n(outer)}Z M${n(inner)} ${n(inner)}H${n(w - inner)}V${n(h - inner)}H${n(inner)}Z`;
  const ring = `M${n(inner)} ${n(inner)}H${n(w - inner)}V${n(h - inner)}H${n(inner)}Z`;
  const masked = b.zone.length >= 3;
  const out = [`<g class="reserves-band" data-banned="${b.banned.length}" pointer-events="none">${pulse}`];
  if (masked) out.push(`<defs><mask id="${id}-legal" maskUnits="userSpaceOnUse" x="0" y="0" width="${n(w)}" height="${n(h)}"><rect x="0" y="0" width="${n(w)}" height="${n(h)}" fill="#fff"/><polygon points="${poly(b.zone)}" fill="#000"/></mask></defs>`);
  const m = masked ? ` mask="url(#${id}-legal)"` : '';
  out.push(`<path class="band-fill" d="${frame}" fill-rule="evenodd" fill="${GREEN}" fill-opacity="0.07"${m}/>`);
  // the inner 6" boundary (glow + marching ants), the barred stretch masked out (_inner_boundary_runs)
  out.push(`<path class="band-glow" d="${ring}" fill="none" stroke="${GREEN}" stroke-opacity="0.15" stroke-width="8"${m}/>`);
  out.push(`<path class="band-line" d="${ring}" fill="none" stroke="${GREEN}" stroke-opacity="0.85" stroke-width="2.5" stroke-dasharray="12 8"${m}>${march}</path>`);
  for (const p of b.banned) {
    out.push(`<polygon class="band-banned" points="${poly(p)}" fill="${BANNED_FILL}" fill-opacity="0.13" stroke="${BANNED_LINE}" stroke-opacity="0.9" stroke-width="2.5" stroke-dasharray="12 8">${march}</polygon>`);
  }
  const label = (text: string, x: number, y: number, color: string): string => {
    const tw = text.length * 13 * 0.5;
    return `<g class="band-label"><rect x="${n(x - tw / 2 - 6)}" y="${n(y - 13 / 2 - 3)}" width="${n(tw + 12)}" height="${n(13 + 6)}" fill="rgb(13,26,15)" fill-opacity="0.85"/><text x="${n(x)}" y="${n(y + 4.5)}" text-anchor="middle" font-family="sans-serif" font-weight="600" font-size="13" fill="${color}">${esc(text)}</text></g>`;
  };
  out.push(label('Reserves: wholly within 6" of edge', w / 2, Math.min(EDGE_IN * PX_PER_INCH, Math.min(w, h) / 2) / 2, GREEN));
  for (const p of b.banned) {
    const c = p.reduce((s, q) => ({ x: s.x + q.x / p.length, y: s.y + q.y / p.length }), { x: 0, y: 0 });
    out.push(label("Opponent's DZ — barred until battle round 3", c.x, c.y, BANNED_LINE));
  }
  out.push('</g>');
  return out.join('');
}
