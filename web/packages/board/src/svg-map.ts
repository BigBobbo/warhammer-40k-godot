// The map half of a board SVG (one board, decision D1/S4): battlefield, grid, deployment zones, terrain (+ walls),
// objectives and the host layer slots, from a BoardView. Import-light on purpose (only markup.ts and types): the
// Combat Calc draws its map with renderMapSvg without pulling the engine, the units, the grass surface, the scatter
// or the silhouettes into its bundle (C1). renderBoardSvg (svg.ts) draws its map through mapSvgParts, so there is
// one map code path; the grass surface, the scatter props and the objective labels come in through `hooks`.
import type { BoardView, ObjectiveView, TerrainView, ZoneView } from './view.ts';
import { esc, PX_PER_INCH } from './markup.ts';

/** Where a host overlay layer is drawn (between the board's own layers). */
export type BoardLayerSlot = 'under-map' | 'under-terrain' | 'under-objectives' | 'under-units' | 'over-units' | 'over-labels';
export const LAYER_SLOTS: readonly BoardLayerSlot[] = ['under-map', 'under-terrain', 'under-objectives', 'under-units', 'over-units', 'over-labels'];

/**
 * A host overlay: SVG markup drawn in a slot, inside `<g class="layer" data-layer="id">`.
 * `units`: the layer's coordinates — 'px' (board px, the default) or 'in' (inches, as the calc's
 * overlays draw them: wrapped in `transform="scale(PX_PER_INCH)"`).
 * A layer does not take pointer events (`pointer-events="none"`), so a ruler drawn over a unit
 * leaves its token clickable and draggable; `interactive: true` lets the layer take them.
 */
export interface BoardLayer {
  id: string;
  slot: BoardLayerSlot;
  svg: string | ((v: BoardView) => string);
  units?: 'px' | 'in';
  interactive?: boolean;
}

/**
 * One element's paint under a theme: SVG presentation attributes (board px). `r` overrides a circle's radius (an
 * objective's ring / marker); `attrs` is extra raw markup appended to the element (e.g. a data-* attribute).
 */
export interface ThemePaint {
  fill: string;
  fillOpacity?: number;
  stroke: string;
  strokeOpacity?: number;
  strokeWidth: number;
  dash?: string;
  r?: number;
  attrs?: string;
}

/**
 * A board theme (one board, decision D3: the Combat Calc draws its map with renderBoardSvg). Every field is optional;
 * a field left out draws as without a theme, so `{}` (or no theme) is byte-identical to the default output.
 *   battlefield  the battlefield rectangle's fill (and an edge)
 *   grid         false: no 6" grid
 *   mapGroupId   the map (grid, zones, terrain, objectives) in `<g class="map" id=…>` (opacity: mapOpacity, default 1)
 *   zone         each deployment zone's paint
 *   terrain      each terrain piece's paint
 *   objective    per objective, drawn in order (outlines / ring, then the marker): `hostOutline` outlines each piece
 *                in `hosts` (the terrain listed in its hosts, area pieces when the view knows the class), `ring` the
 *                range circle, `marker` the marker; null = not drawn. `hosts` is what the callback gets to choose from.
 */
export interface BoardTheme {
  battlefield?: { fill: string; stroke?: string; strokeWidth?: number };
  grid?: boolean;
  mapGroupId?: string;
  zone?: (z: ZoneView) => ThemePaint;
  terrain?: (t: TerrainView) => ThemePaint;
  objective?: (o: ObjectiveView, hosts: TerrainView[]) => { hostOutline?: ThemePaint | null; ring?: ThemePaint | null; marker?: ThemePaint | null };
}

/** A ThemePaint as attributes (leading space). */
export function paintAttrs(p: ThemePaint): string {
  return ` fill="${esc(p.fill)}"${p.fillOpacity !== undefined ? ` fill-opacity="${n(p.fillOpacity)}"` : ''} stroke="${esc(p.stroke)}"${p.strokeOpacity !== undefined ? ` stroke-opacity="${n(p.strokeOpacity)}"` : ''} stroke-width="${n(p.strokeWidth)}"${p.dash ? ` stroke-dasharray="${esc(p.dash)}"` : ''}${p.attrs ? ` ${p.attrs}` : ''}`;
}


