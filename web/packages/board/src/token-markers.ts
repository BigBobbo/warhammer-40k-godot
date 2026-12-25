// Board parity #9 (Z2's .llm/board-visual-parity.md rows 6, 15, 18): TokenVisual's letter-style (default) per-token
// markers as SVG.
//   * the unit name plate (TokenVisual._draw_unit_name_label, :1724-1790): one per unit, under its first alive model
//     (_is_unit_label_anchor :1796-1802; it moves as casualties fall), "Name [alive/total]" for a multi-model unit,
//     the name shortened to 24 characters keeping its Greek-letter suffix (_compact_unit_name :1700-1722), 11 px in
//     the army's accent colour (_get_faction_accent_color :1968-1981) on a dark pill;
//   * the special-weapon dashes (_draw_special_weapon_indicator :1526-1558): the model whose ranged loadout differs
//     from the mob's majority (RulesEngine.get_special_weapon_model_ids) gets four amber dashes on its base rim at
//     screen N / E / S / W over darker backing arcs;
//   * the model-type ring (_draw_model_type_ring :1684-1693, colour :1601-1608 / :1655-1675): a mixed-profile unit's
//     models (a Boss Nob among Boyz) carry a 2 px ring in their profile's colour just inside the T08 slot ring
//     (_t08_model_type_ring_radius :424-430).
// Pure: the plate / ring data comes from the state (view.ts); the special-weapon model ids need the engine's loadout
// tables, so BoardUI resolves them on a copy (Godot resolves the unit in place while drawing) and passes them in.
import { getSpecialWeaponModelIds } from '@w40k/engine/data';
import type { LoadoutContext } from '@w40k/engine/data';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state units), as in view.ts
type Dict = { [key: string]: any };

const n = (v: number): string => String(Math.round(v * 100) / 100);
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const rgba = (c: readonly number[]): string => `rgb(${c.slice(0, 3).map((v) => Math.round(v * 255)).join(',')})`;

/** UNIT_LABEL_MAX_CHARS (:1698) */
export const UNIT_LABEL_MAX_CHARS = 24;
/** the plate's font size (:1753) */
export const PLATE_FONT_PX = 11;

/** TokenVisual._compact_unit_name: elide the middle of a long name, keep the trailing word (the Greek suffix). */
export function compactUnitName(displayName: string): string {
  if (displayName.length <= UNIT_LABEL_MAX_CHARS) return displayName;
  const space = displayName.lastIndexOf(' ');
  if (space > 0) {
    const suffix = displayName.slice(space + 1);
    const headRoom = UNIT_LABEL_MAX_CHARS - suffix.length - 3;
    if (suffix.length > 0 && headRoom >= 3) return `${displayName.slice(0, headRoom).trim()}.. ${suffix}`;
  }
  return `${displayName.slice(0, UNIT_LABEL_MAX_CHARS - 2)}..`;
}

/** TokenVisual._get_faction_name (:2181-2205): the owner's army name, else one inferred from the unit's keywords. */
export function tokenFactionName(state: Dict, unit: Dict): string {
  const owner = String(unit.owner ?? '');
  const f = state.factions?.[owner];
  const faction = f && typeof f === 'object' ? String(f.name ?? `Player ${owner}`) : `Player ${owner}`;
  if (faction === 'Unknown' || faction.startsWith('Player')) {
    for (const kw of Array.isArray(unit.meta?.keywords) ? unit.meta.keywords : []) {
      const k = String(kw).toLowerCase();
      if (k.includes('ork')) return 'Orks';
      if (k.includes('space marine') || k.includes('astartes')) return 'Space Marines';
      if (k.includes('custode')) return 'Adeptus Custodes';
    }
  }
  return faction;
}

/** TokenVisual._get_faction_accent_color (:1968-1981), the plate's text colour at alpha 0.9 (:1782-1783). */
export function factionAccentColor(factionName: string, owner: number): [number, number, number] {
  const f = factionName.toLowerCase();
  if (f.includes('custode')) return [0.85, 0.7, 0.2];
  if (f.includes('space marine') || f.includes('astartes')) return [0.75, 0.6, 0.3];
  if (f.includes('ork')) return [0.6, 0.7, 0.3];
  return owner === 1 ? [0.7, 0.55, 0.3] : [0.7, 0.5, 0.45];
}

export interface NamePlate {
  /** the model carrying it: the unit's first model with wounds left */
  modelId: string;
  text: string;
  color: string;
  alive: number;
  total: number;
}

/** TokenVisual._draw_unit_name_label's text and anchor for one unit ('' modelId: nothing to draw). */
export function namePlate(state: Dict, unit: Dict): NamePlate | null {
  const meta = unit.meta ?? {};
  const name = String(meta.display_name ?? meta.name ?? '');
  if (name === '') return null;
  const models: Dict[] = Array.isArray(unit.models) ? unit.models : [];
  const wounds = (m: Dict, d: number): number => Number(m.current_wounds ?? m.wounds ?? d);
  // _is_unit_label_anchor: current_wounds (else wounds, else 1) > 0; a model the engine marked dead has none left
  const anchor = models.find((m) => m.alive !== false && wounds(m, 1) > 0);
  if (!anchor) return null;
  const total = models.length;
  // the count reads current_wounds with a default of 1 (:1764-1768)
  const alive = models.filter((m) => m.alive !== false && Number(m.current_wounds ?? 1) > 0).length;
  const short = compactUnitName(name);
  const text = total > 1 ? `${short} [${alive}/${total}]` : short;
  return { modelId: String(anchor.id ?? ''), text, color: rgba(factionAccentColor(tokenFactionName(state, unit), Number(unit.owner ?? 0))), alive, total };
}

