// The shooting-phase hover forecast (Godot HoverForecast.gd, T05; ShootingController._set_hover_target): while a
// shooter is selected and the cursor rests on one of its eligible enemy units, a card beside the cursor says what
// one of its weapons is expected to do to that unit. The numbers are the engine's hoverForecast
// (@w40k/engine/preview/shooting: ShootingController._forecast_for over RulesEngine.preview_attack); this module
// only formats them and places the card, as HoverForecast.show_forecast / _reposition do.
//
//   Twin adrathic destructor → Kommandos          weapon → target
//   A 1   BS 3+   S 6 vs T 5   AP -2   D 3         the profile it rolls with
//   [shield] Benefit of cover: BS 2+ → 3+          only when cover applies
//   Hit 3+ · Wound 3+ · Save none                  the dice it needs
//   1 att → 0.7 hit → 0.6 wnd → 0.6 unsaved        the expected chain
//   ≈ 1.8 damage (≈ 1.8 models)                    the expected result
//   Twin-Linked · Best of 3 weapons, all ≈ 4.0      modifiers / other weapons
import type { HoverForecast } from '@w40k/engine/preview/shooting';

const MUTED = '#9A9486';
const LABEL = '#B8AE97';
/** WhiteDwarfTheme.WH_GOLD / WH_PARCHMENT */
const GOLD = '#D49761';
const PARCHMENT = '#EBE1C7';
/** UIConstants.MARGINAL_YELLOW */
const YELLOW = '#F2D926';
/** HoverForecast.CURSOR_GAP / EDGE_MARGIN */
export const CURSOR_GAP = { x: 18, y: 14 };
export const EDGE_MARGIN = 6;

const esc = (s: unknown): string => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** UIConstants.player_slot_color: teal for player 1, magenta for player 2. */
export function slotColor(owner: number): string {
  return owner === 1 ? '#00B3B3' : '#E633B3';
}

/** HoverForecast._num: a whole number without decimals, else one decimal. */
export function num(x: number): string {
  return Math.abs(x - Math.round(x)) < 0.05 ? String(Math.round(x)) : x.toFixed(1);
}

/** HoverForecast._ap_text: AP -2 prints "-2", AP 0 prints "0". */
export function apText(ap: number): string {
  return ap === 0 ? '0' : `-${Math.abs(Math.trunc(ap))}`;
}

const stat = (label: string, value: string): string => `<span style="color:${LABEL}">${label}</span> <b>${value}</b>`;

/** HoverForecast._ShieldIcon: a small filled shield in the cover row's colour. */
function shieldIcon(): string {
  const w = 15;
  const h = 18;
  const pts = [[1, 2.5], [w * 0.5, 0.5], [w - 1, 2.5], [w - 1, h * 0.55], [w * 0.5, h - 0.5], [1, h * 0.55]].map((p) => p.join(',')).join(' ');
  return `<svg class="cover-icon" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="flex:none"><polygon points="${pts}" fill="${YELLOW}" stroke="rgba(0,0,0,0.85)" stroke-width="1.5"/><line x1="${w * 0.5}" y1="4" x2="${w * 0.5}" y2="${h - 4}" stroke="rgba(0,0,0,0.45)" stroke-width="1.5"/></svg>`;
}