export const DEFAULT_COLORS: { [player: number]: { fill: string; stroke: string; zone: string } } = {
  1: { fill: '#3d7bd9', stroke: '#16335f', zone: '#3d7bd9' },
  2: { fill: '#d9483d', stroke: '#5f1a16', zone: '#d9483d' },
};
export const NEUTRAL = { fill: '#9a9a9a', stroke: '#444444', zone: '#9a9a9a' };

const TERRAIN_FILL: { [k: string]: string } = { ruins: '#8a8172', woods: '#5d7a4a', crater: '#7a6a55', barricade: '#6b6b6b', container: '#6f7c85', hill: '#8f9a6a' };

/** Number for SVG output: at most 2 decimals, no trailing zeros, no "-0". */
export function n(v: number): string {
  const r = Math.round(v * 100) / 100;
  const s = (Object.is(r, -0) ? 0 : r).toFixed(2).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
}


const pts = (ps: Array<{ x: number; y: number }>): string => ps.map((p) => `${n(p.x)},${n(p.y)}`).join(' ');

const WALL_STYLE: { [type: string]: [string, number, number] } = {
  solid: ['rgb(64,64,56)', 1, 6],
  window: ['rgb(102,128,153)', 0.8, 4],
  door: ['rgb(115,89,51)', 0.9, 5],
};


/** The map options (a subset of SvgOptions). */
export interface MapSvgOptions {
  layers?: readonly BoardLayer[];
  mapOpacity?: number;
  colors?: { [player: number]: { fill: string; stroke: string; zone: string } };
  theme?: BoardTheme;
  /** Rendered width attribute (renderMapSvg). */
  width?: number;
  /**
   * Main.update_deployment_zone_visibility / _toggle_deployment_zones: each player's zone 'active' (bright), 'dimmed'
   * (the opponent's while a player deploys) or 'hidden' (after deployment until Z). A player left out keeps the plain look.
   */
  zoneLook?: { [player: number]: ZoneLook };
}

export type ZoneLook = 'active' | 'dimmed' | 'hidden';

/** What renderBoardSvg adds to the map (svg.ts): its grass surface, frame, scatter and objective labels. */
export interface MapHooks {
  surface?: (w: number, h: number) => string;
  gridStroke?: string;
  frame?: (w: number, h: number) => string;
  scatter?: (t: TerrainView) => string;
  objectiveLabels?: (o: ObjectiveView) => string;
  /** The mission markers on the terrain areas (objective-markers.ts areaBadgesSvg). */
  areaBadges?: (v: BoardView) => string;
}

/** A slot's host layers, each in `<g class="layer" data-layer="id">`. */
export function layerSlotSvg(v: BoardView, layers: readonly BoardLayer[], where: BoardLayerSlot): string[] {
  const out: string[] = [];
  for (const l of layers) {
    if (l.slot !== where) continue;
    const body = typeof l.svg === 'function' ? l.svg(v) : l.svg;
    const sc = l.units === 'in' ? ` transform="scale(${n(PX_PER_INCH)})"` : '';
    const pe = l.interactive === true ? '' : ' pointer-events="none"';
    out.push(`<g class="layer" data-layer="${esc(l.id)}"${pe}${sc}>${body}</g>`);
  }
  return out;
}

