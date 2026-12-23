// Game over (session Z3b, for Y5): GameOverDialog.gd's content from the engine
// state — the winner banner (VICTORY! / DEFEAT for the local seat of a networked
// game, "<faction> Wins!" otherwise, DRAW), the reason line (_get_reason_text),
// FINAL SCORE per player from MissionManager.get_vp_summary, "Battle Rounds: N / 5",
// and the VP Progression chart from MissionManager.get_vp_timeline (cumulative VP
// per recorded round from "Start" = 0; y axis to the next multiple of 10, at least
// 10; 5 grid steps; lines in the legend's player colours — Godot's own line colours did not match
// its legend, see ui-kit.css). The AI Performance Analysis section is the AI owner's (not here).
//
//   mountGameOver(host, state, { reason: 'rounds_complete', localPlayer: 0 }, { onReturnToMenu })
//
// Main.gd:12517-12560: the scoring phase's end gives reason "rounds_complete";
// networked endings pass theirs (turn_timeout, disconnect, surrender, tabled).
// localPlayer is NetworkManager.get_local_player() in a networked game, else 0.

import { getVpSummary, getVpTimeline } from '@w40k/engine/missions/primary';
import { esc } from './model.ts';
import type { Dict, State } from './model.ts';

export interface GameOverOptions {
  reason?: string;
  /** The local seat of a networked game (0 = hot-seat / vs AI). */
  localPlayer?: number;
}

export interface VpTimelineView {
  p1: number[];
  p2: number[];
  /** "Start", "R1", … */
  labels: string[];
  maxVp: number;
  /** The y-axis gridline values (0 … maxVp in 5 steps). */
  ticks: number[];
}

export interface GameOverView {
  winner: number;
  banner: string;
  /** 'victory' | 'defeat' | 'p1' | 'p2' | 'draw' (the banner colour). */
  tone: string;
  reason: string;
  finalScore: string[];
  rounds: string;
  timeline: VpTimelineView | null;
}

/** GameState.get_faction_name. */
export function factionName(state: State, player: number): string {
  const f = (state.factions ?? {})[String(player)] as Dict | undefined;
  return f !== undefined ? String(f.name ?? `Player ${player}`) : `Player ${player}`;
}

/** GameOverDialog._get_reason_text. */
export function gameOverReasonText(reason: string, winner: number): string {
  switch (reason) {
    case 'turn_timeout':
      return `Player ${3 - winner} ran out of time`;
    case 'disconnect':
      return 'Opponent disconnected';
    case 'surrender':
      return `Player ${3 - winner} surrendered`;
    case 'tabled':
      return `Player ${3 - winner} has no models remaining`;
    case 'rounds_complete':
      return 'All 5 battle rounds completed';
    default:
      return reason !== '' ? reason : 'Game concluded';
  }
}

/** GameOverDialog._build_vp_timeline_chart's data (null when the timeline is empty: the chart is skipped). */
export function vpTimelineView(state: State): VpTimelineView | null {
  const t = getVpTimeline(state as never) as Dict;
  const rounds = Object.keys(t).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (rounds.length === 0) return null;
  const p1 = [0, ...rounds.map((r) => Number(t[String(r)]?.['1']?.total ?? 0))];
  const p2 = [0, ...rounds.map((r) => Number(t[String(r)]?.['2']?.total ?? 0))];
  let maxVp = Math.max(10, ...p1, ...p2);
  maxVp = Math.max(10, Math.ceil(maxVp / 10) * 10);
  const step = Math.trunc(maxVp / 5);
  return { p1, p2, labels: ['Start', ...rounds.map((r) => `R${r}`)], maxVp, ticks: [0, 1, 2, 3, 4, 5].map((i) => i * step) };
}

export function gameOverView(state: State, opts: GameOverOptions = {}): GameOverView {
  const winner = Number(state.meta?.winner ?? 0);
  const local = Number(opts.localPlayer ?? 0);
  let banner: string;
  let tone: string;
  if (local > 0) {
    banner = winner === local ? 'VICTORY!' : 'DEFEAT';
    tone = winner === local ? 'victory' : 'defeat';
  } else if (winner > 0) {
    const f = factionName(state, winner);
    banner = f !== '' ? `${f} Wins!` : `Player ${winner} Wins!`;
    tone = `p${winner}`;
  } else {
    banner = 'DRAW';
    tone = 'draw';
  }
  const vp = getVpSummary(state as never) as Dict;
  const line = (p: number): string => {
    const s = (vp[`player${p}`] ?? {}) as Dict;
    const f = factionName(state, p);
    return `${f !== '' ? f : `Player ${p}`}: ${Math.trunc(Number(s.total ?? 0))} VP  (Primary ${Math.trunc(Number(s.primary ?? 0))} + Secondary ${Math.trunc(Number(s.secondary ?? 0))})`;
  };
  return {
    winner,
    banner,
    tone,
    reason: gameOverReasonText(String(opts.reason ?? ''), winner),
    finalScore: [line(1), line(2)],
    rounds: `Battle Rounds: ${Math.min(Number(state.meta?.battle_round ?? 0), 5)} / 5`,
    timeline: vpTimelineView(state),
  };
}

