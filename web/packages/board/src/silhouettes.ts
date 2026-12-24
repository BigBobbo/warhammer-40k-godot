// TokenVisual T15 unit-type silhouettes (board parity #4, letter style — SettingsService.unit_visual_style's default):
// the glyphs of 40k/assets/icons/unit_silhouettes/<category>.svg, white on a black keyline. Godot tints the texture with
// modulate = the base fill's contrast colour, which turns the white parts that colour and leaves the black keyline:
// here the white fill is `currentColor`, set on each <use>. test/cosmetic.test.ts keeps these in step with the files.

/** TokenVisual.T15_CATEGORIES */
export const SILHOUETTE_CATEGORIES = ['infantry', 'tank', 'walker', 'beast', 'character', 'aircraft', 'mounted'] as const;
export type SilhouetteCategory = (typeof SILHOUETTE_CATEGORIES)[number];

/** TokenVisual.T15_GLYPH_SCALE: the glyph's half-size as a fraction of the base radius. */
export const GLYPH_SCALE = 0.66;

/** The glyphs' 64 x 64 bodies (comments dropped, whitespace collapsed, the white fill as currentColor). */
export const SILHOUETTE_BODIES: { readonly [c in SilhouetteCategory]: string } = {
  infantry: '<g fill="#000" stroke="#000" stroke-width="4" stroke-linejoin="round"><circle cx="32" cy="12.5" r="7"/><rect x="23" y="18" width="18" height="24" rx="3"/><circle cx="19.5" cy="23" r="7.5"/><circle cx="44.5" cy="23" r="7.5"/><polygon points="23,40 31,40 30,58 21.5,58"/><polygon points="33,40 41,40 42.5,58 34,58"/><polygon points="7,43 53,30.5 55,36.5 9,49"/><polygon points="26,40 32,38.5 34.5,46.5 28.5,48"/></g><g fill="currentColor"><circle cx="32" cy="12.5" r="7"/><rect x="23" y="18" width="18" height="24" rx="3"/><circle cx="19.5" cy="23" r="7.5"/><circle cx="44.5" cy="23" r="7.5"/><polygon points="23,40 31,40 30,58 21.5,58"/><polygon points="33,40 41,40 42.5,58 34,58"/></g><g fill="#000" stroke="#000" stroke-width="2.2" stroke-linejoin="round"><polygon points="7,43 53,30.5 55,36.5 9,49"/><polygon points="26,40 32,38.5 34.5,46.5 28.5,48"/></g><g fill="currentColor"><polygon points="7,43 53,30.5 55,36.5 9,49"/><polygon points="26,40 32,38.5 34.5,46.5 28.5,48"/></g>',
  tank: '<g fill="#000" stroke="#000" stroke-width="4" stroke-linejoin="round"><rect x="5" y="38" width="54" height="16" rx="8"/><polygon points="9,39 14,28 50,28 56,39"/><rect x="21" y="17" width="21" height="12" rx="3"/><rect x="40" y="19.5" width="20" height="5.5" rx="1.5"/></g><g fill="currentColor"><rect x="5" y="38" width="54" height="16" rx="8"/><polygon points="9,39 14,28 50,28 56,39"/><rect x="21" y="17" width="21" height="12" rx="3"/><rect x="40" y="19.5" width="20" height="5.5" rx="1.5"/></g><g fill="#000"><circle cx="14" cy="46" r="3.6"/><circle cx="25" cy="46" r="3.6"/><circle cx="36" cy="46" r="3.6"/><circle cx="47" cy="46" r="3.6"/></g>',
  walker: '<g fill="#000" stroke="#000" stroke-width="4" stroke-linejoin="round"><polygon points="19,42 28,42 27,53 31,53 31,58 14,58 17,53 19,53"/><polygon points="45,53 47,53 50,58 33,58 33,53 37,53 36,42 45,42"/><rect x="17" y="13" width="30" height="31" rx="4"/><rect x="26" y="7" width="12" height="8" rx="2"/><rect x="4" y="15" width="14" height="18" rx="3"/><polygon points="6,32 16,32 17,42 11,39 5,42"/><rect x="46" y="15" width="14" height="16" rx="3"/><rect x="48.5" y="30" width="4" height="13" rx="1"/><rect x="54" y="30" width="4" height="13" rx="1"/></g><g fill="currentColor"><polygon points="19,42 28,42 27,53 31,53 31,58 14,58 17,53 19,53"/><polygon points="45,53 47,53 50,58 33,58 33,53 37,53 36,42 45,42"/></g><g fill="#000" stroke="#000" stroke-width="2.2" stroke-linejoin="round"><rect x="17" y="13" width="30" height="31" rx="4"/><rect x="26" y="7" width="12" height="8" rx="2"/></g><g fill="currentColor"><rect x="17" y="13" width="30" height="31" rx="4"/><rect x="26" y="7" width="12" height="8" rx="2"/></g><g fill="#000" stroke="#000" stroke-width="2.2" stroke-linejoin="round"><rect x="4" y="15" width="14" height="18" rx="3"/><polygon points="6,32 16,32 17,42 11,39 5,42"/><rect x="46" y="15" width="14" height="16" rx="3"/><rect x="48.5" y="30" width="4" height="13" rx="1"/><rect x="54" y="30" width="4" height="13" rx="1"/></g><g fill="currentColor"><rect x="4" y="15" width="14" height="18" rx="3"/><polygon points="6,32 16,32 17,42 11,39 5,42"/><rect x="46" y="15" width="14" height="16" rx="3"/><rect x="48.5" y="30" width="4" height="13" rx="1"/><rect x="54" y="30" width="4" height="13" rx="1"/></g><g fill="#000"><rect x="23" y="21" width="18" height="5" rx="1.5"/></g>',
  beast: '<g fill="#000" stroke="#000" stroke-width="4" stroke-linejoin="round"><polygon points="27,24 30,15 34,23"/><polygon points="35,23 39,16 42,24"/><path d="M50 30 Q58 26 57 16 Q61 24 55 33 Z"/><ellipse cx="35" cy="33" rx="17" ry="10.5"/><polygon points="19,38 25,38 25,54 17,54"/><polygon points="27,38 32,38 31,54 26,54"/><polygon points="40,38 46,38 47,54 41,54"/><polygon points="47,36 52,34 53,54 48,54"/><circle cx="16" cy="27" r="8"/><polygon points="12,19 14,11 19,20"/><polygon points="4,22 14,21 16,27 5,27"/><polygon points="6,31 16,30 15,36 8,35"/></g><g fill="currentColor"><polygon points="27,24 30,15 34,23"/><polygon points="35,23 39,16 42,24"/><path d="M50 30 Q58 26 57 16 Q61 24 55 33 Z"/><ellipse cx="35" cy="33" rx="17" ry="10.5"/><polygon points="19,38 25,38 25,54 17,54"/><polygon points="27,38 32,38 31,54 26,54"/><polygon points="40,38 46,38 47,54 41,54"/><polygon points="47,36 52,34 53,54 48,54"/><circle cx="16" cy="27" r="8"/><polygon points="12,19 14,11 19,20"/><polygon points="4,22 14,21 16,27 5,27"/><polygon points="6,31 16,30 15,36 8,35"/></g><g fill="#000"><circle cx="15" cy="24.5" r="1.8"/></g>',
  character: '<g fill="#000" stroke="#000" stroke-width="4" stroke-linejoin="round"><polygon points="32,16 53,57 32,52 11,57"/><circle cx="32" cy="13" r="5.5"/><polygon points="26,10 25.5,2.5 29,6 32,0.5 35,6 38.5,2.5 38,10"/><rect x="26" y="18" width="12" height="24" rx="3"/><polygon points="26,40 31,40 30,55 25,55"/><polygon points="33,40 38,40 39,55 34,55"/><rect x="46" y="6" width="5.5" height="31" rx="1.5"/><rect x="40.5" y="34" width="16.5" height="5" rx="1.5"/><rect x="46.5" y="38.5" width="4.5" height="8" rx="1.5"/></g><g fill="currentColor"><polygon points="32,16 53,57 32,52 11,57"/></g><g fill="#000" stroke="#000" stroke-width="2.2" stroke-linejoin="round"><circle cx="32" cy="13" r="5.5"/><polygon points="26,10 25.5,2.5 29,6 32,0.5 35,6 38.5,2.5 38,10"/><rect x="26" y="18" width="12" height="24" rx="3"/><polygon points="26,40 31,40 30,55 25,55"/><polygon points="33,40 38,40 39,55 34,55"/></g><g fill="currentColor"><circle cx="32" cy="13" r="5.5"/><polygon points="26,10 25.5,2.5 29,6 32,0.5 35,6 38.5,2.5 38,10"/><rect x="26" y="18" width="12" height="24" rx="3"/><polygon points="26,40 31,40 30,55 25,55"/><polygon points="33,40 38,40 39,55 34,55"/></g><g fill="#000" stroke="#000" stroke-width="2.2" stroke-linejoin="round"><rect x="46" y="6" width="5.5" height="31" rx="1.5"/><rect x="40.5" y="34" width="16.5" height="5" rx="1.5"/><rect x="46.5" y="38.5" width="4.5" height="8" rx="1.5"/></g><g fill="currentColor"><rect x="46" y="6" width="5.5" height="31" rx="1.5"/><rect x="40.5" y="34" width="16.5" height="5" rx="1.5"/><rect x="46.5" y="38.5" width="4.5" height="8" rx="1.5"/></g>',
  aircraft: '<g fill="#000" stroke="#000" stroke-width="4" stroke-linejoin="round"><polygon points="32,3 36,13 37,50 32,57 27,50 28,13"/><polygon points="36,22 58,40 58,45 37,39"/><polygon points="27,39 6,45 6,40 28,22"/><polygon points="36,47 46,55 46,58.5 35,54"/><polygon points="29,54 18,58.5 18,55 28,47"/></g><g fill="currentColor"><polygon points="32,3 36,13 37,50 32,57 27,50 28,13"/><polygon points="36,22 58,40 58,45 37,39"/><polygon points="27,39 6,45 6,40 28,22"/><polygon points="36,47 46,55 46,58.5 35,54"/><polygon points="29,54 18,58.5 18,55 28,47"/></g><g fill="#000"><polygon points="32,9 34,15 32,22 30,15"/></g>',
  mounted: '<g fill="#000" stroke="#000" stroke-width="4" stroke-linejoin="round"><circle cx="15" cy="46" r="10"/><circle cx="49" cy="46" r="10"/><polygon points="11,41 20,31 45,29 56,37 50,44 19,46"/><polygon points="45,30 50,19.5 55,20.5 51,33"/><circle cx="30" cy="11" r="6.5"/><polygon points="21,31 23,17 35,14.5 47,22 44.5,27 34,22.5 32,32"/></g><g fill="currentColor"><circle cx="15" cy="46" r="10"/><circle cx="49" cy="46" r="10"/></g><g fill="#000" stroke="#000" stroke-width="2.2" stroke-linejoin="round"><polygon points="11,41 20,31 45,29 56,37 50,44 19,46"/><polygon points="45,30 50,19.5 55,20.5 51,33"/></g><g fill="currentColor"><polygon points="11,41 20,31 45,29 56,37 50,44 19,46"/><polygon points="45,30 50,19.5 55,20.5 51,33"/></g><g fill="#000" stroke="#000" stroke-width="2.2" stroke-linejoin="round"><circle cx="30" cy="11" r="6.5"/><polygon points="21,31 23,17 35,14.5 47,22 44.5,27 34,22.5 32,32"/></g><g fill="currentColor"><circle cx="30" cy="11" r="6.5"/><polygon points="21,31 23,17 35,14.5 47,22 44.5,27 34,22.5 32,32"/></g><g fill="#000"><circle cx="15" cy="46" r="3.6"/><circle cx="49" cy="46" r="3.6"/></g>',
};

