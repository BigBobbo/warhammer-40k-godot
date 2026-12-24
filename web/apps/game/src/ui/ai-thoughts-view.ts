// The AI's reasoning in the game log, linked to the board (Godot AIPlayer._log_ai_thinking / _log_ai_thinking_block ->
// GameLogPanel._make_ai_thinking_block_card + AIThoughtLinkVisual, board-visual-parity row 109): each AI decision's
// thinking steps arrive from the AI seat (ai-seat.ts onThinking) as game-log entries, a plain line or a "Thinking: …"
// card. A card whose decision weighed options at board positions is linked: hovering it draws the deciding unit's ring,
// a solid green arrow to the CHOSEN option and dashed red arrows to the REJECTED ones, each tagged with its score
// (✓ / ✗); a click pins the drawing (a second click, or a click on another linked card, unpins / moves the pin).
// Web: a phone has no hover, so there a tap pins. The drawing is a @w40k/board host layer (board px).
import type { BoardLayer } from '@w40k/board/svg';
import type { ThinkingLogBlock, ThoughtLinkContext } from '@w40k/ai/driver/thinking-log';
import type { LogEntry } from '@w40k/ui-kit';

type Dict = { [key: string]: unknown };
const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** AIThoughtLinkVisual's look. Web: widths, arrowheads and labels at twice Godot's px (the web board is drawn smaller). */
const COLOR_CHOSEN = 'rgba(89,217,115,0.95)';
const COLOR_REJECTED = 'rgba(217,89,89,0.55)';
const COLOR_UNIT_RING = 'rgba(140,191,255,0.9)';
const S = 2;
const LINE_WIDTH_CHOSEN = 4 * S;
const LINE_WIDTH_REJECTED = 2.5 * S;
const ARROW_SIZE = 14 * S;
const UNIT_RING_RADIUS = 26;
const LABEL_FONT_SIZE = 13 * S;
export const THOUGHT_LINKS_LAYER_ID = 'ai-thought-links';
/** GameLogPanel's tooltip on a linked card. */
export const LINKED_TOOLTIP = "Hover: show this decision's options on the board. Click: pin/unpin.";

/** A game-log entry for one thinking block (Godot entry types ai_thinking / ai_thinking_block). */
export type ThoughtLogEntry = LogEntry & { details: string[] };

/** AIThoughtLinkVisual._draw as SVG markup in board px. */
export function thoughtLinksSvg(c: ThoughtLinkContext): string {
  const out: string[] = [];
  const label = (x: number, y: number, text: string, color: string): string => {
    const w = text.length * LABEL_FONT_SIZE * 0.6;
    return `<rect x="${x - 3 * S}" y="${y - LABEL_FONT_SIZE + 2}" width="${w + 6 * S}" height="${LABEL_FONT_SIZE + 4 * S}" fill="rgba(13,13,20,0.75)"/><text x="${x}" y="${y}" font-family="sans-serif" font-size="${LABEL_FONT_SIZE}" fill="${color}">${esc(text)}</text>`;
  };
  const hasOrigin = c.unit_pos.length === 2;
  const [ox, oy] = hasOrigin ? c.unit_pos : [0, 0];
  if (hasOrigin) {
    out.push(`<circle class="thought-unit" cx="${ox}" cy="${oy}" r="${UNIT_RING_RADIUS}" fill="none" stroke="${COLOR_UNIT_RING}" stroke-width="${3 * S}"/>`);
    if (c.unit_name !== '') out.push(label(ox - UNIT_RING_RADIUS, oy - UNIT_RING_RADIUS - 8 * S, c.unit_name, COLOR_UNIT_RING));
  }
  // rejected first, so the chosen arrow is drawn on top
  for (const chosenPass of [false, true]) {
    for (const k of c.candidates) {
      if (k.chosen !== chosenPass) continue;
      const [tx, ty] = k.pos;
      const color = chosenPass ? COLOR_CHOSEN : COLOR_REJECTED;
      const width = chosenPass ? LINE_WIDTH_CHOSEN : LINE_WIDTH_REJECTED;
      const d = Math.hypot(tx - ox, ty - oy);
      if (hasOrigin && d > 1) {
        const dx = (tx - ox) / d, dy = (ty - oy) / d;
        const sx = ox + dx * UNIT_RING_RADIUS, sy = oy + dy * UNIT_RING_RADIUS;
        const px = tx - dx * 10, py = ty - dy * 10;
        // AIThoughtLinkVisual._draw_dashed: 14 px dashes, 8 px gaps
        out.push(`<line class="${chosenPass ? 'thought-chosen' : 'thought-rejected'}" x1="${sx}" y1="${sy}" x2="${px}" y2="${py}" stroke="${color}" stroke-width="${width}"${chosenPass ? '' : ` stroke-dasharray="${14 * S} ${8 * S}"`}/>`);
        const rot = (a: number): [number, number] => [dx * Math.cos(a) - dy * Math.sin(a), dx * Math.sin(a) + dy * Math.cos(a)];
        const [lx, ly] = rot(0.45), [rx, ry] = rot(-0.45);
        out.push(`<polygon points="${px},${py} ${px - lx * ARROW_SIZE},${py - ly * ARROW_SIZE} ${px - rx * ARROW_SIZE},${py - ry * ARROW_SIZE}" fill="${color}"/>`);
      } else {
        out.push(`<circle class="${chosenPass ? 'thought-chosen' : 'thought-rejected'}" cx="${tx}" cy="${ty}" r="16" fill="none" stroke="${color}" stroke-width="${width}"/>`);
      }
      out.push(label(tx + 14 * S, ty - 10 * S, `${chosenPass ? '✓' : '✗'} ${k.score.toFixed(1)}`, color));
    }
  }
  return `<g class="ai-thought-links" data-unit="${esc(c.unit_id)}" data-links="${c.candidates.length}" pointer-events="none">${out.join('')}</g>`;
}

