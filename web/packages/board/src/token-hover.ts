// Z2 gap sweep row 67: Main._show_token_hover (Main.gd:9422) — the stats card a short dwell over a token shows: the
// unit's name in its player's colour, M / T / Sv / W / OC (+ the invulnerable save, or an effect's better one), models
// and wounds left, the status-marker explanations (_build_status_marker_hover_text), the first three keywords, and the
// hovered model's own profile and weapons (_build_model_profile_hover_text). The text and colours follow Godot's BBCode;
// here it is HTML. Pure: the BoardUI places and times it (HOVER_DWELL_MS, 4 px tolerance).
import { custodes, orks } from '@w40k/engine/codex';
import { ensureLoadoutResolved } from '@w40k/engine/data';
import type { LoadoutContext } from '@w40k/engine/data';
import type { Dict } from './flows.ts';

/** Main.HOVER_DWELL_SEC / HOVER_DWELL_MOVE_TOLERANCE_PX */
export const HOVER_DWELL_MS = 550;
export const HOVER_DWELL_TOLERANCE_PX = 4;

const esc = (s: unknown): string => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const c = (colour: string, text: string): string => `<span style="color:${colour}">${text}</span>`;
const cap = (s: string): string => s.split(/[_\s]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');

/** _build_status_marker_hover_text: one HTML line per active marker. */
export function statusMarkerLines(unit: Dict): string[] {
  const flags = (unit.flags ?? {}) as Dict;
  const lines: string[] = [];
  if (flags.battle_shocked) {
    lines.push(`${c('#FF4A3A', '<b>! Battle-shocked</b>')} ${c('#888888', '(red ring)')}`);
    lines.push(c('#CC9A93', 'Failed a Battle-shock test (Below Half-strength) or was shocked by an effect (e.g. emergency disembark).'));
    lines.push(c('#CC9A93', 'OC 0 — cannot hold objectives; cannot use Stratagems; cannot start Actions; Desperate Escape tests fail on 1-3.'));
    lines.push(c('#CC9A93', 'Tests again at the start of its next Command phase.'));
  }
  const K = custodes.CustodesKatah;
  if (K.unitDictReadied(unit)) lines.push(`${c('#DBAE38', '<b>◆ Readied</b>')} ${c('#888888', '(gold K badge)')} ${c('#AAAAAA', "— Martial Ka'tah: can use one ka'tah ability")}`);
  for (const kid of K.activeKatahs(unit)) lines.push(`${c('#DBAE38', `<b>${esc(K.katahDisplayName(kid))}</b>`)} ${c('#AAAAAA', `— ${esc(K.katahShort(kid))}`)}`);
  if (flags.ork11e_riled_up || flags.waaagh_active) {
    let summary = String(orks.orkArmyRules.waaaghEffectsSummary());
    for (const prefix of ['riled up:', 'waaagh!:']) if (summary.toLowerCase().startsWith(prefix)) summary = summary.slice(prefix.length).trim();
    lines.push(summary === '' ? c('#7FD13B', '<b>Riled up</b>') : `${c('#7FD13B', '<b>Riled up</b>')} ${c('#AAAAAA', `— ${esc(summary)}`)}`);
  }
  if (flags.has_fought) lines.push(`${c('#6FBF6F', '<b>Fought</b>')} ${c('#888888', '(green check)')} ${c('#AAAAAA', '— has fought this turn')}`);
  else if (flags.is_engaged) {
    const prio = Number(flags.fight_priority ?? 1);
    const pt = prio === 0 ? ` ${c('#E8C86A', '(Fights First)')}` : prio === 2 ? ` ${c('#999999', '(Fights Last)')}` : '';
    lines.push(`${c('#DDDDDD', '<b>Engaged</b>')} ${c('#888888', '(swords badge)')} ${c('#AAAAAA', '— within Engagement Range of an enemy')}${pt}`);
  }
  const acts: string[] = [];
  if (flags.has_charged || flags.charged_this_turn) acts.push(c('#E68019', 'Charged'));
  if (String(flags.performed_action ?? '') !== '') acts.push(c('#B24DE6', `Action: ${esc(cap(String(flags.performed_action)))}`));
  if (flags.has_shot) acts.push(c('#3399E6', 'Shot'));
  if (flags.advanced) acts.push(c('#4DCC4D', 'Advanced'));
  else if (flags.fell_back) acts.push(c('#4DCC4D', 'Fell Back'));
  else if (flags.moved) acts.push(c('#4DCC4D', 'Moved'));
  if (acts.length) lines.push(`${c('#AAAAAA', 'This turn:')} ${acts.join(', ')} ${c('#888888', '(bar under base)')}`);
  const mfd = String(flags.marked_for_death ?? '');
  if (mfd !== '') lines.push(`${c(mfd === 'alpha' ? '#FF6655' : '#E6B333', `<b>Marked for Death (${esc(cap(mfd))})</b>`)} ${c('#AAAAAA', '— the marking player scores VP if this unit is destroyed')}`);
  if (flags.beacon) lines.push(`${c('#39D6FF', '<b>Beacon</b>')} ${c('#AAAAAA', '— designated unit for the Beacon secondary mission')}`);
  return lines;
}

/** _build_model_profile_hover_text: the hovered model's profile label, its wounds, stat overrides and weapons. */
export function modelProfileHtml(unit: Dict, modelId: string, loadout?: LoadoutContext): string {
  if (modelId === '') return '';
  const meta = (unit.meta ?? {}) as Dict;
  const profiles = (meta.model_profiles ?? {}) as Dict;
  const work = structuredClone(unit) as Dict;
  if (loadout) {
    try {
      ensureLoadoutResolved(work, loadout);
    } catch {
      // an unresolvable loadout: the profile's own weapons, as Godot falls back
    }
  }
  const model = ((work.models ?? []) as Dict[]).find((m) => String(m.id ?? '') === modelId);
  if (!model) return '';
  const resolved = Array.isArray(model.ranged_loadout) && model.ranged_loadout.length > 0 ? (model.ranged_loadout as unknown[]).map(String) : null;
  const type = String(model.model_type ?? '');
  const hasProfile = Object.keys(profiles).length > 0 && type !== '' && type in profiles;
  if (!hasProfile && !resolved) return '';
  const profile = (hasProfile ? profiles[type] : {}) as Dict;
  let label = String(profile.label ?? '');
  if (label === '') label = type !== '' ? type : String(meta.name ?? 'Model');
  const index = new Map<string, Dict>();
  for (const w of (meta.weapons ?? []) as Dict[]) index.set(String(w.name ?? ''), w);
  const ranged: string[] = resolved ?? (hasProfile ? ((profile.weapons ?? []) as unknown[]).map(String).filter((n) => String(index.get(n)?.type ?? '') === 'Ranged') : []);
  const melee: string[] = hasProfile ? ((profile.weapons ?? []) as unknown[]).map(String).filter((n) => { const w = index.get(n); return !w || String(w.type ?? '') !== 'Ranged'; }) : [];
  const dash = (v: unknown): string => (v === undefined || v === null ? '-' : String(v));
  const lines: string[] = [];
  for (const n of ranged) {
    const w = index.get(n);
    lines.push(w ? `• ${esc(w.name ?? n)} ${c('#888888', `${esc(dash(w.range))}"  A${esc(dash(w.attacks))} BS${esc(dash(w.ballistic_skill))} S${esc(dash(w.strength))} AP${esc(w.ap ?? '0')} D${esc(dash(w.damage))}`)}` : `• ${esc(n)}`);
  }
  for (const n of melee) {
    const w = index.get(n);
    lines.push(w ? `• ${esc(w.name ?? n)} ${c('#888888', `A${esc(dash(w.attacks))} WS${esc(dash(w.weapon_skill))} S${esc(dash(w.strength))} AP${esc(w.ap ?? '0')} D${esc(dash(w.damage))}`)}` : `• ${esc(n)}`);
  }
  let block = `<div class="hover-profile">${c('#D49761', '──────────')}<br><b>${c('#E8C86A', esc(label))}</b> ${c('#888888', `(${esc(model.id ?? modelId)})`)}`;
  const wMax = Number(model.wounds ?? 0);
  const wCur = Number(model.current_wounds ?? wMax);
  const unitW = Number(meta.stats?.wounds ?? 0);
  if (wMax > 0 && (wMax !== unitW || wCur !== wMax)) block += `  ${c('#9BD49B', `W:${wCur}/${wMax}`)}`;
  const ov = (profile.stats_override ?? {}) as Dict;
  if (Object.keys(ov).length) block += `<br>${c('#9BD49B', esc(Object.entries(ov).map(([k, v]) => `${cap(k)} ${String(v)}`).join(', ')))}`;
  for (const l of lines) block += `<br>${l}`;
  return `${block}</div>`;
}

export interface TokenHoverCard {
  unitId: string;
  modelId: string;
  /** The card's HTML (Godot's BBCode, as spans). */
  html: string;
  /** The text lines, for tests. */
  stats: string;
  models: string;
}

/** Main._show_token_hover for `unitId` (and the hovered `modelId`), or null when the unit is gone. */
export function tokenHoverCard(state: Dict, unitId: string, modelId = '', loadout?: LoadoutContext): TokenHoverCard | null {
  const unit = state.units?.[unitId] as Dict | undefined;
  if (!unit) return null;
  const meta = (unit.meta ?? {}) as Dict;
  const stats = (meta.stats ?? {}) as Dict;
  const name = String(meta.name ?? unitId);
  const parts: string[] = [];
  const plain: string[] = [];
  for (const [k, l, suffix] of [['move', 'M', '"'], ['toughness', 'T', ''], ['save', 'Sv', '+'], ['wounds', 'W', ''], ['objective_control', 'OC', '']]) {
    const v = stats[k];
    const t = v === undefined || v === null ? '?' : `${Math.trunc(Number(v))}${suffix}`;
    parts.push(`${c('#D49761', l)}:${esc(t)}`);
    plain.push(`${l}:${t}`);
  }
  const inv = Math.trunc(Number(stats.invuln ?? stats.invulnerable_save ?? 0));
  const effInv = Math.trunc(Number(unit.flags?.effect_invuln ?? 0));
  if (effInv > 0 && (inv === 0 || effInv < inv)) {
    const src = String(unit.flags?.effect_invuln_source ?? '');
    parts.push(`${c('#D49761', 'Inv')}:${effInv}++ ${c('#888888', `(${esc(src !== '' ? src : 'effect')})`)}`);
    plain.push(`Inv:${effInv}++`);
  } else if (inv > 0) {
    parts.push(`${c('#D49761', 'Inv')}:${inv}++`);
    plain.push(`Inv:${inv}++`);
  }
  const models = (unit.models ?? []) as Dict[];
  let alive = 0;
  let wCur = 0;
  let wMax = 0;
  for (const m of models) {
    const w = Math.trunc(Number(m.wounds ?? 0));
    if (m.alive !== false) {
      alive++;
      wCur += Math.trunc(Number(m.current_wounds ?? w));
      wMax += w;
    }
  }
  const owner = Number(unit.owner ?? 0);
  const kws = ((meta.keywords ?? []) as unknown[]).map(String);
  const kwShort = kws.slice(0, 3).join(', ') + (kws.length > 3 ? '...' : '');
  const modelsLine = `Models: ${alive}/${models.length}  Wounds: ${wCur}/${wMax}`;
  let html = `<b>${c(owner === 1 ? '#6699CC' : '#CC6666', esc(name))}</b><br>${parts.join('  ')}<br>${c('#AAAAAA', esc(modelsLine))}`;
  const marks = statusMarkerLines(unit);
  if (marks.length) html += `<br>${marks.join('<br>')}`;
  if (kwShort !== '') html += `<br>${c('#888888', `<i>${esc(kwShort)}</i>`)}`;
  html += modelProfileHtml(unit, modelId, loadout);
  return { unitId, modelId, html, stats: plain.join('  '), models: modelsLine };
}

/** Main._position_token_hover: right of and a little above the cursor, kept on screen. */
export function hoverCardAt(cursor: { x: number; y: number }, size: { w: number; h: number }, view: { w: number; h: number }): { x: number; y: number } {
  let x = cursor.x + 16;
  let y = cursor.y - 10;
  if (x + size.w > view.w) x = cursor.x - size.w - 16;
  if (y + size.h > view.h) y = view.h - size.h - 4;
  return { x: Math.max(4, x), y: Math.max(4, y) };
}
