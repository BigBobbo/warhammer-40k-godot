// The in-game VP Timeline panel (Main.gd T-099: _record_vp_timeline_entry :15773, _toggle_vp_timeline_panel :15788,
// _refresh_vp_timeline_panel :15835). Godot keeps the history in Main's memory, one entry per
// MissionManager.victory_points_scored (Main._on_score_changed :11929 — the primary mission's VP; the secondaries'
// SecondaryMissionManager signal only refreshes the score display, so they are not on the timeline), capped at 200.
// The web rebuilds the same list from the session's step events: the engine's 'victory_points_scored' events without
// a missionId (the secondaries' carry one).
//
// The panel: "VP Timeline", one row per entry "R<round>  P<player>  +<points>  <reason>" (P1 blue, P2 red), then a gold
// rule and "Totals — P1: a   P2: b"; "(no VP scored yet)" when empty; "Press V to close" at the bottom.
import { esc } from './model.ts';

export interface VpTimelineEntry {
  round: number;
  player: number;
  points: number;
  reason: string;
}

/** Godot's cap: the last 200 entries (Main._record_vp_timeline_entry). */
export const VP_TIMELINE_CAP = 200;

/**
 * The timeline from the game's steps, oldest first: each step's battle round (Godot reads GameState.get_battle_round()
 * when the signal fires: the round the step was played in) and its events.
 */
export function vpTimelineFromSteps(steps: ReadonlyArray<{ round: number; events?: ReadonlyArray<{ [k: string]: unknown }> }>): VpTimelineEntry[] {
  const out: VpTimelineEntry[] = [];
  for (const s of steps) {
    for (const e of s.events ?? []) {
      if (e?.type !== 'victory_points_scored' || e.missionId !== undefined) continue;
      out.push({ round: Number(s.round ?? 0), player: Number(e.player ?? 0), points: Math.trunc(Number(e.points ?? 0)), reason: String(e.reason ?? '') });
    }
  }
  return out.length > VP_TIMELINE_CAP ? out.slice(-VP_TIMELINE_CAP) : out;
}

/** The panel's body (_refresh_vp_timeline_panel) and frame (_toggle_vp_timeline_panel). */
export function vpTimelinePanelHtml(entries: readonly VpTimelineEntry[], closeHint = 'Press V to close'): string {
  let body: string;
  if (entries.length === 0) body = '<div class="uk-vpt-empty">(no VP scored yet)</div>';
  else {
    let p1 = 0;
    let p2 = 0;
    const rows = entries
      .map((e) => {
        if (e.player === 1) p1 += e.points;
        else p2 += e.points;
        return `<li class="uk-vpt-row" data-uk-vpt-player="${e.player}"><span class="uk-vpt-round">R${e.round}</span><span class="uk-vpt-p uk-vpt-p${e.player === 1 ? 1 : 2}">P${e.player}</span><span class="uk-vpt-pts">+${e.points}</span><span class="uk-vpt-reason">${esc(e.reason)}</span></li>`;
      })
      .join('');
    body = `<ol class="uk-vpt-list">${rows}</ol><div class="uk-vpt-sep"></div><div class="uk-vpt-totals" data-uk-vpt-totals>Totals — P1: ${p1}   P2: ${p2}</div>`;
  }
  return `<div class="uk-vpt-title">VP Timeline</div><div class="uk-vpt-sep"></div><div class="uk-vpt-scroll">${body}</div><button type="button" class="uk-vpt-hint" data-uk-vpt-close>${esc(closeHint)}</button>`;
}
