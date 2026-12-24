// Board parity #8 (Z2's .llm/board-visual-parity.md rows 40-42): Godot's ObjectiveVisual text and transient
// markers as SVG.
//   * labels (ObjectiveVisual._create_marker_cross_and_labels, :180-211): the id ("obj_home_1" -> "HOME 1")
//     centred on the marker, and the control state above the control circle: the controlling army's name in its
//     border colour (update_control, :269-297), "CONTESTED" (equal nonzero OC: MissionManager.is_objective_contested)
//     or "Uncontrolled";
//   * badges under the circle (:385-461): "TEMPTING TARGET (Pn)" (SecondaryMissionManager._mark_tempting_target_visual,
//     an active A Tempting Target card's mission_data.tempting_target_id), "LOOT OBJECTIVE (Pn)" (Orks Freebooter
//     Krew HERE BE LOOT: FactionAbilityManager._update_loot_objective_visual from board.loot_objective) and the 11e
//     card-action line (MissionManager.refresh_card_action_visuals_11e, joined with " · ");
//   * the control-change flash (flash_control_change, :312-383): a ring on the control circle, pulsing out to 1.4x
//     and back three times in 0.8 s, then fading in 0.2 s. Main._setup_objectives flashes only when the controller
//     changed (not on a contested <-> uncontrolled flip, nor when a save is loaded).
// Pure: the labels are drawn from the BoardView (view.ts reads the state); the flash list is diffed by BoardUI.
import type { ObjectiveView } from './view.ts';
import { CONTROL_RADIUS_PX } from '@w40k/engine/missions';

const n = (v: number): string => String(Math.round(v * 100) / 100);
/** svg.ts esc (not imported: svg.ts draws these labels, so it imports this module) */
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** ObjectiveVisual label colours (font_color * modulate, as Godot draws a modulated Label). */
const ID_COLOR = 'rgb(255,242,204)'; // Color(1.0, 0.95, 0.8) (:204)
const CONTROL_BASE: [number, number, number] = [1.0, 0.95, 0.7]; // font_color (:189)
const CONTESTED_MOD: [number, number, number] = [1.0, 1.0, 0.5]; // modulate (:290)
const TEMPTING_COLOR = 'rgb(255,153,26)'; // Color(1.0, 0.6, 0.1) (:401)
const LOOT_COLOR = 'rgb(0,255,51)'; // Color(0.0, 1.0, 0.2) (:429)
const CARD_COLOR = 'rgb(140,230,255)'; // Color(0.55, 0.9, 1.0) (:451)

