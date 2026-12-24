// Secondaries + score panel (Godot: the secondary-mission panel and the VP
// header): per player the VP summary (MissionManager.get_vp_summary), the mode
// (tactical / fixed), the active missions with what each scored this game and
// whether it waits for an interaction, and the deck / discard counts
// (SecondaryMissionManager queries).

import { getActiveMissions, getDeckSize, getDiscardSize, getMode } from '@w40k/engine/missions/secondary';
import { getVpSummary } from '@w40k/engine/missions/primary';
import { esc, mountPanel } from './model.ts';
import { missionProgressByMission } from './mission-progress.ts';
import type { MissionProgressView } from './mission-progress.ts';
import type { Panel, UiEvents, UiModel } from './model.ts';

export interface MissionRow {
  id: string;
  name: string;
  category: string;
  vp: number;
  vpThisTurn: number;
  achieved: boolean;
  pending: string;
  when: string;
  /** Live progress (SecondaryMissionManager.evaluate_mission_progress): best VP available now and the condition rows. */
  progress?: MissionProgressView;
}

export interface SecondaryPlayerView {
  player: number;
  mine: boolean;
  vp: { total: number; primary: number; secondary: number };
  mode: string;
  deck: number;
  discard: number;
  active: MissionRow[];
}

export interface SecondariesView {
  round: number;
  players: SecondaryPlayerView[];
}

export function secondariesView(model: UiModel): SecondariesView {
  const s = model.state;
  const vps = getVpSummary(s);
  const players = [1, 2].map((p): SecondaryPlayerView => {
    const line = p === 1 ? vps.player1 : vps.player2;
    const prog = missionProgressByMission(s, p);
    return {
      player: p,
      mine: p === model.viewer,
      vp: { total: Number(line.total ?? 0), primary: Number(line.primary ?? 0), secondary: Number(line.secondary ?? 0) },
      mode: getMode(s, p),
      deck: getDeckSize(s, p),
      discard: getDiscardSize(s, p),
      active: getActiveMissions(s, p).map((m) => ({
        id: String(m.id ?? ''),
        name: String(m.name ?? m.id ?? ''),
        category: String(m.category ?? ''),
        vp: Number(m.vp_scored ?? 0),
        vpThisTurn: Number(m.vp_scored_this_turn ?? 0),
        achieved: m.achieved === true,
        pending: m.pending_interaction === true ? String(m.interaction_type ?? 'interaction') : '',
        when: String((m.scoring as { when?: unknown } | undefined)?.when ?? ''),
        progress: prog.get(String(m.id ?? '')),
      })),
    };
  });
  // The viewer first.
  players.sort((a, b) => Number(b.mine) - Number(a.mine));
  return { round: Number(s.meta?.battle_round ?? 0), players };
}

const WHEN: { [k: string]: string } = { end_of_your_turn: 'end of your turn', end_of_either_turn: 'end of either turn', end_of_opponent_turn: "end of opponent's turn", while_active: 'while active' };

/** SecondaryMissionPanel._build_mission_card's condition rows: "+" met (green) / "-" unmet, "<vp>VP  <text>". */
function progressRows(p: MissionProgressView | undefined): string {
  if (p === undefined || p.conditions.length === 0) return '';
  return `<ul class="uk-mission-conds">${p.conditions.map((c) => `<li class="${c.met ? 'uk-met' : 'uk-unmet'}" data-uk-met="${c.met}"><span class="uk-cond-mark">${c.met ? '+' : '-'}</span>${c.vp}VP  ${esc(c.text)}</li>`).join('')}</ul>`;
}

export function secondariesHtml(v: SecondariesView): string {
  const cards = v.players
    .map(
      (p) => `<section class="uk-sec-player uk-p${p.player}${p.mine ? ' uk-mine' : ''}" data-uk-player="${p.player}">
<header class="uk-sec-head"><span class="uk-sec-name">Player ${p.player}${p.mine ? ' (you)' : ''}</span><span class="uk-vp" data-uk-vp="${p.vp.total}">${p.vp.total} VP</span></header>
<div class="uk-tiny uk-muted">Primary ${p.vp.primary} · Secondary ${p.vp.secondary} · ${esc(p.mode)} · deck ${p.deck} · discard ${p.discard}</div>
<ul class="uk-missions">${
        p.active.length
          ? p.active
              .map(
                (m) => `<li class="uk-mission${m.achieved ? ' uk-achieved' : ''}${m.pending ? ' uk-pending' : ''}${(m.progress?.best ?? 0) > 0 ? ' uk-vp-now' : ''}" data-uk-mission="${esc(m.id)}"><div><b>${esc(m.name)}</b>${(m.progress?.best ?? 0) > 0 ? ` <span class="uk-vp-badge" data-uk-best="${m.progress!.best}">+${m.progress!.best}VP</span>` : ''} <span class="uk-muted uk-tiny">${esc(m.category)}</span></div>${progressRows(m.progress)}<div class="uk-tiny">${m.vp} VP scored${m.vpThisTurn ? ` (+${m.vpThisTurn} this turn)` : ''}${m.when ? ` · scores ${esc(WHEN[m.when] ?? m.when.replace(/_/g, ' '))}` : ''}${m.pending ? ` · <span class="uk-chip uk-bad">needs ${esc(m.pending.replace(/_/g, ' '))}</span>` : ''}</div></li>`,
              )
              .join('')
          : '<li class="uk-empty">No active missions</li>'
      }</ul></section>`,
    )
    .join('');
  return `<h3 class="uk-h">Secondaries <span class="uk-muted uk-tiny">Round ${v.round}</span></h3>${cards}`;
}

export function mountSecondaries(host: HTMLElement, model: UiModel, events: UiEvents = {}): Panel {
  return mountPanel(host, 'uk-secondaries', secondariesView, (v) => ({ html: secondariesHtml(v), actions: [] }), model, events);
}
