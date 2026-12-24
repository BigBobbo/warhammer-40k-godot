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
import type { BaseView, BoardView, ModelView, ObjectiveView, TerrainView, ViewOptions, ZoneView } from './view.ts';
import { objectiveLabelsSvg } from './objective-markers.ts';
import { modelTypeRingSvg, namePlateSvg, specialWeaponSvg } from './token-markers.ts';
import { contrastTextColor, silhouetteCategoryForKeywords, silhouetteDefs, silhouetteUse } from './silhouettes.ts';
import type { SilhouetteCategory } from './silhouettes.ts';
import { boardFrameSvg, grassSurfaceSvg } from './board-surface.ts';
import { terrainDecorationsSvg } from './terrain-scatter.ts';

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

export interface SvgOptions extends ViewOptions {
  /**
   * The battlefield surface (parity #29): 'grass' = BoardVisual's default grass texture, its 6" grid colour and its
   * wood / gold frame; 'flat' (default) = the plain sand colour and grid.
   */
  surface?: 'grass' | 'flat';
  /** TerrainVisual's scatter props on the terrain (parity #34; SettingsService.show_terrain_scatter). Default false here; BoardUI turns it on. */
  scatter?: boolean;
  /** TokenVisual's T15 unit-type silhouette in each token (parity #4, Godot's default letter style). Default true. */
  silhouettes?: boolean;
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
  /** The map's look (BoardTheme; D3). Default: none, the output unchanged. */
  theme?: BoardTheme;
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

export { esc } from './markup.ts';
import { esc } from './markup.ts';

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
  // order matters (equal specificity, the later rule wins): the web aids first, the selection last
  // web-only aids (no Godot token equivalent): the units that can act now; a stratagem window's eligible units /
  // objectives; units a host asked to highlight
  '.w40k-board g.unit.can-act .model > :first-child { stroke: #fff; stroke-width: 4; }',
  '.w40k-board g.unit.window-target .model > :first-child { stroke: #ffb400; stroke-width: 6; stroke-dasharray: 10 5; }',
  '.w40k-board circle.objective.window-target { stroke: #ffb400; stroke-width: 8; stroke-dasharray: 10 5; cursor: pointer; }',
  '.w40k-board g.unit.highlight .model > :first-child { stroke: #b14dff; stroke-width: 6; }',
  // T09 exhaustion: a unit that acted this phase at modulate Color(0.6, 0.6, 0.6) (TokenVisual.gd:40, 305-310)
  '.w40k-board g.unit.exhausted { filter: brightness(0.6); }',
  // eligible targets (shooting / charge / melee): HIGHLIGHT_COLOR_ELIGIBLE = Color.GREEN (ShootingController.gd:229,
  // ChargeController.gd:149, FightController.gd:177; the ring drawn at alpha 0.6, ShootingController.gd:1845-1846)
  '.w40k-board g.unit.target .model > :first-child { stroke: rgb(0,255,0); stroke-opacity: 0.85; stroke-width: 6; }',
  // the picked target: HIGHLIGHT_COLOR_SELECTED = Color.YELLOW (ShootingController.gd:231, ChargeController.gd:150, FightController.gd:179)
  '.w40k-board g.unit.chosen .model > :first-child { stroke: rgb(255,255,0); stroke-opacity: 1; stroke-width: 8; }',
  // TokenVisual._draw_selection_ring (TokenVisual.gd:1560-1573): the owner's border colour lightened 0.3 (per unit:
  // --w40k-sel, view.ts selectionColor), alpha pulsing 0.6..1.0 at sin(t * 4) (a 1.57 s period)
  '.w40k-board g.unit.selected .model > :first-child { stroke: var(--w40k-sel, rgb(255,212,0)); stroke-width: 6; animation: w40k-sel-pulse 1.57s ease-in-out infinite; }',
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

/** TokenVisual's `radius` (letter mode, TokenVisual.gd:1133): half the base's smaller extent (`min(bounds.size) / 2`). */
function tokenRadius(b: BaseView): number {
  return b.type === 'circular' ? b.r : b.type === 'oval' ? Math.min(b.rx, b.ry) : Math.min(b.length, b.width) / 2;
}

/**
 * TokenDrawUtils.draw_wound_pips (TokenDrawUtils.gd:80-109): up to 12 dots on the bottom of an inner ring (r * 0.78,
 * from 0.3π over 1.4π), green for a wound left, dark red for one lost; "cur/total" under them past 12. Multi-wound only.
 */
function woundPips(r: number, total: number, current: number): string {
  if (total <= 1) return '';
  const pr = Math.max(2.5, r * 0.06);
  const ring = r * 0.78;
  const shown = Math.min(total, 12);
  const out: string[] = [];
  for (let i = 0; i < shown; i++) {
    const a = Math.PI * 0.3 + Math.PI * 1.4 * (i / shown);
    const left = i < current;
    out.push(`<circle class="pip${left ? '' : ' lost'}" cx="${n(Math.cos(a) * ring)}" cy="${n(Math.sin(a) * ring)}" r="${n(pr)}" fill="${left ? 'rgb(77,217,77)' : 'rgb(153,38,26)'}" fill-opacity="${left ? 0.9 : 0.7}"/>`);
  }
  if (total > 12) {
    const t = `${current}/${total}`;
    out.push(`<text x="1" y="${n(r * 0.85 + 1)}" text-anchor="middle" font-family="sans-serif" font-weight="600" font-size="10" fill="#000" fill-opacity="0.7">${t}</text><text x="0" y="${n(r * 0.85)}" text-anchor="middle" font-family="sans-serif" font-weight="600" font-size="10" fill="rgb(230,230,77)" fill-opacity="0.9">${t}</text>`);
  }
  return `<g class="wound-pips" data-wounds="${current}/${total}">${out.join('')}</g>`;
}

/**
 * TokenDrawUtils.draw_health_bar (TokenDrawUtils.gd:112-160): a bar above the base (width r * 1.4, height
 * max(3, r * 0.12), 4px clear, 8px higher for a CHARACTER), the fill green → yellow → red with the share of wounds
 * left, "cur/total" over it past 3 wounds. Multi-wound only.
 */
function healthBar(r: number, total: number, current: number, character: boolean): string {
  if (total <= 1) return '';
  const w = r * 1.4;
  const h = Math.max(3, r * 0.12);
  const y = -r - h - 4 - (character ? 8 : 0);
  const ratio = Math.max(0, Math.min(1, current / total));
  let fc: [number, number, number];
  if (ratio > 0.5) {
    const t = (ratio - 0.5) / 0.5;
    fc = [0.9 - t * 0.6, 0.8, 0.2];
  } else {
    const t = ratio / 0.5;
    fc = [0.9, 0.2 + t * 0.6, 0.1];
  }
  const rgb = `rgb(${fc.map((c) => Math.round(c * 255)).join(',')})`;
  const fw = (w - 2) * ratio;
  const out = [`<rect x="${n(-w / 2)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" fill="rgb(13,13,13)" fill-opacity="0.75"/>`];
  if (fw > 0) out.push(`<rect class="fill" x="${n(-w / 2 + 1)}" y="${n(y + 1)}" width="${n(fw)}" height="${n(h - 2)}" fill="${rgb}" fill-opacity="0.9"/>`);
  out.push(`<rect x="${n(-w / 2)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" fill="none" stroke="rgb(77,77,77)" stroke-opacity="0.6" stroke-width="1"/>`);
  if (total > 3) {
    const fs = Math.max(7, Math.trunc(h * 1.5));
    const t = `${current}/${total}`;
    out.push(`<text x="0.5" y="${n(y + h - 0.5)}" text-anchor="middle" font-family="sans-serif" font-weight="600" font-size="${fs}" fill="#000" fill-opacity="0.8">${t}</text><text x="0" y="${n(y + h - 1)}" text-anchor="middle" font-family="sans-serif" font-weight="600" font-size="${fs}" fill="#fff" fill-opacity="0.95">${t}</text>`);
  }
  return `<g class="health-bar" data-ratio="${n(ratio)}">${out.join('')}</g>`;
}

/** TokenDrawUtils.draw_status_tick colours (TokenDrawUtils.gd:172-181). */
const TICK_COLOURS: { [k: string]: string } = { fought: 'rgb(217,51,51)', charged: 'rgb(230,128,26)', action: 'rgb(179,77,230)', shot: 'rgb(51,153,230)', moved: 'rgb(77,204,77)' };

/** TokenDrawUtils.draw_status_tick (TokenDrawUtils.gd:163-191): a short bar 3px under the base (width r * 0.5, height max(3, r * 0.08)). */
function statusTick(r: number, kind: string): string {
  if (!kind) return '';
  const w = r * 0.5;
  const h = Math.max(3, r * 0.08);
  return `<rect class="status-tick" data-tick="${kind}" x="${n(-w / 2)}" y="${n(r + 3)}" width="${n(w)}" height="${n(h)}" fill="${TICK_COLOURS[kind]}" fill-opacity="0.9"/>`;
}

/**
 * TokenDrawUtils.draw_fought_overlay (TokenDrawUtils.gd:194-225): a 45% black wash over the base (r - 1 for a round
 * base, the outline inset to 95% otherwise) and a green disc with a white check mark in the lower right.
 */
function foughtOverlay(b: BaseView, r: number, rot: string): string {
  const wash = b.type === 'circular' ? `<circle r="${n(r - 1)}" fill="#000" fill-opacity="0.45"/>` : baseShape(b, `fill="#000" fill-opacity="0.45" transform="${rot ? `${rot.replace(/^ transform="|"$/g, '')} ` : ''}scale(0.95)"`);
  const cs = Math.max(5, r * 0.28);
  const cx = r * 0.35;
  const cy = r * 0.35;
  const sw = Math.max(1.5, cs * 0.25);
  const p1 = [cx - cs * 0.4, cy];
  const p2 = [cx - cs * 0.1, cy + cs * 0.35];
  const p3 = [cx + cs * 0.45, cy - cs * 0.35];
  return `<g class="fought">${wash}<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(cs + 1)}" fill="#000" fill-opacity="0.6"/><circle cx="${n(cx)}" cy="${n(cy)}" r="${n(cs)}" fill="rgb(38,128,38)" fill-opacity="0.9"/><polyline points="${n(p1[0])},${n(p1[1])} ${n(p2[0])},${n(p2[1])} ${n(p3[0])},${n(p3[1])}" fill="none" stroke="#fff" stroke-opacity="0.95" stroke-width="${n(sw)}"/></g>`;
}

/**
 * TokenDrawUtils.draw_engaged_indicator (TokenDrawUtils.gd:228-281): crossed swords on a disc in the upper left — dark /
 * white normally, red / gold for Fights First (priority 0), grey for Fights Last (2).
 */
function engagedBadge(r: number, priority: number): string {
  const bs = Math.max(5, r * 0.28);
  const cx = -r * 0.35;
  const cy = -r * 0.35;
  const [bg, bga, icon, icona] = priority === 0 ? ['rgb(179,38,26)', 0.9, 'rgb(255,217,77)', 0.95] : priority === 2 ? ['rgb(77,77,77)', 0.85, 'rgb(166,166,166)', 0.9] : ['rgb(38,38,38)', 0.85, 'rgb(255,255,255)', 0.95];
  const sw = Math.max(1.5, bs * 0.22);
  const sl = bs * 0.55;
  const gl = bs * 0.25;
  const go = bs * 0.15;
  const line = (x1: number, y1: number, x2: number, y2: number, w: number): string => `<line x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}" stroke="${icon}" stroke-opacity="${icona}" stroke-width="${n(w)}"/>`;
  return `<g class="engaged" data-priority="${priority}"><circle cx="${n(cx)}" cy="${n(cy)}" r="${n(bs + 1)}" fill="#000" fill-opacity="0.6"/><circle cx="${n(cx)}" cy="${n(cy)}" r="${n(bs)}" fill="${bg}" fill-opacity="${bga}"/>`
    + line(cx - sl, cy - sl, cx + sl, cy + sl, sw) + line(cx + sl, cy - sl, cx - sl, cy + sl, sw)
    + line(cx - go - gl, cy - go + gl * 0.5, cx - go + gl, cy - go - gl * 0.5, sw * 0.8) + line(cx + go - gl, cy - go - gl * 0.5, cx + go + gl, cy - go + gl * 0.5, sw * 0.8) + '</g>';
}

interface UnitMarks {
  katahReadied: boolean;
  battleShocked: boolean;
  character: boolean;
  statusTick: string;
  fought: boolean;
  engagedPriority: number | null;
  /** parity #4: the T15 silhouette glyph's category, '' = none (silhouettes off) */
  glyph: SilhouetteCategory | '';
}

function modelSvg(m: ModelView, col: { fill: string; stroke: string }, um: UnitMarks): string {
  const { katahReadied, battleShocked, character } = um;
  // the token itself is not rotated in Godot (TokenVisual draws the base with the model's rotation and its markers
  // upright): the rotation goes on the base shape and its facing tick only
  const rot = m.rotationDeg !== 0 ? ` transform="rotate(${n(m.rotationDeg)})"` : '';
  const cls = `model${m.alive ? '' : ' dead'}${m.wounded ? ' wounded' : ''}`;
  const fill = m.alive ? col.fill : '#cccccc';
  const shape = baseShape(m.base, `fill="${fill}" stroke="${col.stroke}" stroke-width="2"${m.alive ? '' : ' stroke-dasharray="4 3" fill-opacity="0.5"'}${rot}`);
  // A short facing tick along the base's local +x (the engine's long axis for ovals / rectangles).
  const reach = m.base.type === 'circular' ? m.base.r : m.base.type === 'oval' ? m.base.rx : m.base.length / 2;
  const tick = m.base.type === 'circular' ? '' : `<line x1="0" y1="0" x2="${n(reach)}" y2="0" stroke="${col.stroke}" stroke-width="2"${rot}/>`;
  const r = tokenRadius(m.base);
  // TokenVisual's layer order (TokenVisual.gd:1226-1229, 1433): pips, health bar, fought wash, engaged badge, status tick
  const wound = m.alive ? woundPips(r, m.wounds, m.currentWounds) + healthBar(r, m.wounds, m.currentWounds, character) + (um.fought ? foughtOverlay(m.base, r, rot) : '') + (um.engagedPriority !== null ? engagedBadge(r, um.engagedPriority) : '') + statusTick(r, um.statusTick) : '';
  const shock = battleShocked && m.alive ? battleShockBadge(m.base) : '';
  const badge = katahReadied && m.alive ? katahReadiedBadge(m.base) : '';
  // parity #9: the letter style's Layer 3b model-type ring and the special-weapon dashes at screen N / E / S / W, both on
  // the base's inscribed circle; the token group is not rotated (only its base is), so the dashes stay upright
  const typeRing = m.typeRing && m.alive ? modelTypeRingSvg(r, m.typeRing) : '';
  const special = m.specialWeapon && m.alive ? specialWeaponSvg(r) : '';
  // parity #4 (TokenVisual Layer 3, letter style): the unit-type silhouette, upright, in the base fill's contrast colour
  const glyph = um.glyph && m.alive ? silhouetteUse(um.glyph, r, contrastTextColor(col.fill)) : '';
  // the token's markers in one group (drag ghosts clone the model without it)
  const marks = typeRing + wound + shock + badge + special;
  return `<g class="${cls}" data-unit="${esc(m.unitId)}" data-model="${esc(m.modelId)}"${badge ? ' data-katah-readied="true"' : ''}${shock ? ' data-battle-shocked="true"' : ''}${typeRing ? ` data-type-ring="${m.typeRing}"` : ''}${special ? ' data-special-weapon="true"' : ''}${m.wounds > 1 && m.alive ? ` data-wounds="${m.currentWounds}/${m.wounds}"` : ''} transform="translate(${n(m.x)} ${n(m.y)})">${shape}${tick}${glyph}${marks ? `<g class="marks" pointer-events="none">${marks}</g>` : ''}</g>`;
}

/** TerrainVisual's wall Line2Ds (TerrainVisual.gd:247-268): colour, opacity, width per wall type. */
const WALL_STYLE: { [type: string]: [string, number, number] } = {
  solid: ['rgb(64,64,56)', 1, 6],
  window: ['rgb(102,128,153)', 0.8, 4],
  door: ['rgb(115,89,51)', 0.9, 5],
};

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
  // parity #4: the silhouette glyphs the tokens use (TokenVisual T15), once per board
  const glyphOf = (u: BoardView['units'][number]): SilhouetteCategory | '' => (opts.silhouettes === false ? '' : silhouetteCategoryForKeywords(u.keywords));
  out.push(silhouetteDefs(v.units.filter((u) => u.models.some((m) => m.alive)).map(glyphOf).filter((c): c is SilhouetteCategory => c !== '')));
  const grass = opts.surface === 'grass';
  const th = opts.theme ?? {};
  const bf = th.battlefield;
  out.push(grass ? grassSurfaceSvg(v.widthPx, v.heightPx) : `<rect class="battlefield" x="0" y="0" width="${n(v.widthPx)}" height="${n(v.heightPx)}" fill="${bf ? esc(bf.fill) : '#c9c2a6'}"${bf?.stroke ? ` stroke="${esc(bf.stroke)}" stroke-width="${n(bf.strokeWidth ?? 1)}"` : ''}/>`);
  slot('under-map');
  const faded = opts.mapOpacity !== undefined && opts.mapOpacity !== 1;
  if (th.mapGroupId !== undefined) out.push(`<g class="map" id="${esc(th.mapGroupId)}" opacity="${n(opts.mapOpacity ?? 1)}">`);
  else if (faded) out.push(`<g class="map" opacity="${n(opts.mapOpacity!)}">`);
  if (th.grid !== false) {
    // 1" grid every 6" (BoardVisual: Color(0.2, 0.45, 0.2, 0.2) on the grass)
    out.push(grass ? '<g class="grid" stroke="rgb(51,115,51)" stroke-opacity="0.2" stroke-width="1">' : '<g class="grid" stroke="#b5ae92" stroke-width="1">');
    for (let x = 240; x < v.widthPx; x += 240) out.push(`<line x1="${n(x)}" y1="0" x2="${n(x)}" y2="${n(v.heightPx)}"/>`);
    for (let y = 240; y < v.heightPx; y += 240) out.push(`<line x1="0" y1="${n(y)}" x2="${n(v.widthPx)}" y2="${n(y)}"/>`);
    out.push('</g>');
  }
  if (grass) out.push(boardFrameSvg(v.widthPx, v.heightPx));
  out.push('<g class="zones">');
  for (const z of v.zones) {
    if (th.zone) out.push(`<polygon class="zone" data-player="${z.player}" points="${pts(z.points)}"${paintAttrs(th.zone(z))}/>`);
    else out.push(`<polygon class="zone" data-player="${z.player}" points="${pts(z.points)}" fill="${col(z.player).zone}" fill-opacity="0.12" stroke="${col(z.player).zone}" stroke-opacity="0.6" stroke-width="3" stroke-dasharray="12 8"/>`);
  }
  out.push('</g>');
  slot('under-terrain');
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
  if (opts.scatter) for (const t of v.terrain) out.push(terrainDecorationsSvg({ id: t.id, type: t.type, position: t.position, size: t.size, polygon: t.points }));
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
  slot('under-objectives');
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
  if ((opts.objectiveLabels ?? opts.labels) !== false) for (const o of v.objectives) out.push(objectiveLabelsSvg(o));
  out.push('</g>');
  if (th.mapGroupId !== undefined || faded) out.push('</g>');
  slot('under-units');
  out.push('<g class="units">');
  for (const u of v.units) {
    out.push(`<g class="unit${u.battleShocked ? ' battle-shocked' : ''}${u.exhausted ? ' exhausted' : ''}" data-unit="${esc(u.id)}" data-owner="${u.owner}"${u.statusTick ? ` data-status="${u.statusTick}"` : ''} style="--w40k-sel:${u.selectColor}">`);
    const character = u.keywords.includes('CHARACTER');
    const um: UnitMarks = { katahReadied: u.katahReadied, battleShocked: u.battleShocked, character, statusTick: u.statusTick, fought: u.fought, engagedPriority: u.engagedPriority, glyph: glyphOf(u) };
    for (const m of u.models) out.push(modelSvg(m, col(u.owner), um));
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
      out.push(namePlateSvg(u.plate, anchor.x, anchor.y, tokenRadius(anchor.base), u.id));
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