/** HoverForecast.show_forecast: the card's rows for one forecast (HTML; the host places it). */
export function hoverForecastHtml(fc: HoverForecast): string {
  const rows: string[] = [];
  rows.push(`<div class="hf-title" style="font-size:16px"><b>${esc(fc.weapon_name)}</b> <span style="color:${MUTED}">→</span> <b style="color:${slotColor(fc.target_owner)}">${esc(fc.target_name)}</b></div>`);
  rows.push(`<div class="hf-rule" style="height:1px;background:rgba(212,151,97,0.4)"></div>`);
  let bs = fc.is_torrent ? 'Auto' : `${fc.bs}+`;
  if (fc.in_cover && !fc.is_torrent) bs = `<span style="color:${YELLOW}">${bs}</span>`;
  rows.push(`<div class="hf-stats">${[stat('A', num(fc.attacks)), stat('BS', bs), `${stat('S', String(fc.s))} <span style="color:${LABEL}">vs</span> ${stat('T', String(fc.t))}`, stat('AP', apText(fc.ap)), stat('D', esc(fc.damage_raw))].join('&nbsp;&nbsp; ')}</div>`);
  if (fc.in_cover && !fc.is_torrent) {
    const plain = fc.bs_no_cover || fc.bs - 1;
    const frac = Number.isFinite(fc.cover_fraction) ? fc.cover_fraction : 1;
    const who = frac >= 0.999 ? '' : ` (from ${Math.round(frac * 100)}% of the firing models)`;
    rows.push(`<div class="hf-cover" style="display:flex;gap:6px;align-items:center;color:${YELLOW}">${shieldIcon()}<span>Benefit of cover${who}: BS ${plain}+ → ${plain + (fc.cover_bs_delta || 1)}+</span></div>`);
  }
  let save = 'none';
  if (fc.best_save <= 6) {
    save = `${fc.best_save}+`;
    if (fc.invuln > 0 && fc.invuln === fc.best_save && fc.invuln < fc.modified_save) save += ' inv';
  }
  rows.push(`<div class="hf-rolls"><span style="color:${LABEL}">Hit</span> <b>${esc(fc.hit_display || '?')}</b>  ·  <span style="color:${LABEL}">Wound</span> <b>${esc(fc.wound_display || '?')}</b>  ·  <span style="color:${LABEL}">Save</span> <b>${save}</b></div>`);
  rows.push(`<div class="hf-chain" style="color:${MUTED}">${num(fc.attacks)} att → ${fc.expected_hits.toFixed(1)} hit → ${fc.expected_wounds.toFixed(1)} wnd → ${fc.expected_unsaved.toFixed(1)} unsaved</div>`);
  rows.push(`<div class="hf-result" style="font-size:18px">≈ <b style="color:${GOLD}" data-damage="${fc.expected_damage.toFixed(2)}">${fc.expected_damage.toFixed(1)} damage</b>  <span style="color:${MUTED}">(≈ ${fc.expected_models_killed.toFixed(1)} models)</span></div>`);
  const foot: string[] = [];
  const tags = fc.active_tags.filter((t) => !String(t).startsWith('Cover')).map(esc);
  if (tags.length) foot.push(`<div style="color:#8FA8C8">${tags.join('  ·  ')}</div>`);
  if (fc.weapons_in_range > 1) {
    const which = fc.weapon_choice === 'selected' ? 'Selected weapon' : `Best of ${fc.weapons_in_range} weapons`;
    foot.push(`<div style="color:${MUTED}">${which}  ·  all ${fc.weapons_in_range} weapons ≈ ${fc.all_weapons_damage.toFixed(1)} damage</div>`);
  }
  if (foot.length) rows.push(`<div class="hf-footer" style="font-size:14px">${foot.join('')}</div>`);
  return rows.join('');
}

/** The card's own style (HoverForecast._build: a dark panel, a gold 1 px border, radius 4, 10 / 7 px margins). */
export const HOVER_FORECAST_STYLE = `position:fixed;z-index:1000;pointer-events:none;background:rgba(15,13,10,0.96);border:1px solid rgba(212,151,97,0.75);border-radius:4px;padding:7px 10px;color:${PARCHMENT};font:15px/1.35 sans-serif;white-space:pre;display:flex;flex-direction:column;gap:3px;max-width:calc(100vw - 12px)`;

/**
 * HoverForecast._reposition: above-right of the cursor; if that leaves the viewport, the first other corner that
 * fits (above-left, below-left, below-right); failing all, the first clamped on screen.
 */
export function placeCard(anchor: { x: number; y: number }, size: { w: number; h: number }, vp: { w: number; h: number }): { x: number; y: number } {
  const a = anchor;
  const cands = [
    { x: a.x + CURSOR_GAP.x, y: a.y - CURSOR_GAP.y - size.h },
    { x: a.x - CURSOR_GAP.x - size.w, y: a.y - CURSOR_GAP.y - size.h },
    { x: a.x - CURSOR_GAP.x - size.w, y: a.y + CURSOR_GAP.y + 8 },
    { x: a.x + CURSOR_GAP.x, y: a.y + CURSOR_GAP.y + 8 },
  ];
  const fits = (c: { x: number; y: number }): boolean => c.x >= EDGE_MARGIN && c.y >= EDGE_MARGIN && c.x + size.w <= vp.w - EDGE_MARGIN && c.y + size.h <= vp.h - EDGE_MARGIN;
  const ok = cands.find(fits);
  if (ok) return ok;
  const c0 = cands[0];
  return {
    x: Math.min(Math.max(c0.x, EDGE_MARGIN), Math.max(EDGE_MARGIN, vp.w - EDGE_MARGIN - size.w)),
    y: Math.min(Math.max(c0.y, EDGE_MARGIN), Math.max(EDGE_MARGIN, vp.h - EDGE_MARGIN - size.h)),
  };
}