/** The map's SVG elements: battlefield, the under-map slot, grid, zones, the under-terrain slot, terrain, walls, the under-objectives slot, objectives. */
export function mapSvgParts(v: BoardView, opts: MapSvgOptions, slot: (where: BoardLayerSlot, into: string[]) => void, col: (p: number) => { fill: string; stroke: string; zone: string }, hooks: MapHooks = {}): string[] {
  const out: string[] = [];
  const th = opts.theme ?? {};
  const bf = th.battlefield;
  out.push(hooks.surface ? hooks.surface(v.widthPx, v.heightPx) : `<rect class="battlefield" x="0" y="0" width="${n(v.widthPx)}" height="${n(v.heightPx)}" fill="${bf ? esc(bf.fill) : '#c9c2a6'}"${bf?.stroke ? ` stroke="${esc(bf.stroke)}" stroke-width="${n(bf.strokeWidth ?? 1)}"` : ''}/>`);
  slot('under-map', out);
  const faded = opts.mapOpacity !== undefined && opts.mapOpacity !== 1;
  if (th.mapGroupId !== undefined) out.push(`<g class="map" id="${esc(th.mapGroupId)}" opacity="${n(opts.mapOpacity ?? 1)}">`);
  else if (faded) out.push(`<g class="map" opacity="${n(opts.mapOpacity!)}">`);
  if (th.grid !== false) {
    // 1" grid every 6" (BoardVisual: Color(0.2, 0.45, 0.2, 0.2) on the grass)
    out.push(`<g class="grid" ${hooks.gridStroke ?? 'stroke="#b5ae92"'} stroke-width="1">`);
    for (let x = 240; x < v.widthPx; x += 240) out.push(`<line x1="${n(x)}" y1="0" x2="${n(x)}" y2="${n(v.heightPx)}"/>`);
    for (let y = 240; y < v.heightPx; y += 240) out.push(`<line x1="0" y1="${n(y)}" x2="${n(v.widthPx)}" y2="${n(y)}"/>`);
    out.push('</g>');
  }
  if (hooks.frame) out.push(hooks.frame(v.widthPx, v.heightPx));
  out.push('<g class="zones">');
  for (const z of v.zones) {
    const look = opts.zoneLook?.[z.player];
    // hidden zones stay in the DOM (display none) so a host can still read them
    const lookAttrs = look === undefined ? '' : ` data-look="${look}"${look === 'hidden' ? ' display="none"' : look === 'dimmed' ? ' opacity="0.4"' : ''}`;
    if (th.zone) out.push(`<polygon class="zone" data-player="${z.player}" points="${pts(z.points)}"${paintAttrs(th.zone(z))}${lookAttrs}/>`);
    else if (look === 'active') out.push(`<polygon class="zone" data-player="${z.player}" points="${pts(z.points)}" fill="${col(z.player).zone}" fill-opacity="0.2" stroke="${col(z.player).zone}" stroke-opacity="1" stroke-width="4" stroke-dasharray="12 8"${lookAttrs}/>`);
    else out.push(`<polygon class="zone" data-player="${z.player}" points="${pts(z.points)}" fill="${col(z.player).zone}" fill-opacity="0.12" stroke="${col(z.player).zone}" stroke-opacity="0.6" stroke-width="3" stroke-dasharray="12 8"${lookAttrs}/>`);
  }
  out.push('</g>');
  slot('under-terrain', out);
  out.push('<g class="terrain">');
  for (const t of v.terrain) {
    if (th.terrain) {
      out.push(`<polygon class="terrain-piece" data-terrain="${esc(t.id)}" data-type="${esc(t.type)}" points="${pts(t.points)}"${paintAttrs(th.terrain(t))}/>`);
      continue;
    }
    const fill = TERRAIN_FILL[t.type] ?? '#7d7466';
    const op = t.category === 'dense' || t.heightCategory === 'tall' ? 0.75 : 0.5;
    out.push(`<polygon class="terrain-piece" data-terrain="${esc(t.id)}" data-type="${esc(t.type)}" points="${pts(t.points)}" fill="${fill}" fill-opacity="${op}" stroke="#3b362d" stroke-width="2"/>`);
  }
  // parity #34: the scatter props (z 1: over the terrain fills, under the walls)
  if (hooks.scatter) for (const t of v.terrain) out.push(hooks.scatter(t));
  // parity #33: TerrainVisual's wall lines over the pieces (z 2), in its tactical-map colours and widths
  const walls = v.terrain.flatMap((t) => t.walls.map((w) => ({ ...w, id: t.id })));
  if (walls.length > 0) {
    out.push('<g class="walls" pointer-events="none">');
    for (const w of walls) {
      const [c, o, wd] = WALL_STYLE[w.type] ?? WALL_STYLE.solid;
      out.push(`<line class="wall" data-terrain="${esc(w.id)}" data-wall="${esc(w.type)}" x1="${n(w.a.x)}" y1="${n(w.a.y)}" x2="${n(w.b.x)}" y2="${n(w.b.y)}" stroke="${c}" stroke-opacity="${o}" stroke-width="${wd}"/>`);
    }
    out.push('</g>');
  }
  out.push('</g>');
  slot('under-objectives', out);
  out.push('<g class="objectives">');
  if (th.objective) {
    // themed: per objective, its host outlines / ring, then its marker (the calc's order)
    for (const o of v.objectives) {
      const hosts = v.terrain.filter((t) => (o.hosts ?? []).includes(t.id) && (t.pieceClass === undefined || t.pieceClass === 'area'));
      const p = th.objective(o, hosts);
      if (p.hostOutline) for (const h of hosts) out.push(`<polygon class="objective-host" data-objective="${esc(o.id)}" data-terrain="${esc(h.id)}" points="${pts(h.points)}"${paintAttrs(p.hostOutline)}/>`);
      if (p.ring) out.push(`<circle class="objective-range" data-objective="${esc(o.id)}" cx="${n(o.x)}" cy="${n(o.y)}" r="${n(p.ring.r ?? o.controlR)}"${paintAttrs(p.ring)}/>`);
      if (p.marker) out.push(`<circle class="objective" data-objective="${esc(o.id)}" data-controller="${o.controller}" cx="${n(o.x)}" cy="${n(o.y)}" r="${n(p.marker.r ?? o.markerR)}"${paintAttrs(p.marker)}/>`);
    }
  } else for (const o of v.objectives) {
    const c = o.controller > 0 ? col(o.controller).fill : '#ffffff';
    out.push(`<circle class="objective-range" data-objective="${esc(o.id)}" cx="${n(o.x)}" cy="${n(o.y)}" r="${n(o.controlR)}" fill="none" stroke="${c}" stroke-width="2" stroke-dasharray="6 6"/>`);
  }
  if (!th.objective) for (const o of v.objectives) {
    const c = o.controller > 0 ? col(o.controller).fill : '#f2e6b8';
    out.push(`<circle class="objective" data-objective="${esc(o.id)}" data-controller="${o.controller}" cx="${n(o.x)}" cy="${n(o.y)}" r="${n(o.markerR)}" fill="${c}" stroke="#2b2b2b" stroke-width="3"/>`);
  }
  // parity #8: ObjectiveVisual's id / control-state labels and badges (z 2: over the circles, under the tokens' z 10)
  if (hooks.objectiveLabels) for (const o of v.objectives) out.push(hooks.objectiveLabels(o));
  const marks = hooks.areaBadges?.(v) ?? '';
  if (marks !== '') out.push(marks);
  out.push('</g>');
  if (th.mapGroupId !== undefined || faded) out.push('</g>');
  return out;
}

