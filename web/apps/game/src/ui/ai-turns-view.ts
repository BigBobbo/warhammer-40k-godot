// The AI's turns in the game screen (Godot Main.gd T7-19 / T7-56): every finished AI thinking sequence becomes an
// "AI Turn Summary" card in the game log (AITurnSummaryPanel -> GameEventLog.add_ai_turn_summary), and the AI Turn
// Replay panel (AITurnReplayPanel: All Turns / one turn, < and > to page, X to close). The data is core/ai-turns.ts's
// tracker over the room's results. KeybindingManager gives toggle_replay_panel R, but Main checks ruler_tool (also R)
// first, so in Godot R arms the RulerTool; the web keeps that order (the board takes R) and the topbar's "AI turns"
// button opens the panel (a phone has no keys either). The panel's key still answers when no board tool took it.
import type { ServerMessage } from '@w40k/net';
import type { LogEntry } from '@w40k/ui-kit';
import { AiTurnTracker, REPLAY_EMPTY_TEXT, buildTurnSummary, planLine, replayNext, replayPanelView, replayPrev } from '../core/ai-turns.ts';
import type { AiTurn, TurnSummary } from '../core/ai-turns.ts';
import { isAiPlayer } from '../core/seats.ts';

type Dict = { [key: string]: unknown };
const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A game-log entry with Godot's collapsible card body (ui-kit renders `details` as a card: LogEntry.details, Y5 1fbef3b7a). */
export type SummaryLogEntry = LogEntry & { details: string[] };

export interface AiTurnsHost {
  /** The #game element (the panel goes inside it). */
  root: HTMLElement;
  /** The game state now (factions, game_config). */
  state(): Dict;
  /** The plan the AI seat `player` plays to ('' for none or a human seat). */
  planOf(player: number): string;
  log(line: string): void;
  /** Redraw the game log (the summary cards are its extra entries). */
  refreshLog(): void;
  /** Entries in the shown seat's history (the log's seq of its last step). */
  historyLength(): number;
}

const gc = (state: Dict): Dict => ((state.meta as Dict | undefined)?.game_config ?? {}) as Dict;
const isAiSeat = (state: Dict, p: number): boolean => isAiPlayer(gc(state), p);

export class AiTurnsView {
  readonly h: AiTurnsHost;
  tracker: AiTurnTracker;
  readonly cards: SummaryLogEntry[] = [];
  /** -1 = All Turns. */
  index = -1;
  open = false;
  #fed = false;

