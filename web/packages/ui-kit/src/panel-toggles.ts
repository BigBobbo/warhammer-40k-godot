// Main._unhandled_input's panel keys (KeybindingManager, category "Panels & Overlays"), for the HUD:
//   toggle_stratagem_panel (S) / toggle_missions_panel (M) / toggle_army_panel (U): show / hide the pane (desktop) or
//     switch to its tab and back (phone: one pane at a time);
//   focus_log_note (C): the caret in the game log's note box (GameLogPanel.focus_note_input);
//   toggle_reserves_panel (P): ReservesPanel — both players' units in Reserves (ReservesData.collect / summary, the
//     deadline note); the web panel lists them (arrivals stay on the board's own Reserves buttons);
//   toggle_vp_timeline (V): Main._toggle_vp_timeline_panel (T-099) — the primary VP events of this session
//     (MissionManager.victory_points_scored -> _record_vp_timeline_entry: round, player, +points, reason) and totals.

import type { EngineContext, State } from '@w40k/engine/core';
import { setupQueries } from '@w40k/engine/phases/setup';
import { UnitStatus } from '@w40k/engine/state';
import type { HudTab } from './hud.ts';

import type { Dict } from './model.ts';
const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The panes the S / M / U keys toggle (Main._toggle_stratagem_panel / _toggle_secondary_mission_panel / _toggle_army_panel). */
export const PANEL_TOGGLE_KEYS: { readonly [action: string]: HudTab } = {
  toggle_stratagem_panel: 'stratagems',
  toggle_missions_panel: 'missions',
  toggle_army_panel: 'army',
};

// ── ReservesPanel (P) ─────────────────────────────────────────────────

/** ReservesData.DEADLINE_ROUND / EARLIEST_ARRIVAL_ROUND. */
export const RESERVES_DEADLINE_ROUND = 3;
export const RESERVES_EARLIEST_ROUND = 2;

export interface ReservesEntry {
  unitId: string;
  name: string;
  modelsAlive: number;
  points: number;
  reserveType: 'deep_strike' | 'strategic_reserves';
  /** "Deep Strike · 5 models · 250 pts" (ReservesPanel row Detail). */
  detail: string;
  /** ReservesData.type_hint. */
  hint: string;
  /** "Led by X · Carrying Y" (riders, passengers). */
  extras: string;
}

export interface ReservesColumn {
  player: number;
  /** "Player 1 — Adeptus Custodes  (YOU)" */
  header: string;
  /** "2 units · 470 pts · 8 models in Reserves" */
  totals: string;
  entries: ReservesEntry[];
}

export interface ReservesPanelView {
  /** The DeadlineNote line. */
  note: string;
  /** Final round (red note). */
  urgent: boolean;
  columns: ReservesColumn[];
}

const nameOf = (state: State, id: string): string => String((state.units as Dict)?.[id]?.meta?.name ?? id);
const alive = (u: Dict | undefined): number => ((u?.models ?? []) as Dict[]).filter((m) => m && m.alive !== false).length;
const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'}`;

