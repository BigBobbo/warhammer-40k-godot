// W12-B: SettingsService's token look on the board — unit_visual_style (Settings › Unit Style), unit_color_display_mode
// (Unit Color) and colorblind_mode (Colorblind Mode), as TokenVisual._draw paints them (TokenVisual.gd:817-923):
//
//   letter   (default) _draw_letter_mode: the squad colour (T08 FactionRing) + T15 silhouette; Unit Color "ring" keeps the
//            base neutral and shows the squad colour as the ring, "full" fills the whole base with it (border = 0.6 shade)
//   classic  base_shape.draw with the player-slot fill / border (P1 dark blue-grey + gold, P2 crimson + bone, 3.5 px),
//            the model number in the middle (_draw_model_number), health bar, fought / engaged overlays
//   style_a  classic + a unit-type silhouette in the border colour at 60 % (_draw_overlay -> _draw_silhouette)
//   style_b  classic + the faction glyph (aquila for Imperium, Ork skull, generic skull) at 60 % (_draw_faction_glyph)
//   enhanced _draw_enhanced: a 4-step gradient from the faction's primary colour darkened 0.45, a metallic rim in the
//            border colour, the faction-accent inner ring at 0.7 r, the silhouette, a chevron over CHARACTER models
//
// colorblind_mode != "none": _draw_colorblind_shape_badge in every style — P1 an upward triangle, P2 a square, near-white
// with a near-black outline, at (r + 14, r + 4).
//
// Web deviations (.llm/web-deviations.md #11): style_a / enhanced use the T15 silhouette glyphs (Godot draws
// procedural and animated silhouettes there), and the enhanced style does not animate.

import { n } from './svg-map.ts';
import type { BaseView } from './view.ts';
import { factionPalette } from './unit-visuals.ts';

/** SettingsService.unit_visual_style values (SettingsMenu's Unit Style dropdown order). */
export const UNIT_STYLES = ['letter', 'enhanced', 'style_a', 'style_b', 'classic'] as const;
export type UnitStyle = (typeof UNIT_STYLES)[number];
/** SettingsService.unit_color_display_mode values. */
export const UNIT_COLOR_MODES = ['full', 'ring'] as const;
export type UnitColorMode = (typeof UNIT_COLOR_MODES)[number];

type RGB = [number, number, number];
const rgb = (c: RGB, a = 1): string => {
  const ch = c.map((v) => Math.max(0, Math.min(255, Math.round(v * 255))));
  return a >= 1 ? `rgb(${ch.join(',')})` : `rgba(${ch.join(',')},${n(a)})`;
};
const hexRgb = (hex: string): RGB => {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex.trim());
  return m ? [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255] : [0.5, 0.5, 0.5];
};
/** Color.darkened(a): each channel * (1 - a). */
const darkened = (c: RGB, a: number): RGB => [c[0] * (1 - a), c[1] * (1 - a), c[2] * (1 - a)];
/** Color.lightened(a): c + (1 - c) * a. */
const lightened = (c: RGB, a: number): RGB => [c[0] + (1 - c[0]) * a, c[1] + (1 - c[1]) * a, c[2] + (1 - c[2]) * a];
const lerp = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** TokenVisual._draw's non-letter colours (TokenVisual.gd:838-845): the fill and border by owner. */
export function classicColors(owner: number): { fill: string; border: string; borderRgb: RGB } {
  const borderRgb: RGB = owner === 1 ? [0.83, 0.59, 0.38] : [0.85, 0.8, 0.65];
  return { fill: rgb(owner === 1 ? [0.2, 0.25, 0.45] : [0.5, 0.12, 0.1]), border: rgb(borderRgb), borderRgb };
}

/** The letter style's base in "full" Unit Color mode: the squad colour, its border the 0.6 shade (TokenVisual.gd:1142-1144). */
export function fullModeColors(squadHex: string): { fill: string; stroke: string } {
  const c = hexRgb(squadHex);
  return { fill: rgb(c), stroke: rgb([c[0] * 0.6, c[1] * 0.6, c[2] * 0.6]) };
}

/** TokenVisual._get_faction_accent_color (TokenVisual.gd:1968-1981). */
export function factionAccent(faction: string, owner: number): string {
  const f = faction.toLowerCase();
  if (f.includes('custode')) return rgb([0.85, 0.7, 0.2], 0.8);
  if (f.includes('space marine') || f.includes('astartes')) return rgb([0.75, 0.6, 0.3], 0.8);
  if (f.includes('ork')) return rgb([0.6, 0.7, 0.3], 0.8);
  return owner === 1 ? rgb([0.7, 0.55, 0.3], 0.7) : rgb([0.7, 0.5, 0.45], 0.7);
}

