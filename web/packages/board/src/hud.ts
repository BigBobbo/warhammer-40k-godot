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

export interface GameOverView {
  /** 0 = draw */
  winner: number;
  /** GameOverDialog's winner line: VICTORY! / DEFEAT for a networked seat, "<faction> Wins!", DRAW */
  title: string;
  reason: string;
  players: Array<{ player: number; name: string; vp: number; primary: number; secondary: number }>;
  /** "Battle Rounds: N / 5" */
  rounds: string;
}

/** GameOverDialog._get_reason_text (Main shows "rounds_complete" at the end of the 5th round; a room may name another). */
function reasonText(reason: string, winner: number): string {
  switch (reason) {
    case 'turn_timeout': return `Player ${3 - winner} ran out of time`;
    case 'disconnect': return 'Opponent disconnected';
    case 'surrender':
    case 'concede': return `Player ${3 - winner} surrendered`; // @w40k/net names Godot's surrender 'concede'
    case 'tabled': return `Player ${3 - winner} has no models remaining`;
    case 'rounds_complete': return 'All 5 battle rounds completed';
    default: return reason !== '' ? reason : 'Game concluded';
  }
}

/**
 * The game is over (GameState.is_game_complete: meta.game_ended, or past the 5th battle round): what Main's
 * GameOverDialog shows — the winner line (meta.winner, the VP winner), the reason, the final score, the rounds played.
 * null while the game goes on. `localPlayer` is the networked seat (0 = hot seat).
 */
export function gameOverView(state: Dict, localPlayer = 0, room: { winner: number; reason: string } | null = null): GameOverView | null {
  const round = num(state.meta?.battle_round);
  if (room === null && state.meta?.game_ended !== true && round <= 5) return null;
  // a room's own end (Main._on_network_game_over: winner + reason from the host) wins over the state's
  const winner = room !== null ? num(room.winner) : num(state.meta?.winner);
  const name = (p: number): string => String(state.factions?.[String(p)]?.name ?? '') || `Player ${p}`;
  const title = localPlayer > 0 && winner > 0 ? (winner === localPlayer ? 'VICTORY!' : 'DEFEAT') : winner > 0 ? `${name(winner)} Wins!` : 'DRAW';
  const players = [1, 2].map((p) => {
    const pl = state.players?.[String(p)] ?? {};
    return { player: p, name: name(p), vp: num(pl.vp), primary: num(pl.primary_vp), secondary: num(pl.secondary_vp) };
  });
  return { winner, title, reason: reasonText(room !== null ? room.reason : String(state.meta?.game_end_reason ?? 'rounds_complete'), winner), players, rounds: `Battle Rounds: ${Math.min(round, 5)} / 5` };
}

const escHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The game-over block of the side panel (data-* hooks for tests). */
export function gameOverHtml(g: GameOverView): string {
  // the winner line's colour (GameOverDialog): WH_GOLD victory, WH_RED defeat, the winner's border colour, WH_PARCHMENT draw
  const tone = g.title === 'VICTORY!' ? 'victory' : g.title === 'DEFEAT' ? 'defeat' : g.winner > 0 ? `p${g.winner}` : 'draw';
  return `<div id="board-game-over" data-winner="${g.winner}"><div class="game-over-title ${tone}">${escHtml(g.title)}</div><div class="game-over-reason">${escHtml(g.reason)}</div><b>FINAL SCORE</b>${g.players
    .map((p) => `<div class="game-over-vp p${p.player}" data-player="${p.player}" data-vp="${p.vp}">${escHtml(p.name)}: ${p.vp} VP  (Primary ${p.primary} + Secondary ${p.secondary})</div>`)
    .join('')}<div class="game-over-rounds">${escHtml(g.rounds)}</div></div>`;
}