/**
 * The plate under a base (token-local, unrotated: Godot draws it in the token's frame with the base's rotation
 * applied only to the shape). label_y = base radius + font size + 3 is the text baseline; the pill spans
 * [baseline - 11, baseline + 5] and 4 px either side of the text. SVG cannot measure text here, so the width is
 * Rajdhani's ~0.5 em average advance per character.
 */
export function namePlateSvg(p: NamePlate, x: number, y: number, baseRadius: number, unitId: string): string {
  const baseline = baseRadius + PLATE_FONT_PX + 3;
  const w = p.text.length * PLATE_FONT_PX * 0.5;
  return `<g class="name-plate" data-unit="${esc(unitId)}" data-model="${esc(p.modelId)}" data-alive="${p.alive}" data-total="${p.total}" transform="translate(${n(x)} ${n(y)})">`
    + `<rect x="${n(-w / 2 - 4)}" y="${n(baseline - PLATE_FONT_PX)}" width="${n(w + 8)}" height="${PLATE_FONT_PX + 5}" fill="rgb(13,13,13)" fill-opacity="0.8" stroke="${p.color}" stroke-opacity="0.3" stroke-width="1"/>`
    + `<text x="0.5" y="${n(baseline + 0.5)}" text-anchor="middle" font-family="sans-serif" font-size="${PLATE_FONT_PX}" fill="#000" fill-opacity="0.7">${esc(p.text)}</text>`
    + `<text x="0" y="${n(baseline)}" text-anchor="middle" font-family="sans-serif" font-size="${PLATE_FONT_PX}" fill="${p.color}" fill-opacity="0.9">${esc(p.text)}</text></g>`;
}

/** MODEL_TYPE_COLORS (:1601-1608), alpha 0.85 */
export const MODEL_TYPE_COLORS: ReadonlyArray<readonly [number, number, number]> = [
  [0.2, 0.8, 0.3], // green
  [0.3, 0.5, 1.0], // blue
  [1.0, 0.55, 0.1], // orange
  [0.8, 0.3, 0.8], // purple
  [1.0, 0.85, 0.1], // yellow
  [0.1, 0.85, 0.85], // cyan
];

/** _get_model_type_ring_color (:1655-1682): '' when the unit has one profile or the model none. */
export function modelTypeRingColor(unit: Dict, model: Dict): string {
  const mt = model.model_type;
  if (typeof mt !== 'string' || mt === '') return '';
  const profiles = unit.meta?.model_profiles;
  const keys = profiles && typeof profiles === 'object' ? Object.keys(profiles).sort() : [];
  if (keys.length <= 1) return '';
  const i = keys.indexOf(mt);
  if (i < 0) return '';
  return rgba(MODEL_TYPE_COLORS[i % MODEL_TYPE_COLORS.length]!);
}

/** _t08_model_type_ring_radius with the slot ring painted (letter style): 1 px inside the slot ring's inner edge. */
export function modelTypeRingRadius(radius: number): number {
  const slotW = Math.max(2.5, radius * 0.11);
  const slotMid = Math.min(radius * 0.94, radius - slotW * 0.5);
  return slotMid - slotW * 0.5 - 1;
}

export function modelTypeRingSvg(radius: number, color: string): string {
  return `<circle class="model-type-ring" r="${n(modelTypeRingRadius(radius))}" fill="none" stroke="${color}" stroke-opacity="0.85" stroke-width="2"/>`;
}

/** The four amber dashes (screen-aligned: drawn outside the token's rotation). */
export function specialWeaponSvg(radius: number): string {
  const dashW = Math.max(3, radius * 0.13);
  const half = (20 * Math.PI) / 180;
  const arc = (a: number): string => {
    const x0 = radius * Math.cos(a - half);
    const y0 = radius * Math.sin(a - half);
    const x1 = radius * Math.cos(a + half);
    const y1 = radius * Math.sin(a + half);
    return `M${n(x0)} ${n(y0)}A${n(radius)} ${n(radius)} 0 0 1 ${n(x1)} ${n(y1)}`;
  };
  const d = [-Math.PI / 2, 0, Math.PI / 2, Math.PI].map(arc).join('');
  return `<g class="special-weapon"><path d="${d}" fill="none" stroke="rgb(31,20,0)" stroke-opacity="0.92" stroke-width="${n(dashW + 2)}"/><path d="${d}" fill="none" stroke="rgb(255,184,31)" stroke-width="${n(dashW)}"/></g>`;
}

/**
 * RulesEngine.get_special_weapon_model_ids for every unit, as `unit/model` keys. Godot resolves the unit's loadout in
 * place (its token draw is that resolve's only writer); here a copy is resolved so the board never changes the state.
 */
export function specialWeaponModels(state: Dict, loadout: LoadoutContext | undefined): Set<string> {
  const out = new Set<string>();
  if (!loadout) return out;
  for (const [uid, u] of Object.entries((state.units ?? {}) as { [id: string]: Dict })) {
    if (!u || !Array.isArray(u.models) || u.models.length < 2) continue;
    try {
      for (const mid of getSpecialWeaponModelIds(structuredClone(u), loadout)) out.add(`${uid}/${mid}`);
    } catch {
      // a unit the resolver cannot read draws no dashes (as Godot, which skips unresolved units)
    }
  }
  return out;
}
