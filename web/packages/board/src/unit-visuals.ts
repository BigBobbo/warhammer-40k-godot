// Row 68 (Z2 gap sweep): Godot's per-squad token colour and letter label.
//
// Godot keeps both in GameState.state.unit_visuals[unit_id] = { color: "rrggbb" (Color.to_html(false)), label: "" }
// (GameState.gd:1850-1955): the token colour is auto-assigned from the owner's FactionPalettes palette on first draw
// (auto_assign_unit_color: the first palette colour none of the player's units uses, else one no same-named squad uses),
// and the player changes it with Right-click > Change Color (UnitColorPickerPopup: the palette's swatches) and the
// letter with Right-click > Change Label (Main._show_unit_label_dialog: max 6 characters, empty = the auto letter).
// The map is UI metadata, mutated in place (not through an action) and saved with the state (StateSerializer keeps
// it; compute_state_hash leaves it out).

import type { Dict } from './flows.ts';

/** FactionPalettes._match_faction (FactionPalettes.gd:139-157); toggles.ts has the same, but view.ts must not import it (toggles -> svg -> view). */
function matchFaction(name: string): string {
  const l = name.toLowerCase();
  if (l.includes('custode')) return 'custodes';
  if (l.includes('space marine') || l.includes('astartes')) return 'space_marines';
  if (l.includes('ork')) return 'orks';
  if (l.includes('aeldari') || l.includes('eldar') || l.includes('craftworld')) return 'aeldari';
  if (l.includes('tyranid') || l.includes('nid')) return 'tyranids';
  if (l.includes('chaos') || l.includes('heretic') || l.includes('daemon')) return 'chaos';
  if (l.includes('necron')) return 'necrons';
  if (l.includes('tau') || l.includes("t'au")) return 'tau';
  return 'generic';
}

type RGB = [number, number, number];

/** FactionPalettes.PALETTES (FactionPalettes.gd:38-136), keyed by _match_faction. */
export const FACTION_PALETTES: { readonly [key: string]: readonly RGB[] } = {
  space_marines: [[0.15, 0.25, 0.55], [0.75, 0.6, 0.15], [0.55, 0.1, 0.1], [0.2, 0.35, 0.2], [0.1, 0.1, 0.1], [0.7, 0.7, 0.72], [0.4, 0.2, 0.5], [0.85, 0.55, 0.15], [0.3, 0.5, 0.6], [0.6, 0.3, 0.15]],
  custodes: [[0.85, 0.7, 0.2], [0.65, 0.15, 0.15], [0.9, 0.8, 0.4], [0.45, 0.1, 0.1], [0.7, 0.55, 0.15], [0.3, 0.05, 0.05], [0.8, 0.65, 0.3], [0.5, 0.2, 0.2]],
  orks: [[0.2, 0.5, 0.15], [0.55, 0.45, 0.1], [0.6, 0.15, 0.1], [0.35, 0.55, 0.2], [0.1, 0.3, 0.1], [0.5, 0.35, 0.15], [0.15, 0.15, 0.15], [0.7, 0.5, 0.2], [0.3, 0.2, 0.1]],
  aeldari: [[0.85, 0.85, 0.85], [0.15, 0.2, 0.5], [0.7, 0.2, 0.15], [0.2, 0.45, 0.2], [0.6, 0.5, 0.15], [0.5, 0.15, 0.5], [0.1, 0.3, 0.4], [0.8, 0.6, 0.3]],
  tyranids: [[0.5, 0.15, 0.4], [0.6, 0.55, 0.35], [0.15, 0.35, 0.2], [0.65, 0.2, 0.15], [0.1, 0.1, 0.3], [0.4, 0.3, 0.15], [0.7, 0.35, 0.5], [0.25, 0.15, 0.35]],
  chaos: [[0.55, 0.1, 0.1], [0.15, 0.3, 0.15], [0.5, 0.15, 0.5], [0.2, 0.25, 0.5], [0.1, 0.1, 0.1], [0.65, 0.55, 0.15], [0.45, 0.2, 0.1], [0.6, 0.6, 0.6]],
  necrons: [[0.2, 0.2, 0.2], [0.15, 0.5, 0.15], [0.7, 0.7, 0.7], [0.85, 0.7, 0.2], [0.1, 0.3, 0.35], [0.35, 0.35, 0.35], [0.5, 0.5, 0.15], [0.4, 0.2, 0.1]],
  tau: [[0.8, 0.65, 0.4], [0.7, 0.7, 0.75], [0.15, 0.2, 0.35], [0.55, 0.3, 0.1], [0.6, 0.15, 0.1], [0.3, 0.35, 0.2], [0.1, 0.1, 0.15], [0.5, 0.5, 0.3]],
  generic: [[0.2, 0.35, 0.6], [0.6, 0.2, 0.15], [0.2, 0.5, 0.2], [0.7, 0.6, 0.15], [0.5, 0.15, 0.45], [0.15, 0.45, 0.45], [0.7, 0.4, 0.15], [0.6, 0.6, 0.6], [0.35, 0.2, 0.1], [0.8, 0.4, 0.5], [0.15, 0.15, 0.3], [0.4, 0.5, 0.3]],
};

