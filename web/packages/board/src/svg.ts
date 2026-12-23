// BoardView -> SVG markup (a string, so it renders the same in Node tests and
// the browser). Deterministic: numbers are printed with at most 2 decimals and
// elements come in state order, so the output is snapshot-testable.
//
// Layers (bottom to top): battlefield, deployment zones, terrain, objective
// control ranges, objective markers, model bases, unit labels, HUD; host overlay
// layers (SvgOptions.layers: rulers, range rings, sight, plan trails, …) go into
// named slots between them (one board for the calc, the game and the what-if). Every
// interactive element carries data-* ids (data-unit, data-model, data-objective,
// data-terrain) for the Phase 5 controllers and the e2e tests.

import { boardView, PX_PER_INCH } from './view.ts';
import type { BaseView, BoardView, ModelView, ViewOptions } from './view.ts';
import { objectiveLabelsSvg } from './objective-markers.ts';
import { modelTypeRingSvg, namePlateSvg, specialWeaponSvg } from './token-markers.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
type Dict = { [key: string]: any };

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

export interface SvgOptions extends ViewOptions {
  /** Host overlay layers (none by default: the output is then unchanged). */
  layers?: readonly BoardLayer[];
  /**
   * Opacity of the map (grid, zones, terrain, objectives) over an 'under-map' layer such as a table
   * photo (the calc's MAP_OVER_PHOTO: 0 photo only, 0.45 both). Default 1: no group, output unchanged.
   */
  mapOpacity?: number;
  /** ObjectiveVisual's text over each objective (id, control state, Tempting Target / Loot / card-action badges). Default: as `labels`. */
  objectiveLabels?: boolean;
  /** Unit name labels at each unit's centre. Default true. */
  labels?: boolean;
  /** The unit-state styles (selected / can-act / target / ... outlines) inside the SVG. Default true. */
  stateStyles?: boolean;
  /** A one-line caption (round / player / phase) in the top-left corner. Default true. */
  hud?: boolean;
  /** Extra caption text appended to the HUD (e.g. the action label). */
  caption?: string;
  /** Rendered width attribute (the viewBox stays in board px). Default: no width/height attributes (fills its box). */
  width?: number;
  /** Player colours. */
  colors?: { [player: number]: { fill: string; stroke: string; zone: string } };
}

export const DEFAULT_COLORS: { [player: number]: { fill: string; stroke: string; zone: string } } = {
  1: { fill: '#3d7bd9', stroke: '#16335f', zone: '#3d7bd9' },
  2: { fill: '#d9483d', stroke: '#5f1a16', zone: '#d9483d' },
};
const NEUTRAL = { fill: '#9a9a9a', stroke: '#444444', zone: '#9a9a9a' };

const TERRAIN_FILL: { [k: string]: string } = { ruins: '#8a8172', woods: '#5d7a4a', crater: '#7a6a55', barricade: '#6b6b6b', container: '#6f7c85', hill: '#8f9a6a' };
const PHASES: { [p: number]: string } = { 0: 'Formations', 1: 'Deployment', 2: 'Redeployment', 3: 'Roll-off', 4: 'Scout', 5: 'Scout moves', 6: 'Command', 7: 'Movement', 8: 'Shooting', 9: 'Charge', 10: 'Fight', 11: 'Scoring', 12: 'Morale', 13: 'First-turn roll-off' };

/** Number for SVG output: at most 2 decimals, no trailing zeros, no "-0". */
export function n(v: number): string {
  const r = Math.round(v * 100) / 100;
  const s = (Object.is(r, -0) ? 0 : r).toFixed(2).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
}

/** XML text / attribute escape. */
export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const pts = (ps: Array<{ x: number; y: number }>): string => ps.map((p) => `${n(p.x)},${n(p.y)}`).join(' ');

/** SVG markup of one base centred on the origin (local axes). */
export function baseShape(b: BaseView, attrs: string): string {
  switch (b.type) {
    case 'circular':
      return `<circle r="${n(b.r)}" ${attrs}/>`;
    case 'oval':
      return `<ellipse rx="${n(b.rx)}" ry="${n(b.ry)}" ${attrs}/>`;
    default:
      return `<rect x="${n(-b.length / 2)}" y="${n(-b.width / 2)}" width="${n(b.length)}" height="${n(b.width)}" ${attrs}/>`;
  }
}