/** TokenVisual._get_faction_primary_color: FactionPalettes.get_primary_color (the palette's first), else the slot fill. */
function factionPrimary(faction: string, owner: number): RGB {
  if (faction !== '') return hexRgb(factionPalette(faction)[0]);
  return owner === 1 ? [0.2, 0.25, 0.45] : [0.5, 0.12, 0.1];
}

/** The base outline scaled about its centre (TokenDrawUtils' inset polygons). */
function scaledShape(b: BaseView, k: number, attrs: string): string {
  if (b.type === 'circular') return `<circle r="${n(b.r * k)}" ${attrs}/>`;
  if (b.type === 'oval') return `<ellipse rx="${n(b.rx * k)}" ry="${n(b.ry * k)}" ${attrs}/>`;
  return `<rect x="${n((-b.length / 2) * k)}" y="${n((-b.width / 2) * k)}" width="${n(b.length * k)}" height="${n(b.width * k)}" ${attrs}/>`;
}

/**
 * _draw_enhanced's base (TokenVisual.gd:957-983): TokenDrawUtils.draw_gradient_circle / _polygon (4 layers from the dark
 * colour to its lightened(0.25), radius 1 -> 0.3 for a circle, inset 1 -> 0.5 for other bases), draw_metallic_rim (a 30 %
 * glow at r + 1.5, the crisp rim, a highlight arc on the top edge) and draw_faction_ring (the accent at 0.7 r, 1.5 px).
 */
export function enhancedBaseSvg(b: BaseView, r: number, faction: string, owner: number, rot: string): string {
  const dark = darkened(factionPrimary(faction, owner), 0.45);
  const light = lightened(dark, 0.25);
  const border = classicColors(owner).borderRgb;
  const out: string[] = [];
  for (let i = 0; i < 4; i++) {
    const t = i / 3;
    const k = b.type === 'circular' ? 1 - t * 0.7 : 1 - t * 0.5;
    out.push(scaledShape(b, k, `fill="${rgb(lerp(dark, light, t))}"${i === 0 ? ' class="base"' : ''}${rot}`));
  }
  const glow = rgb(border, 0.3);
  const hi = rgb(lightened(border, 0.4), 0.5);
  if (b.type === 'circular') {
    out.push(`<circle r="${n(r + 1.5)}" fill="none" stroke="${glow}" stroke-width="4"/>`, `<circle r="${n(r)}" fill="none" stroke="${rgb(border)}" stroke-width="2.5"/>`);
    // the highlight arc from -0.8 pi to -0.2 pi at r - 1
    const a0 = -Math.PI * 0.8;
    const a1 = -Math.PI * 0.2;
    const hr = r - 1;
    out.push(`<path d="M${n(Math.cos(a0) * hr)} ${n(Math.sin(a0) * hr)} A${n(hr)} ${n(hr)} 0 0 1 ${n(Math.cos(a1) * hr)} ${n(Math.sin(a1) * hr)}" fill="none" stroke="${hi}" stroke-width="1.5"/>`);
  } else {
    out.push(scaledShape(b, 1, `fill="none" stroke="${glow}" stroke-width="4"${rot}`), scaledShape(b, 1, `fill="none" stroke="${rgb(border)}" stroke-width="2.5"${rot}`));
  }
  out.push(scaledShape(b, 0.7, `class="faction-accent" fill="none" stroke="${factionAccent(faction, owner)}" stroke-width="1.5"${b.type === 'circular' ? '' : rot}`));
  return out.join('');
}

/** TokenDrawUtils.draw_leader_chevron (TokenDrawUtils.gd:284-296): a chevron 6 px above the base, the accent colour. */
export function leaderChevronSvg(r: number, color: string): string {
  const y = -r - 6;
  const s = Math.max(4, r * 0.2);
  const pts: Array<[number, number]> = [[-s, y + s * 0.5], [-s * 0.5, y - s * 0.3], [0, y + s * 0.2], [s * 0.5, y - s * 0.3], [s, y + s * 0.5]];
  return `<polyline class="leader-chevron" points="${pts.map(([x, yy]) => `${n(x)},${n(yy)}`).join(' ')}" fill="none" stroke="${color}" stroke-width="2"/>`;
}

