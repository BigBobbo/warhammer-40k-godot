// Score / VP HUD (plan Phase 5.5): a pure view model of the game score from the
// engine State, and its HTML. Interim until @w40k/ui-kit's panels (Y5) are on
// the integration branch; the board demo shows it above its control panel.

import { esc } from './svg.ts';
import { PHASE_NAMES } from './bundle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
type Dict = { [key: string]: any };

export interface PlayerScore {
  player: number;
  vp: number;
  primaryVp: number;
  secondaryVp: number;
  cp: number;
  disposition: string;
  primary: string;
  /** Active secondary missions: name + VP scored. */
  secondaries: Array<{ name: string; vp: number }>;
  /** Objectives this player controls now. */
  objectives: number;
}

export interface ScoreView {
  round: number;
  phase: string;
  activePlayer: number;
  players: [PlayerScore, PlayerScore];
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0);

/** The score of the game: VP (primary / secondary), CP, primary card, active secondaries, objectives held. */
export function scoreView(state: Dict): ScoreView {
  const mm = state.mission_manager ?? {};
  const ctl: Dict = mm.objective_control_state ?? {};
  const one = (p: number): PlayerScore => {
    const pl = state.players?.[String(p)] ?? {};
    const card = mm.player_primary_missions?.[String(p)] ?? {};
    const active = (state.secondary_missions?.player_state?.[String(p)]?.active ?? []) as Dict[];
    return {
      player: p,
      vp: num(pl.vp),
      primaryVp: num(pl.primary_vp),
      secondaryVp: num(pl.secondary_vp),
      cp: num(pl.cp),
      disposition: String(mm.player_dispositions?.[String(p)] ?? state.meta?.dispositions_11e?.[String(p)] ?? ''),
      primary: String(card.name ?? ''),
      secondaries: active.map((m) => ({ name: String(m.name ?? m.id ?? ''), vp: num(m.vp_scored) })),
      objectives: Object.values(ctl).filter((c) => num(c) === p).length,
    };
  };
  return { round: num(state.meta?.battle_round), phase: PHASE_NAMES[num(state.meta?.phase)] ?? String(state.meta?.phase ?? ''), activePlayer: num(state.meta?.active_player), players: [one(1), one(2)] };
}

/** The HUD markup (data-* hooks for tests). */
export function scoreHtml(v: ScoreView): string {
  const p = (s: PlayerScore) =>
    `<div class="hud-player p${s.player}${s.player === v.activePlayer ? ' active' : ''}" data-player="${s.player}" data-vp="${s.vp}" data-cp="${s.cp}" data-objectives="${s.objectives}">` +
    `<div class="hud-vp"><b>P${s.player}</b> <span class="vp">${s.vp} VP</span> <small>(${s.primaryVp} primary · ${s.secondaryVp} secondary)</small> · <span class="cp">${s.cp} CP</span> · ${s.objectives} obj</div>` +
    `<div class="hud-missions">${esc(s.primary || s.disposition)}${s.secondaries.length ? ` · ${s.secondaries.map((m) => `${esc(m.name)}${m.vp ? ` (${m.vp})` : ''}`).join(', ')}` : ''}</div></div>`;
  return `<div id="hud" class="hud" data-round="${v.round}" data-phase="${esc(v.phase)}"><div class="hud-round">Round ${v.round} · ${esc(v.phase)} · P${v.activePlayer}</div>${p(v.players[0])}${p(v.players[1])}</div>`;
}