/** Color.to_html(false): lower-case rrggbb, each channel round(c * 255) (checked live: Color(0.2, 0.5, 0.15) -> "338026"). */
export function toHtml(c: RGB): string {
  return c.map((v) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0')).join('');
}

/** FactionPalettes.get_palette(faction_name) as rrggbb strings. */
export function factionPalette(factionName: string): string[] {
  return (FACTION_PALETTES[matchFaction(factionName)] ?? FACTION_PALETTES.generic).map(toHtml);
}

/** The palette of the unit's owner (UnitColorPickerPopup.setup: GameState.state.factions[str(owner)].name). */
export function unitPalette(state: Dict, unitId: string): string[] {
  const owner = Number(state.units?.[unitId]?.owner ?? 1);
  return factionPalette(String(state.factions?.[String(owner)]?.name ?? ''));
}

const visuals = (state: Dict): Dict => {
  if (!state.unit_visuals || typeof state.unit_visuals !== 'object') state.unit_visuals = {};
  return state.unit_visuals as Dict;
};
const entry = (state: Dict, unitId: string): Dict => {
  const v = visuals(state);
  if (!v[unitId] || typeof v[unitId] !== 'object') v[unitId] = { color: '', label: '' };
  return v[unitId] as Dict;
};
const hexOf = (s: unknown): string => (typeof s === 'string' ? s.replace(/^#/, '').toLowerCase() : '');

/** GameState.get_unit_color: the stored rrggbb, '' when unassigned. */
export function storedUnitColor(state: Dict, unitId: string): string {
  return hexOf(state.unit_visuals?.[unitId]?.color);
}

/** GameState.set_unit_color (stores rrggbb). */
export function setUnitColor(state: Dict, unitId: string, hex: string): void {
  entry(state, unitId).color = hexOf(hex);
}

/** GameState.get_unit_label: the custom label, '' = the auto letter. */
export function unitLabel(state: Dict, unitId: string): string {
  const l = state.unit_visuals?.[unitId]?.label;
  return typeof l === 'string' ? l : '';
}

/** GameState.set_unit_label (Main._show_unit_label_dialog's LineEdit: max_length 6). */
export function setUnitLabel(state: Dict, unitId: string, label: string): void {
  entry(state, unitId).label = String(label).slice(0, 6);
}

/** GameState.auto_assign_unit_color: pick, store and return a distinct palette colour for the unit. */
export function autoAssignUnitColor(state: Dict, unitId: string): string {
  const unit = state.units?.[unitId];
  if (!unit) return '666666';
  const player = Number(unit.owner ?? 1);
  const baseName = String(unit.meta?.name ?? '');
  const palette = factionPalette(String(state.factions?.[String(player)]?.name ?? ''));
  const usedAll = new Set<string>();
  const usedSiblings = new Set<string>();
  for (const [uid, vis] of Object.entries(visuals(state))) {
    if (uid === unitId) continue;
    const other = state.units?.[uid];
    if (!other || Number(other.owner ?? 0) !== player) continue;
    const hex = hexOf((vis as Dict)?.color);
    if (hex === '') continue;
    usedAll.add(hex);
    if (String(other.meta?.name ?? '') === baseName) usedSiblings.add(hex);
  }
  const chosen = palette.find((c) => !usedAll.has(c)) ?? palette.find((c) => !usedSiblings.has(c)) ?? palette[0]!;
  setUnitColor(state, unitId, chosen);
  return chosen;
}

/** TokenVisual._get_token_color: the stored colour, auto-assigned (and stored) when the unit has none. */
export function unitColor(state: Dict, unitId: string): string {
  return storedUnitColor(state, unitId) || autoAssignUnitColor(state, unitId);
}

/**
 * Main._create_unit_visuals' first draw (Main.gd:9788): every unit on the board without a stored colour gets one, in
 * the state's unit order, so a fresh game's squads come out distinct and the colours are in the save. Returns true
 * when anything was assigned.
 */
export function ensureUnitColors(state: Dict): boolean {
  let changed = false;
  for (const uid of Object.keys((state.units ?? {}) as Dict)) {
    if (storedUnitColor(state, uid) !== '') continue;
    autoAssignUnitColor(state, uid);
    changed = true;
  }
  return changed;
}

/** TokenVisual._get_letter_label (TokenVisual.gd:1261-1301): the custom label, else the auto letter counter. */
export function letterLabel(state: Dict, unitId: string): string {
  const custom = unitLabel(state, unitId);
  if (custom !== '') return custom;
  const unit = state.units?.[unitId];
  if (!unit) return '?';
  const name = String(unit.meta?.name ?? '?');
  const kws = ((unit.meta?.keywords ?? []) as unknown[]).map((k) => String(k).toUpperCase());
  const first = name.split(' ')[0] ?? name;
  // _get_unit_type: VEHICLE / MONSTER keep their first word (up to 5 characters)
  if (kws.includes('VEHICLE') || kws.includes('MONSTER')) return first.slice(0, Math.min(first.length, 5));
  if (kws.includes('CHARACTER')) return first.length <= 4 ? first : first.slice(0, 3);
  const composition = (unit.meta?.unit_composition ?? []) as unknown[];
  if (Array.isArray(composition) && composition.length > 1) return `${name.slice(0, 2).toUpperCase()}*`;
  return name.slice(0, 2);
}

/** FactionPalettes.get_contrast_text_color: dark text on a light colour, light on a dark one. */
export function contrastOn(hex: string): string {
  const h = hexOf(hex).padEnd(6, '0');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as [number, number, number];
  return 0.299 * r + 0.587 * g + 0.114 * b > 0.5 ? 'rgb(13,13,13)' : 'rgb(242,242,242)';
}

/**
 * Every unit's token colour without touching the state: the stored ones, and for a unit with none the colour
 * ensureUnitColors would give it (on a copy of unit_visuals). For renderers of a state BoardUI does not own.
 */
export function unitColorMap(state: Dict): { [unitId: string]: string } {
  const copy: Dict = { ...state, unit_visuals: Object.fromEntries(Object.entries((state.unit_visuals ?? {}) as Dict).map(([k, v]) => [k, { ...(v as Dict) }])) };
  ensureUnitColors(copy);
  const out: { [unitId: string]: string } = {};
  for (const uid of Object.keys((state.units ?? {}) as Dict)) out[uid] = storedUnitColor(copy, uid);
  return out;
}