/** FactionPalettes._match_faction (FactionPalettes.gd:139-157). */
export function matchFaction(factionName: string): string {
  const l = factionName.toLowerCase();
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

/** FactionPalettes.get_player_border_color (FactionPalettes.gd:205-229), as 0..1 channels. */
export function playerBorderColor(player: number, factionName: string): [number, number, number] {
  switch (matchFaction(factionName)) {
    case 'custodes': return [0.85, 0.7, 0.2];
    case 'orks': return [0.2, 0.5, 0.15];
    case 'space_marines': return [0.15, 0.25, 0.55];
    case 'chaos': return [0.55, 0.1, 0.1];
    case 'necrons': return [0.15, 0.5, 0.15];
    case 'aeldari': return [0.85, 0.85, 0.85];
    case 'tau': return [0.8, 0.65, 0.4];
    case 'tyranids': return [0.5, 0.15, 0.4];
    default: return player === 1 ? [0.83, 0.59, 0.38] : [0.85, 0.8, 0.65];
  }
}

const rgb = (c: readonly number[]): string => `rgb(${c.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255)).join(',')})`;
const mul = (a: readonly number[], b: readonly number[]): number[] => a.map((v, i) => v * b[i]!);

/** The id label text (ObjectiveVisual :199-201): "obj_" dropped, upper case, "_" -> " ". */
export function objectiveDisplayId(id: string): string {
  return id.replace('obj_', '').toUpperCase().replace(/_/g, ' ');
}

/** update_control's label: the text and its drawn colour. */
export function controlLabel(o: Pick<ObjectiveView, 'controller' | 'contested' | 'controllerName'>): { text: string; color: string } {
  if (o.controller === 1 || o.controller === 2) return { text: o.controllerName || `Player ${o.controller}`, color: rgb(mul(CONTROL_BASE, playerBorderColor(o.controller, o.controllerName))) };
  if (o.contested) return { text: 'CONTESTED', color: rgb(mul(CONTROL_BASE, CONTESTED_MOD)) };
  return { text: 'Uncontrolled', color: rgb(CONTROL_BASE) };
}

/** Godot Label text drawn with a black outline (outline_size) — SVG paint-order stroke. */
function label(x: number, y: number, text: string, opts: { size: number; fill: string; outline: number; outlineAlpha: number; anchor: 'start' | 'middle'; cls: string }): string {
  return `<text class="${opts.cls}" x="${n(x)}" y="${n(y)}" text-anchor="${opts.anchor}" font-family="sans-serif" font-weight="700" font-size="${opts.size}" fill="${opts.fill}" stroke="#000" stroke-opacity="${opts.outlineAlpha}" stroke-width="${opts.outline}" stroke-linejoin="round" paint-order="stroke">${esc(text)}</text>`;
}

/**
 * The text over one objective, in its own frame (Labels are children of the ObjectiveVisual node; a Label's position
 * is its top-left, so the baseline is that + the font's ascent, ~0.8 em).
 */
export function objectiveLabelsSvg(o: ObjectiveView): string {
  const asc = (size: number): number => size * 0.8;
  const out: string[] = [];
  const ctl = controlLabel(o);
  // the control label sits label_offset above the marker: control radius + 35 (:175), 40 for an area objective (:129)
  out.push(label(-55, -(o.controlR + 35) + asc(20), ctl.text, { size: 20, fill: ctl.color, outline: 3, outlineAlpha: 0.8, anchor: 'start', cls: 'objective-control' }));
  // the id: a 120 x 24 box centred on the marker (:207-209)
  out.push(label(0, -12 + 12 + asc(20) / 2, objectiveDisplayId(o.id), { size: 20, fill: ID_COLOR, outline: 4, outlineAlpha: 0.9, anchor: 'middle', cls: 'objective-id' }));
  const below = o.controlR + 5;
  if (o.temptingTarget > 0) out.push(label(-65, below + asc(17), `TEMPTING TARGET (P${o.temptingTarget})`, { size: 17, fill: TEMPTING_COLOR, outline: 3, outlineAlpha: 0.9, anchor: 'start', cls: 'objective-tempting' }));
  // the loot label drops 20 px when a Tempting Target label is showing (:422-424)
  if (o.lootObjective > 0) out.push(label(-55, below + (o.temptingTarget > 0 ? 20 : 0) + asc(17), `LOOT OBJECTIVE (P${o.lootObjective})`, { size: 17, fill: LOOT_COLOR, outline: 3, outlineAlpha: 0.9, anchor: 'start', cls: 'objective-loot' }));
  // card-action badges: a 240-wide centred line at control radius + 25 (:454-457)
  if (o.cardBadges.length > 0) out.push(label(0, o.controlR + 25 + asc(20), o.cardBadges.join(' · '), { size: 20, fill: CARD_COLOR, outline: 3, outlineAlpha: 0.9, anchor: 'middle', cls: 'objective-card-badges' }));
  const data = `${o.temptingTarget > 0 ? ` data-tempting-target="${o.temptingTarget}"` : ''}${o.lootObjective > 0 ? ` data-loot="${o.lootObjective}"` : ''}${o.cardBadges.length > 0 ? ` data-card-badges="${esc(o.cardBadges.join('|'))}"` : ''}`;
  return `<g class="objective-labels" data-objective="${esc(o.id)}" data-control-text="${esc(ctl.text)}"${data} transform="translate(${n(o.x)} ${n(o.y)})" pointer-events="none">${out.join('')}</g>`;
}

// ------------------------------------------------------------------ control-change flash (T7-39)

/** FLASH_DURATION / FLASH_PULSE_COUNT / FLASH_RING_EXPAND and the 0.2 s fade (:313-318, :382). */
export const FLASH_DURATION_S = 0.8;
export const FLASH_PULSE_COUNT = 3;
export const FLASH_RING_EXPAND = 1.4;
export const FLASH_FADE_S = 0.2;
/** the whole effect, after which BoardUI drops it */
export const FLASH_TOTAL_MS = Math.round((FLASH_DURATION_S + FLASH_FADE_S) * 1000);

export interface ObjectiveFlash {
  id: string;
  x: number;
  y: number;
  controlR: number;
  newController: number;
  oldController: number;
}

/** flash_control_change's colour choice (:326-339): from the AI's (Player 2's) point of view. */
export function flashColor(newController: number, oldController: number): string {
  if (newController === 2) return 'rgb(26,255,51)'; // FLASH_COLOR_AI_CAPTURE Color(0.1, 1.0, 0.2, 0.8)
  if (oldController === 2) return 'rgb(255,38,13)'; // FLASH_COLOR_AI_LOSS Color(1.0, 0.15, 0.05, 0.8)
  if (newController === 0) return 'rgb(255,255,51)'; // FLASH_COLOR_CONTESTED Color(1.0, 1.0, 0.2, 0.8)
  return 'rgb(255,38,13)'; // Player 1 captured: AI_LOSS
}

/** Where each objective is and who controls it (MissionManager.objective_control_state), for the flash diff. */
export function objectiveControlOf(state: { [k: string]: unknown } | null | undefined): Array<Pick<ObjectiveView, 'id' | 'x' | 'y' | 'controlR' | 'controller'>> {
  const st = (state ?? {}) as { board?: { objectives?: unknown }; mission_manager?: { objective_control_state?: { [id: string]: unknown } } };
  const control = st.mission_manager?.objective_control_state ?? {};
  const out: Array<Pick<ObjectiveView, 'id' | 'x' | 'y' | 'controlR' | 'controller'>> = [];
  for (const o of Array.isArray(st.board?.objectives) ? (st.board.objectives as Array<{ id?: unknown; position?: { x?: unknown; y?: unknown } }>) : []) {
    if (!o || !o.position) continue;
    const id = String(o.id ?? '');
    out.push({ id, x: Number(o.position.x), y: Number(o.position.y), controlR: CONTROL_RADIUS_PX, controller: Number(control[id] ?? 0) || 0 });
  }
  return out;
}

/** The objectives whose controller changed between two renders (Main._setup_objectives: `controller != old_ctrl`). */
export function objectiveFlashes(prev: ReadonlyMap<string, number> | null, objectives: ReadonlyArray<Pick<ObjectiveView, 'id' | 'x' | 'y' | 'controlR' | 'controller'>>): ObjectiveFlash[] {
  if (!prev) return [];
  const out: ObjectiveFlash[] = [];
  for (const o of objectives) {
    const old = prev.get(o.id);
    if (old === undefined || old === o.controller) continue;
    out.push({ id: o.id, x: o.x, y: o.y, controlR: o.controlR, newController: o.controller, oldController: old });
  }
  return out;
}

/**
 * The flash rings (z 3 in the marker: over the circle, under the labels). One SMIL run: each pulse eases out to
 * FLASH_RING_EXPAND in half its time and back in the other half, then the ring fades; `begin` is the moment the
 * flash started on this SVG's timeline (BoardUI passes it, so a re-render mid-run carries on where it was).
 */
export function objectiveFlashSvg(flashes: readonly ObjectiveFlash[], beginS = 0): string {
  if (flashes.length === 0) return '';
  const total = FLASH_DURATION_S + FLASH_FADE_S;
  const pulse = FLASH_DURATION_S / FLASH_PULSE_COUNT;
  const values: string[] = [];
  const times: string[] = [];
  const splines: string[] = [];
  for (let i = 0; i < FLASH_PULSE_COUNT; i++) {
    values.push('1', n(FLASH_RING_EXPAND));
    times.push(n((i * pulse) / total), n((i * pulse + pulse / 2) / total));
    splines.push('0.5 1 0.89 1', '0.11 0 0.5 0'); // TRANS_QUAD EASE_OUT, then EASE_IN
  }
  values.push('1', '1');
  times.push(n(FLASH_DURATION_S / total), '1');
  splines.push('0 0 1 1');
  const out = [`<g class="objective-flashes" data-count="${flashes.length}" pointer-events="none">`];
  for (const f of flashes) {
    const c = flashColor(f.newController, f.oldController);
    out.push(`<g class="objective-flash" data-objective="${esc(f.id)}" data-new-controller="${f.newController}" data-old-controller="${f.oldController}" data-color="${c}" transform="translate(${n(f.x)} ${n(f.y)})">`);
    out.push(`<circle r="${n(f.controlR)}" fill="none" stroke="${c}" stroke-opacity="0.8" stroke-width="8">`);
    out.push(`<animateTransform attributeName="transform" type="scale" values="${values.join(';')}" keyTimes="${times.join(';')}" calcMode="spline" keySplines="${splines.join(';')}" begin="${n(beginS)}s" dur="${n(total)}s" fill="freeze"/>`);
    out.push(`<animate attributeName="stroke-opacity" values="0.8;0.8;0" keyTimes="0;${n(FLASH_DURATION_S / total)};1" begin="${n(beginS)}s" dur="${n(total)}s" fill="freeze"/>`);
    out.push('</circle></g>');
  }
  out.push('</g>');
  return out.join('');
}