/**
 * The map alone as an `<svg>` (the calc's board, S4): battlefield, the layer slots, the (themed) map, and empty units
 * and labels groups (hosts draw their tokens as layers). No engine import: the view is the host's (e.g. built from
 * the calc's own terrain-11e tables).
 */
export function renderMapSvg(v: BoardView, opts: MapSvgOptions = {}): string {
  const colors = opts.colors ?? DEFAULT_COLORS;
  const col = (p: number): { fill: string; stroke: string; zone: string } => colors[p] ?? NEUTRAL;
  const layers = opts.layers ?? [];
  const slot = (where: BoardLayerSlot, into: string[]): void => {
    into.push(...layerSlotSvg(v, layers, where));
  };
  const size = opts.width !== undefined ? ` width="${n(opts.width)}" height="${n((opts.width * v.heightPx) / v.widthPx)}"` : '';
  // overflow="visible": a host nests the map in its own <svg> (the calc's Board, in inches). A nested <svg> clips to its
  // viewport by default, which cut the outer half of the battlefield's edge stroke (and anything a layer draws past the
  // edge); the calc's own board drew those (Web CI parity calc-board-tablet, 2026-12-25). A root <svg> clips anyway.
  const out: string[] = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(v.widthPx)} ${n(v.heightPx)}"${size} overflow="visible" class="w40k-board w40k-map">`];
  out.push(...mapSvgParts(v, opts, slot, col));
  slot('under-units', out);
  out.push('<g class="units"></g>');
  slot('over-units', out);
  out.push('<g class="labels"></g>');
  slot('over-labels', out);
  out.push('</svg>');
  return out.join('\n');
}