/**
 * The unit-state outlines BoardUI sets as classes on `g.unit` (and objectives), carried by the SVG itself so every host
 * shows them (the game app had none: only the demo page styled them). TokenVisual's selection ring pulses
 * (_draw_selection_ring: alpha 0.6..1.0); the others are steady. Scoped to this board's root.
 */
export const BOARD_STATE_CSS = [
  '.w40k-board g.unit.can-act .model > :first-child { stroke: #fff; stroke-width: 4; }',
  '.w40k-board g.unit.selected .model > :first-child { stroke: #ffd400; stroke-width: 6; animation: w40k-sel-pulse 1.6s ease-in-out infinite; }',
  '.w40k-board g.unit.highlight .model > :first-child { stroke: #b14dff; stroke-width: 6; }',
  '.w40k-board g.unit.window-target .model > :first-child { stroke: #ffb400; stroke-width: 6; stroke-dasharray: 10 5; }',
  '.w40k-board circle.objective.window-target { stroke: #ffb400; stroke-width: 8; stroke-dasharray: 10 5; cursor: pointer; }',
  '.w40k-board g.unit.target .model > :first-child { stroke: #ff2d2d; stroke-width: 6; stroke-dasharray: 10 5; }',
  '.w40k-board g.unit.chosen .model > :first-child { stroke: #ff2d2d; stroke-width: 8; stroke-dasharray: none; }',
  '.w40k-board g.unit { cursor: pointer; }',
  '@keyframes w40k-sel-pulse { 0%, 100% { stroke-opacity: 1; } 50% { stroke-opacity: 0.6; } }',
].join('\n');

/**
 * TokenVisual._draw_battle_shock_indicator (T-096): a thick red glow ring just outside the base, a darker inner ring and
 * a red "!" badge on the upper right, in the token's own frame, on every live model of a battle-shocked unit.
 */
function battleShockBadge(b: BaseView): string {
  const r = b.type === 'circular' ? b.r : b.type === 'oval' ? Math.min(b.rx, b.ry) : Math.min(b.length, b.width) / 2;
  const bx = r + 18;
  const by = -r + 6;
  return `<g class="battle-shock" pointer-events="none"><circle r="${n(r + 12)}" fill="none" stroke="rgb(255,38,26)" stroke-opacity="0.95" stroke-width="14"/><circle r="${n(r + 4)}" fill="none" stroke="rgb(153,0,0)" stroke-opacity="0.95" stroke-width="8"/><circle cx="${n(bx)}" cy="${n(by)}" r="22" fill="rgb(255,38,26)" stroke="#000" stroke-width="4"/><text x="${n(bx)}" y="${n(by + 12)}" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="36" fill="#fff">!</text></g>`;
}

/**
 * TokenVisual._draw_katah_readied_indicator (Codex: Adeptus Custodes MARTIAL KA'TAH, WP-C3): a gold diamond with a
 * "K" up and left of the base, in the token's own (rotated) frame, on every live model of a readied unit.
 */
function katahReadiedBadge(b: BaseView): string {
  const r = b.type === 'circular' ? b.r : b.type === 'oval' ? Math.min(b.rx, b.ry) : Math.min(b.length, b.width) / 2;
  const cx = -r - 14;
  const cy = -r + 4;
  const s = 18;
  const pts = [[cx, cy - s], [cx + s, cy], [cx, cy + s], [cx - s, cy]].map(([x, y]) => `${n(x)},${n(y)}`).join(' ');
  return `<g class="katah-readied" pointer-events="none"><polygon points="${pts}" fill="rgb(219,173,56)" stroke="rgb(26,18,5)" stroke-width="3" stroke-linejoin="round"/><text x="${n(cx)}" y="${n(cy + 8.5)}" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="24" fill="rgb(26,18,5)">K</text></g>`;
}

/** TokenVisual's `min(bounds.size.x, bounds.size.y) / 2` for a base. */
function baseMinRadius(b: BaseView): number {
  return b.type === 'circular' ? b.r : b.type === 'oval' ? Math.min(b.rx, b.ry) : Math.min(b.length, b.width) / 2;
}