/** The VP Progression chart (VPTimelineChart._draw) as SVG: gridlines + y labels, x labels, a polyline and dots per player. */
export function vpTimelineSvg(t: VpTimelineView, width = 480, height = 140): string {
  const L = 35;
  const R = 15;
  const T = 10;
  const B = 20;
  const w = width - L - R;
  const h = height - T - B;
  const oy = T + h;
  const n = t.p1.length;
  const x = (i: number): number => L + (n > 1 ? (i / (n - 1)) * w : 0);
  const y = (v: number): number => oy - (v / t.maxVp) * h;
  const grid = t.ticks.map((v) => `<line class="uk-vp-grid" x1="${L}" y1="${y(v)}" x2="${L + w}" y2="${y(v)}"/><text class="uk-vp-lbl" x="${L - 4}" y="${y(v) + 3.5}" text-anchor="end">${v}</text>`).join('');
  const xl = t.labels.map((s, i) => `<text class="uk-vp-lbl" x="${x(i)}" y="${oy + 14}" text-anchor="middle">${esc(s)}</text>`).join('');
  const series = (data: number[], cls: string): string =>
    `<polyline class="${cls}" fill="none" points="${data.map((v, i) => `${x(i)},${y(v)}`).join(' ')}"/>` + data.map((v, i) => `<circle class="${cls}" cx="${x(i)}" cy="${y(v)}" r="3.5" data-vp="${v}"/>`).join('');
  return (
    `<svg class="uk-vp-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="VP Progression">` +
    `${grid}<line class="uk-vp-axis" x1="${L}" y1="${oy}" x2="${L + w}" y2="${oy}"/><line class="uk-vp-axis" x1="${L}" y1="${T}" x2="${L}" y2="${oy}"/>${xl}` +
    `${series(t.p1, 'uk-vp-p1')}${series(t.p2, 'uk-vp-p2')}</svg>`
  );
}

export function gameOverHtml(v: GameOverView): string {
  const chart = v.timeline === null
    ? ''
    : `<hr class="uk-go-sep"><div class="uk-go-sub">VP Progression</div>${vpTimelineSvg(v.timeline)}<div class="uk-go-legend"><span class="uk-vp-p1">— Player 1</span><span class="uk-vp-p2">— Player 2</span></div>`;
  return (
    `<div class="uk-go-title">Game Over</div>` +
    `<div class="uk-go-banner uk-go-${esc(v.tone)}">${esc(v.banner)}</div>` +
    `<div class="uk-go-reason">${esc(v.reason)}</div><hr class="uk-go-sep">` +
    `<div class="uk-go-head">FINAL SCORE</div>` +
    v.finalScore.map((s, i) => `<div class="uk-go-score uk-go-p${i + 1}">${esc(s)}</div>`).join('') +
    `<hr class="uk-go-sep"><div class="uk-go-rounds">${esc(v.rounds)}</div>${chart}` +
    `<div class="uk-go-foot"><button type="button" class="uk-btn uk-primary" data-uk-go-menu>Return to Menu</button></div>`
  );
}

export interface GameOver {
  el: HTMLElement;
  view: GameOverView;
  destroy(): void;
}

/** Mount the dialog under `host`; "Return to Menu" calls onReturnToMenu (GameOverDialog.return_to_menu_requested). */
export function mountGameOver(host: HTMLElement, state: State, opts: GameOverOptions = {}, events: { onReturnToMenu?: () => void } = {}): GameOver {
  const el = host.ownerDocument.createElement('section');
  el.className = 'uk-panel uk-game-over';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Game Over');
  const view = gameOverView(state, opts);
  el.innerHTML = gameOverHtml(view);
  const onClick = (e: Event): void => {
    if ((e.target as HTMLElement | null)?.closest?.('[data-uk-go-menu]')) events.onReturnToMenu?.();
  };
  el.addEventListener('click', onClick);
  host.appendChild(el);
  return {
    el,
    view,
    destroy() {
      el.removeEventListener('click', onClick);
      el.remove();
    },
  };
}