/**
 * TokenVisual.silhouette_category_for_keywords: body type first (AIRCRAFT, WALKER, MOUNTED / CAVALRY, VEHICLE,
 * MONSTER / BEAST / BEASTS / SWARM), then CHARACTER, else infantry.
 */
export function silhouetteCategoryForKeywords(keywords: readonly unknown[]): SilhouetteCategory {
  const kw = new Set(keywords.map((k) => String(k).trim().toUpperCase()));
  if (kw.has('AIRCRAFT')) return 'aircraft';
  if (kw.has('WALKER')) return 'walker';
  if (kw.has('MOUNTED') || kw.has('CAVALRY')) return 'mounted';
  if (kw.has('VEHICLE')) return 'tank';
  if (kw.has('MONSTER') || kw.has('BEAST') || kw.has('BEASTS') || kw.has('SWARM')) return 'beast';
  if (kw.has('CHARACTER')) return 'character';
  return 'infantry';
}

/** FactionPalettes.get_contrast_text_color: near-black on a light fill (luminance > 0.5), near-white on a dark one. */
export function contrastTextColor(fill: string): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(fill.trim());
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(fill.trim());
  const [r, g, b] = m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : [0, 0, 0];
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.5 ? 'rgb(13,13,13)' : 'rgb(242,242,242)';
}

/** The <symbol>s of the categories used (one <defs> per board; ids w40k-sil-<category>). */
export function silhouetteDefs(used: Iterable<SilhouetteCategory>): string {
  const cats = [...new Set(used)];
  if (cats.length === 0) return '';
  return `<defs>${cats.map((c) => `<symbol id="w40k-sil-${c}" viewBox="0 0 64 64">${SILHOUETTE_BODIES[c]}</symbol>`).join('')}</defs>`;
}

/** TokenVisual._t15_draw_silhouette: the glyph centred on the token, half-size radius * GLYPH_SCALE, upright, tinted. */
export function silhouetteUse(category: SilhouetteCategory, radius: number, tint: string): string {
  const h = Math.round(radius * GLYPH_SCALE * 100) / 100;
  return `<use class="silhouette" data-silhouette="${category}" href="#w40k-sil-${category}" x="${-h}" y="${-h}" width="${2 * h}" height="${2 * h}" color="${tint}" pointer-events="none"/>`;
}