function modelSvg(m: ModelView, col: { fill: string; stroke: string }, katahReadied = false, battleShocked = false): string {
  const rot = m.rotationDeg !== 0 ? ` rotate(${n(m.rotationDeg)})` : '';
  const cls = `model${m.alive ? '' : ' dead'}${m.wounded ? ' wounded' : ''}`;
  const fill = m.alive ? col.fill : '#cccccc';
  const shape = baseShape(m.base, `fill="${fill}" stroke="${col.stroke}" stroke-width="2"${m.alive ? '' : ' stroke-dasharray="4 3" fill-opacity="0.5"'}`);
  // A short facing tick along the base's local +x (the engine's long axis for ovals / rectangles).
  const reach = m.base.type === 'circular' ? m.base.r : m.base.type === 'oval' ? m.base.rx : m.base.length / 2;
  const tick = m.base.type === 'circular' ? '' : `<line x1="0" y1="0" x2="${n(reach)}" y2="0" stroke="${col.stroke}" stroke-width="2"/>`;
  const wound = m.wounded ? `<circle r="4" fill="#ffd23f" stroke="#000" stroke-width="1"/>` : '';
  const shock = battleShocked && m.alive ? battleShockBadge(m.base) : '';
  const badge = katahReadied && m.alive ? katahReadiedBadge(m.base) : '';
  // parity #9: the letter style's Layer 3b model-type ring, and the special-weapon dashes on the rim at screen
  // N / E / S / W (undo the token's rotation); both on the base's inscribed circle (min(bounds) / 2)
  const r = baseMinRadius(m.base);
  const typeRing = m.typeRing && m.alive ? modelTypeRingSvg(r, m.typeRing) : '';
  const special = m.specialWeapon && m.alive ? (m.rotationDeg !== 0 ? `<g transform="rotate(${n(-m.rotationDeg)})">${specialWeaponSvg(r)}</g>` : specialWeaponSvg(r)) : '';
  return `<g class="${cls}" data-unit="${esc(m.unitId)}" data-model="${esc(m.modelId)}"${badge ? ' data-katah-readied="true"' : ''}${shock ? ' data-battle-shocked="true"' : ''}${typeRing ? ` data-type-ring="${m.typeRing}"` : ''}${special ? ' data-special-weapon="true"' : ''} transform="translate(${n(m.x)} ${n(m.y)})${rot}">${shape}${tick}${typeRing}${wound}${shock}${badge}${special}</g>`;
}