  constructor(h: AiTurnsHost) {
    this.h = h;
    const st = h.state();
    this.tracker = new AiTurnTracker((p) => isAiSeat(this.h.state(), p), Number((st.meta as Dict | undefined)?.phase ?? 0));
    window.addEventListener('keydown', this.#onKey);
  }

  dispose(): void {
    window.removeEventListener('keydown', this.#onKey);
  }

  /** Every message a seat receives (idempotent per seq: hot-seat / vs AI feed each seat's copy). */
  onMessage(m: ServerMessage, after: Dict | null | undefined): void {
    if (m.t === 'snapshot' && !this.#fed) {
      // the stream starts here (a new game, a reload): results before it are not this screen's
      this.tracker = new AiTurnTracker((p) => isAiSeat(this.h.state(), p), Number(((m.state as Dict).meta as Dict | undefined)?.phase ?? 0), m.seq);
      return;
    }
    const results = m.t === 'result' ? [m] : m.t === 'catch_up' ? m.results : [];
    if (results.length === 0) return;
    this.#fed = true;
    const st = after ?? this.h.state();
    const meta = (st.meta ?? {}) as Dict;
    for (const r of results) this.tracker.onResult({ seq: r.seq, by: r.by, action: r.action as Dict, phase: r.phase }, { round: Number(meta.battle_round ?? 0), activePlayer: Number(meta.active_player ?? 0) });
    const done = this.tracker.takeFinished();
    const last = results[results.length - 1].seq;
    for (const t of done) this.#summarise(t, this.h.historyLength() - (last - t.endSeq));
    if (done.length) {
      this.h.refreshLog();
      if (this.open) this.render();
    }
  }

  /** AITurnSummaryPanel.show_summary: the card for one finished sequence. */
  #summarise(t: AiTurn, logIndex: number): void {
    const st = this.h.state();
    const faction = String((((st.factions ?? {}) as Dict)[String(t.player)] as Dict | undefined)?.name ?? '');
    const plan = planLine(this.h.planOf(t.player), String(gc(st)[`player${t.player}_plan`] ?? ''));
    const s: TurnSummary | null = buildTurnSummary(t.player, t.actions, { faction, round: t.battle_round, planLine: plan });
    if (s === null) return;
    // right after the AI's last step of the sequence in the shown seat's log
    this.cards.push({ seq: logIndex + 0.5, round: t.battle_round, phase: t.phase, player: t.player, type: 'AI_TURN_SUMMARY', text: s.header, category: 'ai', details: s.lines });
    this.h.log(`[AITurnSummaryPanel] T7-19: Logged summary for player ${t.player} (${t.actions.length} actions): ${s.header} | ${s.lines.join(' | ')}`);
  }

  // ── the replay panel ────────────────────────────────────────────────

  readonly #onKey = (e: KeyboardEvent): void => {
    if (!this.h.root.isConnected) return this.dispose(); // the game screen is gone
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    // Main._unhandled_input's order: the board's tools take a key first (T31: R arms the RulerTool, which KeybindingManager
    // also gives toggle_replay_panel, so Godot's R never reaches the replay panel; the topbar button opens it)
    if (e.defaultPrevented) return;
    const t = e.target as HTMLElement | null;
    if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    if (e.key === 'r' || e.key === 'R') {
      if (e.shiftKey) return;
      this.toggle();
      e.preventDefault();
    } else if (e.key === 'Escape' && this.open) this.toggle(false);
  };

  /** toggle_panel / show_panel / hide_panel */
  toggle(show = !this.open): void {
    this.open = show;
    if (show) {
      if (this.index >= this.tracker.turns.length) this.index = this.tracker.turns.length - 1;
      this.h.log(`[AITurnReplayPanel] T7-56: Panel shown (${this.tracker.turns.length} turn entries)`);
    } else this.h.log('[AITurnReplayPanel] T7-56: Panel hidden');
    this.render();
  }

  render(): void {
    let panel = this.h.root.querySelector('#ai-turn-replay') as HTMLElement | null;
    if (!this.open) {
      panel?.remove();
      return;
    }
    if (panel === null) {
      panel = document.createElement('div');
      panel.id = 'ai-turn-replay';
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', 'AI Turn Replay');
      this.h.root.appendChild(panel);
      panel.addEventListener('click', (e) => {
        const b = (e.target as HTMLElement).closest('button');
        if (!b) return;
        const n = this.tracker.turns.length;
        if (b.dataset.act === 'close') return this.toggle(false);
        if (b.dataset.act === 'prev') this.index = replayPrev(this.index, n);
        if (b.dataset.act === 'next') this.index = replayNext(this.index, n);
        this.render();
      });
    }
    const v = replayPanelView(this.tracker.turns, this.index);
    panel.innerHTML = `<div class="atr-title"><b>AI Turn Replay</b><button data-act="close" title="Close (R)">X</button></div>
      <div class="atr-nav"><button data-act="prev"${v.prevDisabled ? ' disabled' : ''}>&lt;</button><span id="atr-label">${esc(v.label)}</span><button data-act="next"${v.nextDisabled ? ' disabled' : ''}>&gt;</button></div>
      ${v.empty ? `<p class="atr-empty">${esc(REPLAY_EMPTY_TEXT).replace('\n', '<br>')}</p>` : `<div class="atr-log">${v.lines.map((l) => `<div class="atr-${l.kind}${l.player ? ` atr-p${l.player}` : ''}">${esc(l.text) || '&nbsp;'}</div>`).join('')}</div>`}`;
    panel.querySelector('.atr-log')?.scrollTo?.(0, 0);
  }
}