export function thoughtLinksLayer(c: ThoughtLinkContext): BoardLayer {
  return { id: THOUGHT_LINKS_LAYER_ID, slot: 'over-labels', units: 'px', svg: thoughtLinksSvg(c) };
}

export interface AiThoughtsHost {
  /** The #game element (the game log is inside it). */
  root: HTMLElement;
  state(): Dict;
  /** Entries in the shown seat's history (the log's seq of its last step). */
  historyLength(): number;
  /** Show / clear this view's board layer (null clears). */
  setLayer(layer: BoardLayer | null): void;
  /** Redraw the game log (the entries are its extra entries). */
  refreshLog(): void;
  log(line: string): void;
}

export class AiThoughtsView {
  readonly h: AiThoughtsHost;
  readonly entries: ThoughtLogEntry[] = [];
  readonly #links = new Map<string, ThoughtLinkContext>();
  /** GameLogPanel._pinned_link_card (its seq), null when none. */
  pinned: string | null = null;
  /** The seq of the linked card the board shows now (hover or pin), null when none. */
  shown: string | null = null;
  #observer: MutationObserver | null = null;

  constructor(h: AiThoughtsHost) {
    this.h = h;
    h.root.addEventListener('mouseover', this.#onOver);
    h.root.addEventListener('mouseout', this.#onOut);
    h.root.addEventListener('click', this.#onClick);
    // the log re-renders its list: mark the linked cards again
    if (typeof MutationObserver !== 'undefined') {
      this.#observer = new MutationObserver(() => this.decorate());
      this.#observer.observe(h.root, { childList: true, subtree: true });
    }
  }

  dispose(): void {
    this.h.root.removeEventListener('mouseover', this.#onOver);
    this.h.root.removeEventListener('mouseout', this.#onOut);
    this.h.root.removeEventListener('click', this.#onClick);
    this.#observer?.disconnect();
  }

  /** The seat's decision entries (ai-seat.ts onThinking), placed after the shown seat's last step. */
  add(player: number, blocks: readonly ThinkingLogBlock[]): void {
    const meta = (this.h.state().meta ?? {}) as Dict;
    const base = this.h.historyLength();
    for (const b of blocks) {
      // after the last step, before the action this decision sends (and before AI1's turn summary at +0.5)
      const seq = base + 0.1 + this.entries.filter((e) => Math.floor(e.seq) === base).length * 0.001;
      const linked = b.context !== null;
      const text = b.lines.length === 0 ? b.header : `${b.header} · ${b.lines.length} considerations`;
      this.entries.push({ seq, round: Number(meta.battle_round ?? 0), phase: Number(meta.phase ?? 0), player, type: b.lines.length === 0 ? 'AI_THINKING' : 'AI_THINKING_BLOCK', text, category: 'ai', details: b.lines });
      if (linked) this.#links.set(String(seq), b.context as ThoughtLinkContext);
      this.h.log(`AIPlayer: [THINKING] P${player}: ${b.header}${linked ? ` (linked: ${b.context?.candidates.length} options)` : ''}`);
    }
    this.h.refreshLog();
  }

  /** GameLogPanel.get_linked_ai_card_count */
  linkedCount(): number {
    return this.#links.size;
  }

  /** GameLogPanel.activate_latest_ai_link: toggles the pin on the newest linked card; true = it is pinned now. */
  activateLatest(): boolean {
    const seqs = [...this.#links.keys()];
    if (seqs.length === 0) return false;
    this.#togglePin(seqs[seqs.length - 1]);
    return this.pinned === seqs[seqs.length - 1];
  }

  /** The linked cards: the brighter accent and GameLogPanel's tooltip. */
  decorate(): void {
    for (const seq of this.#links.keys()) {
      const el = this.h.root.querySelector(`.uk-log-entry[data-uk-seq="${seq}"]`);
      if (el === null || el.classList.contains('ai-linked')) continue;
      el.classList.add('ai-linked');
      el.setAttribute('title', LINKED_TOOLTIP);
      el.toggleAttribute('data-pinned', this.pinned === seq);
    }
  }

  #seqOf(t: EventTarget | null): string | null {
    const el = (t as Element | null)?.closest?.('.uk-log-entry[data-uk-seq]');
    const seq = el?.getAttribute('data-uk-seq') ?? null;
    return seq !== null && this.#links.has(seq) ? seq : null;
  }

  #show(seq: string | null): void {
    if (this.shown === seq) return;
    this.shown = seq;
    const c = seq === null ? null : this.#links.get(seq) ?? null;
    this.h.setLayer(c === null ? null : thoughtLinksLayer(c));
  }

  #togglePin(seq: string): void {
    this.pinned = this.pinned === seq ? null : seq;
    this.#show(this.pinned);
    for (const el of this.h.root.querySelectorAll('.uk-log-entry.ai-linked')) el.toggleAttribute('data-pinned', el.getAttribute('data-uk-seq') === this.pinned);
  }

  readonly #onOver = (e: Event): void => {
    const seq = this.#seqOf(e.target);
    if (seq !== null && this.pinned === null) this.#show(seq);
  };

  readonly #onOut = (e: Event): void => {
    const from = this.#seqOf(e.target);
    if (from === null || this.pinned !== null) return;
    if (this.#seqOf((e as MouseEvent).relatedTarget) === from) return; // still inside the card
    this.#show(null);
  };

  readonly #onClick = (e: Event): void => {
    const seq = this.#seqOf(e.target);
    if (seq !== null) this.#togglePin(seq);
  };
}