/** SVG markup of an engine State (or a BoardView already built). */
export function renderBoardSvg(input: Dict | BoardView, opts: SvgOptions = {}): string {
  const v: BoardView = isView(input) ? input : boardView(input, opts);
  const colors = opts.colors ?? DEFAULT_COLORS;
  const col = (p: number) => colors[p] ?? NEUTRAL;
  const out: string[] = [];
  const layers = opts.layers ?? [];
  const slot = (where: BoardLayerSlot): void => {
    for (const l of layers) {
      if (l.slot !== where) continue;
      const body = typeof l.svg === 'function' ? l.svg(v) : l.svg;
      const sc = l.units === 'in' ? ` transform="scale(${n(PX_PER_INCH)})"` : '';
      const pe = l.interactive === true ? '' : ' pointer-events="none"';
      out.push(`<g class="layer" data-layer="${esc(l.id)}"${pe}${sc}>${body}</g>`);
    }
  };
  const size = opts.width !== undefined ? ` width="${n(opts.width)}" height="${n((opts.width * v.heightPx) / v.widthPx)}"` : '';
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(v.widthPx)} ${n(v.heightPx)}"${size} class="w40k-board" data-round="${v.meta.round}" data-phase="${v.meta.phase}" data-active-player="${v.meta.activePlayer}">`);
  if (opts.stateStyles !== false) out.push(`<style>${BOARD_STATE_CSS}</style>`);
  out.push(`<rect class="battlefield" x="0" y="0" width="${n(v.widthPx)}" height="${n(v.heightPx)}" fill="#c9c2a6"/>`);
  slot('under-map');
  const faded = opts.mapOpacity !== undefined && opts.mapOpacity !== 1;
  if (faded) out.push(`<g class="map" opacity="${n(opts.mapOpacity!)}">`);
  // 1" grid every 6"
  out.push('<g class="grid" stroke="#b5ae92" stroke-width="1">');
  for (let x = 240; x < v.widthPx; x += 240) out.push(`<line x1="${n(x)}" y1="0" x2="${n(x)}" y2="${n(v.heightPx)}"/>`);
  for (let y = 240; y < v.heightPx; y += 240) out.push(`<line x1="0" y1="${n(y)}" x2="${n(v.widthPx)}" y2="${n(y)}"/>`);
  out.push('</g>');
  out.push('<g class="zones">');
  for (const z of v.zones) out.push(`<polygon class="zone" data-player="${z.player}" points="${pts(z.points)}" fill="${col(z.player).zone}" fill-opacity="0.12" stroke="${col(z.player).zone}" stroke-opacity="0.6" stroke-width="3" stroke-dasharray="12 8"/>`);
  out.push('</g>');
  slot('under-terrain');
  out.push('<g class="terrain">');
  for (const t of v.terrain) {
    const fill = TERRAIN_FILL[t.type] ?? '#7d7466';
    const op = t.category === 'dense' || t.heightCategory === 'tall' ? 0.75 : 0.5;
    out.push(`<polygon class="terrain-piece" data-terrain="${esc(t.id)}" data-type="${esc(t.type)}" points="${pts(t.points)}" fill="${fill}" fill-opacity="${op}" stroke="#3b362d" stroke-width="2"/>`);
  }
  out.push('</g>');
  slot('under-objectives');
  out.push('<g class="objectives">');
  for (const o of v.objectives) {
    const c = o.controller > 0 ? col(o.controller).fill : '#ffffff';
    out.push(`<circle class="objective-range" data-objective="${esc(o.id)}" cx="${n(o.x)}" cy="${n(o.y)}" r="${n(o.controlR)}" fill="none" stroke="${c}" stroke-width="2" stroke-dasharray="6 6"/>`);
  }
  for (const o of v.objectives) {
    const c = o.controller > 0 ? col(o.controller).fill : '#f2e6b8';
    out.push(`<circle class="objective" data-objective="${esc(o.id)}" data-controller="${o.controller}" cx="${n(o.x)}" cy="${n(o.y)}" r="${n(o.markerR)}" fill="${c}" stroke="#2b2b2b" stroke-width="3"/>`);
  }
  // parity #8: ObjectiveVisual's id / control-state labels and badges (z 2: over the circles, under the tokens' z 10)
  if ((opts.objectiveLabels ?? opts.labels) !== false) for (const o of v.objectives) out.push(objectiveLabelsSvg(o));
  out.push('</g>');
  if (faded) out.push('</g>');
  slot('under-units');
  out.push('<g class="units">');
  for (const u of v.units) {
    out.push(`<g class="unit${u.battleShocked ? ' battle-shocked' : ''}" data-unit="${esc(u.id)}" data-owner="${u.owner}">`);
    for (const m of u.models) out.push(modelSvg(m, col(u.owner), u.katahReadied, u.battleShocked));
    out.push('</g>');
  }
  out.push('</g>');
  slot('over-units');
  if (opts.labels !== false) {
    out.push('<g class="labels" font-family="sans-serif" font-size="22" text-anchor="middle" pointer-events="none">');
    // parity #9: TokenVisual's name plate under the unit's first alive model (not the centroid)
    for (const u of v.units) {
      if (!u.models.some((m) => m.alive) || !u.plate) continue;
      const anchor = u.models.find((m) => m.alive && m.modelId === u.plate!.modelId) ?? u.models.find((m) => m.alive)!;
      out.push(namePlateSvg(u.plate, anchor.x, anchor.y, baseMinRadius(anchor.base), u.id));
    }
    out.push('</g>');
  }
  slot('over-labels');
  if (opts.hud !== false) {
    const phase = PHASES[v.meta.phase] ?? `phase ${v.meta.phase}`;
    // the game is over: the strip says so instead of a turn that will never be played (Main's game-over top bar)
    const text = v.meta.gameOver ? `Game over · Round ${Math.min(v.meta.round, 5)}${opts.caption ? ` · ${opts.caption}` : ''}` : `Round ${v.meta.round} · Player ${v.meta.activePlayer} · ${phase}${opts.caption ? ` · ${opts.caption}` : ''}`;
    out.push(`<text class="hud" x="16" y="40" font-family="sans-serif" font-size="30" fill="#111" stroke="#fff" stroke-width="5" paint-order="stroke">${esc(text)}</text>`);
  }
  out.push('</svg>');
  return out.join('\n');
}

function isView(x: Dict | BoardView): x is BoardView {
  return typeof (x as BoardView).widthPx === 'number' && Array.isArray((x as BoardView).units);
}
