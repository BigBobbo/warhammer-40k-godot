// The always-on Reserves badge in the top bar (Godot's ReservesBadge.gd, tier 1 of the reserves UI; Main._setup_reserves_ui)
// and the shared model it reads (ReservesData.gd: collect / summary / format_points / viewing_player). Both players'
// reserves: "RESERVES  You 2·315  P2 1·120  R2+" (count · points, the viewer as "You"), then the arrival deadline:
// "R2+" before round 2, "by R3", "!! LAST ROUND" from round 3. Hidden when neither player has a unit in Reserves.
// The tooltip carries Godot's full breakdown. (Tiers 2 and 3, the off-board tray and the Reserves panel, are not ported.)
import type { EngineContext } from '@w40k/engine/core';
import { setupQueries } from '@w40k/engine/phases/setup';
import { UnitStatus } from '@w40k/engine/state';
import type { Dict, State } from './model.ts';
import { esc, unitLabel } from './model.ts';

/** ReservesData.DEADLINE_ROUND: a unit still in Reserves at the end of battle round 3 is destroyed. */
export const RESERVES_DEADLINE_ROUND = 3;
/** ReservesData.EARLIEST_ARRIVAL_ROUND. */
export const RESERVES_EARLIEST_ARRIVAL_ROUND = 2;

export interface ReserveEntry {
  unitId: string;
  name: string;
  modelsAlive: number;
  points: number;
  reserveType: string;
  typeShort: 'DS' | 'SR';
}

const alive = (u: Dict): number => ((u.models ?? []) as Dict[]).filter((m) => m !== null && typeof m === 'object' && m.alive !== false).length;

/** ReservesData.resolve_reserve_type: the unit's reserve_type, else Deep Strike if it has it, else Strategic Reserves. */
export function resolveReserveType(ctx: EngineContext, state: State, unitId: string): string {
  const raw = state.units?.[unitId]?.reserve_type;
  if (typeof raw === 'string' && raw !== '') return raw;
  return setupQueries.unitHasDeepStrike(ctx, state as never, unitId) ? 'deep_strike' : 'strategic_reserves';
}

/** ReservesData.collect: the player's units in Reserves (attached characters and passengers folded in), points desc then name. */
export function collectReserves(ctx: EngineContext, state: State, player: number): ReserveEntry[] {
  const out: ReserveEntry[] = [];
  for (const [id, u] of Object.entries((state.units ?? {}) as Dict)) {
    if (u === null || typeof u !== 'object') continue;
    if (Number(u.owner ?? 0) !== player || Number(u.status ?? -1) !== UnitStatus.IN_RESERVES) continue;
    if (u.attached_to != null && String(u.attached_to) !== '') continue;
    let points = Number(u.meta?.points ?? 0) || 0;
    let models = alive(u);
    for (const cid of ((u.attachment_data?.attached_characters ?? []) as unknown[]).map(String)) {
      const c = state.units?.[cid];
      if (!c) continue;
      points += Number(c.meta?.points ?? 0) || 0;
      models += alive(c);
    }
    for (const pid of ((u.transport_data?.embarked_units ?? []) as unknown[]).map(String)) {
      const p = state.units?.[pid];
      if (p) points += Number(p.meta?.points ?? 0) || 0;
    }
    const reserveType = resolveReserveType(ctx, state, id);
    out.push({ unitId: id, name: unitLabel(state, id), modelsAlive: models, points, reserveType, typeShort: reserveType === 'deep_strike' ? 'DS' : 'SR' });
  }
  // StableSort: points desc, then name
  return out.map((e, i) => ({ e, i })).sort((a, b) => (a.e.points !== b.e.points ? b.e.points - a.e.points : a.e.name < b.e.name ? -1 : a.e.name > b.e.name ? 1 : a.i - b.i)).map((x) => x.e);
}

/** ReservesData.format_points: 1270 -> "1,270". */
export function formatPoints(points: number): string {
  const s = String(Math.abs(Math.trunc(points))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return points < 0 ? `-${s}` : s;
}

export interface ReservesBadgeView {
  /** Hidden (Godot: visible = false) when neither player has anything in Reserves. */
  shown: boolean;
  /** "You 2·315" / "P2 1·120" (empty for a player with none). */
  segments: { 1: string; 2: string };
  deadline: string;
  /** The deadline's tone: 'last' (red) from round 3. */
  deadlineTone: 'normal' | 'last';
  tooltip: string;
  /** ReservesBadge.get_summary_text: the visible labels joined by two spaces. */
  summary: string;
}

/**
 * ReservesBadge.refresh. `viewer`: ReservesData.viewing_player (the local seat online, else the active player) — the
 * caller passes it.
 */
export function reservesBadgeView(ctx: EngineContext, state: State, viewer: number): ReservesBadgeView {
  const entries = { 1: collectReserves(ctx, state, 1), 2: collectReserves(ctx, state, 2) };
  const pts = (p: 1 | 2): number => entries[p].reduce((s, e) => s + e.points, 0);
  const round = Number(state.meta?.battle_round ?? 0);
  const segment = (p: 1 | 2): string => (entries[p].length === 0 ? '' : `${p === viewer ? 'You' : `P${p}`} ${entries[p].length}·${formatPoints(pts(p))}`);
  const shown = entries[1].length > 0 || entries[2].length > 0;
  const deadline = round < RESERVES_EARLIEST_ARRIVAL_ROUND ? `R${RESERVES_EARLIEST_ARRIVAL_ROUND}+` : round >= RESERVES_DEADLINE_ROUND ? '!! LAST ROUND' : `by R${RESERVES_DEADLINE_ROUND}`;
  const lines: string[] = ['Units still in Reserves:'];
  for (const p of [1, 2] as const) {
    if (entries[p].length === 0) continue;
    const faction = String(state.factions?.[String(p)]?.name ?? `Player ${p}`);
    lines.push('', `Player ${p} — ${faction} (${formatPoints(pts(p))} pts)`);
    for (const e of entries[p]) lines.push(`  • [${e.typeShort}] ${e.name} (${e.modelsAlive} models, ${formatPoints(e.points)} pts)`);
  }
  lines.push('', `Anything still in Reserves at the end of Battle Round ${RESERVES_DEADLINE_ROUND} is destroyed.`);
  const segments = { 1: segment(1), 2: segment(2) };
  return {
    shown,
    segments,
    deadline,
    deadlineTone: round >= RESERVES_DEADLINE_ROUND ? 'last' : 'normal',
    tooltip: lines.join('\n'),
    summary: shown ? [segments[1], segments[2], deadline].filter((x) => x !== '').join('  ') : '',
  };
}

/** The badge's markup (ReservesBadge: gold "RESERVES", the players' segments in their colours, the deadline). */
export function reservesBadgeHtml(v: ReservesBadgeView): string {
  if (!v.shown) return '';
  const seg = (p: 1 | 2): string => (v.segments[p] === '' ? '' : `<span class="uk-res-p uk-res-p${p}" data-uk-res-player="${p}">${esc(v.segments[p])}</span>`);
  return `<div class="uk-reserves-badge" data-uk-reserves title="${esc(v.tooltip)}"><span class="uk-res-title">RESERVES</span>${seg(1)}${seg(2)}<span class="uk-res-deadline${v.deadlineTone === 'last' ? ' uk-res-last' : ''}">${esc(v.deadline)}</span></div>`;
}