/** TokenVisual._draw_faction_glyph (TokenVisual.gd:2107-2150): style_b's glyph in `color`, scale 0.45 r. */
export function factionGlyphSvg(faction: string, r: number, color: string): string {
  const s = r * 0.45;
  const f = faction.toLowerCase();
  const line = (x1: number, y1: number, x2: number, y2: number, w: number): string => `<line x1="${n(x1 * s)}" y1="${n(y1 * s)}" x2="${n(x2 * s)}" y2="${n(y2 * s)}" stroke="${color}" stroke-width="${w}"/>`;
  const disc = (x: number, y: number, rr: number, c = color): string => `<circle cx="${n(x * s)}" cy="${n(y * s)}" r="${n(rr * s)}" fill="${c}"/>`;
  if (f.includes('space marine') || f.includes('astartes') || f.includes('custode')) {
    return `<g class="faction-glyph" data-glyph="aquila">${line(0, 0, -1, -0.5, 2.5)}${line(-1, -0.5, -0.6, -0.2, 2)}${line(-0.6, -0.2, -1.2, -0.1, 2)}${line(0, 0, 1, -0.5, 2.5)}${line(1, -0.5, 0.6, -0.2, 2)}${line(0.6, -0.2, 1.2, -0.1, 2)}${disc(0, -0.1, 0.25)}</g>`;
  }
  if (f.includes('ork')) {
    const jaw = [[-0.35, 0.15], [0.35, 0.15], [0.25, 0.5], [-0.25, 0.5]].map(([x, y]) => `${n(x * s)},${n(y * s)}`).join(' ');
    return `<g class="faction-glyph" data-glyph="ork-skull">${disc(0, -0.15, 0.4)}<polygon points="${jaw}" fill="${color}"/>${line(-0.3, 0.35, -0.4, 0.1, 2.5)}${line(0.3, 0.35, 0.4, 0.1, 2.5)}</g>`;
  }
  // the eyes: the colour at 30 % of its alpha (here the glyph's 0.6 -> 0.18)
  const eye = color.replace(/rgba\(([^)]*),\s*[\d.]+\)/, (_m, c: string) => `rgba(${c},0.18)`);
  return `<g class="faction-glyph" data-glyph="skull">${disc(0, -0.2, 0.35)}${disc(-0.12, -0.25, 0.1, eye)}${disc(0.12, -0.25, 0.1, eye)}${line(-0.2, 0.05, 0.2, 0.05, 2)}</g>`;
}

/** The overlay colour of style_a / style_b: the border at 60 % (TokenVisual.gd:2036). */
export function overlayColor(owner: number): string {
  return rgb(classicColors(owner).borderRgb, 0.6);
}

/** TokenVisual._draw_model_number (TokenVisual.gd:1575-1594): the number, 16 px, white (or the type ring lightened 0.3) on a black shadow. */
export function modelNumberSvg(text: string, typeRing: string): string {
  let fill = 'rgb(255,255,255)';
  if (typeRing) {
    const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(typeRing);
    const c: RGB = m ? [Number(m[1]) / 255, Number(m[2]) / 255, Number(m[3]) / 255] : hexRgb(typeRing);
    fill = rgb(lightened(c, 0.3));
  }
  const t = `font-family="sans-serif" font-weight="600" font-size="16" text-anchor="middle" dominant-baseline="central"`;
  return `<g class="model-number" data-number="${text}" pointer-events="none"><text x="1" y="1" ${t} fill="#000">${text}</text><text x="0" y="0" ${t} fill="${fill}">${text}</text></g>`;
}

/** TokenVisual._draw_colorblind_shape_badge (TokenVisual.gd:2421-2462): P1 an upward triangle, P2 a square. */
export function colorblindBadgeSvg(owner: number, r: number): string {
  const bx = r + 14;
  const by = r + 4;
  const s = 14;
  const style = 'fill="rgba(242,242,242,0.95)" stroke="rgb(13,13,20)" stroke-width="2" stroke-linejoin="round"';
  const shape = owner === 1
    ? `<polygon points="${n(bx)},${n(by - s)} ${n(bx - s)},${n(by + s * 0.85)} ${n(bx + s)},${n(by + s * 0.85)}" ${style}/>`
    : `<rect x="${n(bx - s)}" y="${n(by - s)}" width="${2 * s}" height="${2 * s}" ${style}/>`;
  return `<g class="colorblind-badge" data-shape="${owner === 1 ? 'triangle' : 'square'}" pointer-events="none">${shape}</g>`;
}