/** ReservesData.format_points: 1270 -> "1,270". */
export function formatPoints(points: number): string {
  const s = String(Math.abs(Math.trunc(points))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return points < 0 ? `-${s}` : s;
}

/** ReservesData.resolve_reserve_type: the stored type, else Deep Strike when the unit has it, else Strategic Reserves. */
function reserveTypeOf(ctx: EngineContext, state: State, unitId: string, u: Dict): 'deep_strike' | 'strategic_reserves' {
  const raw = u.reserve_type;
  if (typeof raw === 'string' && raw !== '') return raw === 'deep_strike' ? 'deep_strike' : 'strategic_reserves';
  return setupQueries.unitHasDeepStrike(ctx, state, unitId) ? 'deep_strike' : 'strategic_reserves';
}

/** ReservesData.collect(player): the player's units in Reserves (attached characters folded in), points desc, then name. */
export function reservesEntries(ctx: EngineContext, state: State, player: number): ReservesEntry[] {
  const units = (state.units ?? {}) as Dict;
  const out: ReservesEntry[] = [];
  for (const id of Object.keys(units)) {
    const u = units[id] as Dict;
    if (!u || typeof u !== 'object' || Number(u.owner ?? 0) !== player || Number(u.status ?? -1) !== UnitStatus.IN_RESERVES) continue;
    if (u.attached_to != null && String(u.attached_to) !== '') continue;
    const type = reserveTypeOf(ctx, state, id, u);
    let points = Number(u.meta?.points ?? 0);
    let models = alive(u);
    const riders: string[] = [];
    for (const c of (u.attachment_data?.attached_characters ?? []) as unknown[]) {
      const cu = units[String(c)] as Dict | undefined;
      if (!cu) continue;
      riders.push(nameOf(state, String(c)));
      points += Number(cu.meta?.points ?? 0);
      models += alive(cu);
    }
    const passengers: string[] = [];
    for (const p of (u.transport_data?.embarked_units ?? []) as unknown[]) {
      const pu = units[String(p)] as Dict | undefined;
      if (!pu) continue;
      passengers.push(nameOf(state, String(p)));
      points += Number(pu.meta?.points ?? 0);
    }
    out.push({
      unitId: id,
      name: nameOf(state, id),
      modelsAlive: models,
      points,
      reserveType: type,
      detail: `${type === 'deep_strike' ? 'Deep Strike' : 'Strategic Reserves'} · ${plural(models, 'model')} · ${formatPoints(points)} pts`,
      hint: type === 'deep_strike' ? 'Arrives anywhere more than 9" horizontally from enemy models.' : 'Arrives wholly within 6" of a battlefield edge, outside enemy deployment zone.',
      extras: [...riders.map((r) => `Led by ${r}`), ...passengers.map((p) => `Carrying ${p}`)].join(' · '),
    });
  }
  // StableSort: points desc, then name
  return out.sort((a, b) => (a.points !== b.points ? b.points - a.points : a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** ReservesPanel.refresh: the deadline note and both players' columns. `viewer` marks "(YOU)" (0: nobody). */
export function reservesPanelView(ctx: EngineContext, state: State, viewer: number): ReservesPanelView {
  const round = Number(state.meta?.battle_round ?? 0);
  const columns: ReservesColumn[] = [1, 2].map((p) => {
    const entries = reservesEntries(ctx, state, p);
    const faction = String((state.factions as Dict | undefined)?.[String(p)]?.name ?? '');
    const pts = entries.reduce((a, e) => a + e.points, 0);
    const models = entries.reduce((a, e) => a + e.modelsAlive, 0);
    return {
      player: p,
      header: `Player ${p} — ${faction !== '' ? faction : 'Unknown'}${p === viewer ? '  (YOU)' : ''}`,
      totals: `${plural(entries.length, 'unit')} · ${formatPoints(pts)} pts · ${plural(models, 'model')} in Reserves`,
      entries,
    };
  });
  const any = columns.some((c) => c.entries.length > 0);
  let note: string;
  if (!any) note = 'Neither army has units in Reserves.';
  else if (round >= RESERVES_DEADLINE_ROUND) note = `Battle Round ${round} — anything still in Reserves when this round ends is DESTROYED.`;
  else if (round < RESERVES_EARLIEST_ROUND) note = `Reserves cannot arrive until Battle Round ${RESERVES_EARLIEST_ROUND}. All must be on the battlefield by the end of Round ${RESERVES_DEADLINE_ROUND}.`;
  else note = `All Reserves must arrive by the end of Battle Round ${RESERVES_DEADLINE_ROUND} or they are destroyed.`;
  return { note, urgent: any && round >= RESERVES_DEADLINE_ROUND, columns };
}

/** ReservesPanel's card: RESERVES, the deadline note, a column per player, Close (P). */
export function reservesPanelHtml(v: ReservesPanelView, closeKey = 'P'): string {
  const col = (c: ReservesColumn): string => `<div class="uk-res-col" data-uk-res-player="${c.player}"><div class="uk-res-head">${esc(c.header)}</div><div class="uk-tiny uk-muted">${esc(c.totals)}</div>`
    + (c.entries.length === 0
      ? '<div class="uk-tiny uk-muted" data-uk-res-empty>Nothing in Reserves — the whole army is on the battlefield.</div>'
      : c.entries.map((e) => `<div class="uk-res-row" data-uk-res-unit="${esc(e.unitId)}" data-uk-res-type="${e.reserveType}"><b>${esc(e.name)}</b><div class="uk-tiny uk-res-${e.reserveType === 'deep_strike' ? 'ds' : 'sr'}">${esc(e.detail)}</div><div class="uk-tiny uk-muted">${esc(e.hint)}</div>${e.extras !== '' ? `<div class="uk-tiny">${esc(e.extras)}</div>` : ''}</div>`).join(''))
    + '</div>';
  return `<div class="uk-overlay-panel uk-reserves-panel" data-uk-overlay="reserves" role="dialog" aria-label="Reserves"><div class="uk-res-title"><b>RESERVES</b><button type="button" class="uk-btn" data-uk-overlay-close="reserves">Close (${esc(closeKey)})</button></div>`
    + `<div class="uk-tiny${v.urgent ? ' uk-warn' : ''}" data-uk-res-note>${esc(v.note)}</div><div class="uk-res-cols">${v.columns.map(col).join('')}</div></div>`;
}

// ── VP Timeline (V) ───────────────────────────────────────────────────

/** Main._record_vp_timeline_entry. */
export interface VpTimelineEntry {
  round: number;
  player: number;
  points: number;
  reason: string;
}

/**
 * The timeline's entries from a room result's events: MissionManager.victory_points_scored (primary VP; the web engine
 * also reports secondary VP as victory_points_scored with reason 'secondary', which Godot's SecondaryMissionManager
 * signals separately and the timeline does not record). `round`: the battle round when the result arrived.
 */
export function vpTimelineEntriesFrom(events: readonly unknown[], round: number): VpTimelineEntry[] {
  const out: VpTimelineEntry[] = [];
  for (const e of events as Dict[]) {
    if (!e || e.type !== 'victory_points_scored' || e.reason === 'secondary' || e.missionId !== undefined) continue;
    out.push({ round, player: Number(e.player ?? 0), points: Number(e.points ?? 0), reason: String(e.reason ?? '') });
  }
  return out;
}

/** Main._toggle_vp_timeline_panel + _refresh_vp_timeline_panel: "VP Timeline", rows R / P / +n / reason, the totals. */
export function vpTimelinePanelHtml(entries: readonly VpTimelineEntry[], closeKey = 'V'): string {
  let p1 = 0;
  let p2 = 0;
  const rows = entries.map((e) => {
    if (e.player === 1) p1 += e.points;
    else p2 += e.points;
    return `<div class="uk-vpt-row" data-uk-vpt-player="${e.player}"><span>R${e.round}</span><span class="uk-vpt-p${e.player === 1 ? 1 : 2}">P${e.player}</span><span>+${e.points}</span><span>${esc(e.reason)}</span></div>`;
  });
  const body = entries.length === 0 ? '<div class="uk-muted" data-uk-vpt-empty>(no VP scored yet)</div>' : `${rows.join('')}<div class="uk-vpt-totals" data-uk-vpt-totals>Totals — P1: ${p1}   P2: ${p2}</div>`;
  return `<div class="uk-overlay-panel uk-vp-timeline" data-uk-overlay="vp_timeline" role="dialog" aria-label="VP Timeline"><div class="uk-res-title"><b>VP Timeline</b></div><div class="uk-vpt-list">${body}</div><div class="uk-tiny uk-muted">Press ${esc(closeKey)} to close</div></div>`;
}
