// Interaction layer over the SVG board (plan Phase 5.2), DOM only, framework-free:
//   * click a unit -> highlight + the engine's available actions for it in the
//     current phase (or "not available" when the engine has none yet);
//   * drag a unit (MOVEMENT, active player's unit) -> a ghost follows the
//     pointer, validated live by the engine (a trial of BEGIN_NORMAL_MOVE +
//     STAGE_MODEL_MOVE x models + CONFIRM_UNIT_MOVE on a scratch copy):
//     green = legal, red = illegal with the engine's reason;
//   * drop -> dispatch for real (history + state hash), or keep the red ghost;
//   * undo -> LiveSession.undo (rebuild from the entry + history).
// Every outcome is mirrored in data-* attributes for tests.

import { actionsForUnit, availableActionsFor, describeAction } from './actions.ts';
import { unitMoveActions } from './move.ts';
import type { BoardSession, Verdict } from './session.ts';
import { esc, renderBoardSvg } from './svg.ts';

type Dict = { [key: string]: any };
const MOVEMENT = 7;
const SVGNS = 'http://www.w3.org/2000/svg';

export interface BoardUIOptions {
  board: HTMLElement;
  panel: HTMLElement;
  /** LiveSession, or any BoardSession (e.g. a networked adapter). */
  session: BoardSession;
  /** Extra HUD caption. */
  caption?: () => string;
  /** Called after every state change (dispatch / undo). */
  onChange?: () => void;
}

interface Drag {
  unitId: string;
  x0: number;
  y0: number;
  dx: number;
  dy: number;
  moved: boolean;
  verdict: Verdict | null;
  pending: boolean;
}

export class BoardUI {
  readonly opts: BoardUIOptions;
  selected = '';
  #drag: Drag | null = null;
  #raf = 0;
  /** Last move outcome for the panel. */
  last: { unitId: string; dx: number; dy: number; verdict: Verdict; dispatched: boolean } | null = null;

  constructor(opts: BoardUIOptions) {
    this.opts = opts;
    opts.board.addEventListener('pointerdown', (e) => this.#down(e));
    opts.board.addEventListener('pointermove', (e) => this.#move(e));
    opts.board.addEventListener('pointerup', (e) => this.#up(e));
    opts.panel.addEventListener('click', (e) => {
      const t = (e.target as HTMLElement).closest('[data-ui]') as HTMLElement | null;
      if (t?.dataset.ui === 'undo') this.undo();
    });
    this.render();
  }

  get session(): BoardSession {
    return this.opts.session;
  }

  /** Redraw board + panel from the session state. */
  render(): void {
    const { board } = this.opts;
    board.innerHTML = renderBoardSvg(this.session.state, { caption: this.opts.caption?.() });
    board.dataset.hash = String(this.session.hash);
    board.dataset.phase = String(this.session.phase);
    board.dataset.history = String(this.session.history.length);
    board.dataset.pending = String(this.session.pending === true);
    this.#highlight();
    if (this.last && !this.last.dispatched && this.last.unitId === this.selected) this.#ghost(this.last.unitId, this.last.dx, this.last.dy, this.last.verdict);
    this.#panel();
  }

  select(unitId: string): void {
    this.selected = unitId;
    this.render();
  }

  undo(): void {
    if (this.session.history.length === 0 || this.session.canUndo === false) return;
    // A unit move is BEGIN + STAGE x n + CONFIRM: undo back to before its BEGIN.
    const h = this.session.history;
    let j = h.length - 1;
    if (h[j].action.type === 'CONFIRM_UNIT_MOVE') {
      const u = h[j].action.actor_unit_id;
      while (j > 0 && h[j].action.type !== 'BEGIN_NORMAL_MOVE' && h[j - 1].action.actor_unit_id === u) j--;
    }
    const n = h.length - j;
    this.session.undo(n);
    this.last = null;
    this.render();
    this.opts.onChange?.();
  }

  /** Move `unitId` by (dx, dy) board px as a drop would (also the e2e / keyboard path). */
  moveUnit(unitId: string, dx: number, dy: number): Verdict {
    const v = this.#trial(unitId, dx, dy);
    let dispatched = false;
    if (v.valid) {
      const r = this.session.dispatchAll(this.#actions(unitId, dx, dy));
      dispatched = r.valid;
      this.last = { unitId, dx, dy, verdict: r, dispatched };
    } else this.last = { unitId, dx, dy, verdict: v, dispatched };
    this.selected = unitId;
    this.render();
    if (dispatched) this.opts.onChange?.();
    return this.last.verdict;
  }

  // ---------------------------------------------------------------- pointer

  #point(e: PointerEvent): { x: number; y: number } | null {
    const svg = this.opts.board.querySelector('svg') as SVGSVGElement | null;
    const m = svg?.getScreenCTM();
    if (!svg || !m) return null;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  }

  #down(e: PointerEvent): void {
    const g = (e.target as Element).closest('g.unit') as SVGGElement | null;
    const unitId = g?.getAttribute('data-unit') ?? '';
    if (unitId === '') {
      this.selected = '';
      this.last = null;
      this.render();
      return;
    }
    if (unitId !== this.selected || this.last) {
      this.selected = unitId;
      this.last = null;
      this.render();
    }
    if (!this.#draggable(unitId)) return;
    const p = this.#point(e);
    if (!p) return;
    this.#drag = { unitId, x0: p.x, y0: p.y, dx: 0, dy: 0, moved: false, verdict: null, pending: false };
    this.opts.board.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  }

  #move(e: PointerEvent): void {
    const d = this.#drag;
    if (!d) return;
    const p = this.#point(e);
    if (!p) return;
    d.dx = p.x - d.x0;
    d.dy = p.y - d.y0;
    if (!d.moved && Math.hypot(d.dx, d.dy) < 4) return;
    d.moved = true;
    this.#ghost(d.unitId, d.dx, d.dy, d.verdict);
    if (!this.#raf) {
      this.#raf = requestAnimationFrame(() => {
        this.#raf = 0;
        const cur = this.#drag;
        if (!cur) return;
        cur.verdict = this.#trial(cur.unitId, cur.dx, cur.dy);
        this.#ghost(cur.unitId, cur.dx, cur.dy, cur.verdict);
      });
    }
  }

  #up(e: PointerEvent): void {
    const d = this.#drag;
    this.#drag = null;
    if (this.#raf) {
      cancelAnimationFrame(this.#raf);
      this.#raf = 0;
    }
    this.opts.board.releasePointerCapture?.(e.pointerId);
    if (!d || !d.moved) return;
    const p = this.#point(e);
    if (p) {
      d.dx = p.x - d.x0;
      d.dy = p.y - d.y0;
    }
    this.moveUnit(d.unitId, Math.round(d.dx * 100) / 100, Math.round(d.dy * 100) / 100);
  }

  // ---------------------------------------------------------------- engine

  #draggable(unitId: string): boolean {
    const u = this.session.state.units?.[unitId];
    return this.session.phase === MOVEMENT && !!u && Number(u.owner) === Number(this.session.state.meta?.active_player);
  }

  /** BEGIN_NORMAL_MOVE first unless the unit already has a move in progress (the engine says which). */
  #actions(unitId: string, dx: number, dy: number): Dict[] {
    const begin = this.session.validate({ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: unitId });
    if (begin.valid) return unitMoveActions(this.session.state, unitId, dx, dy, true);
    const without = unitMoveActions(this.session.state, unitId, dx, dy, false);
    return this.session.trial(without.slice(0, 1)).valid ? without : unitMoveActions(this.session.state, unitId, dx, dy, true);
  }

  #trial(unitId: string, dx: number, dy: number): Verdict {
    if (!this.#draggable(unitId)) return { valid: false, reason: 'only the active player\'s units move, in the MOVEMENT phase', failedAt: -1 };
    return this.session.trial(this.#actions(unitId, dx, dy));
  }

  // ---------------------------------------------------------------- drawing

  #highlight(): void {
    if (!this.selected) return;
    const svg = this.opts.board.querySelector('svg');
    const g = svg?.querySelector(`g.unit[data-unit="${cssEsc(this.selected)}"]`);
    g?.classList.add('selected');
  }

  #ghost(unitId: string, dx: number, dy: number, v: Verdict | null): void {
    const svg = this.opts.board.querySelector('svg');
    if (!svg) return;
    svg.querySelector('g.ghost')?.remove();
    const src = svg.querySelector(`g.unit[data-unit="${cssEsc(unitId)}"]`);
    if (!src) return;
    const g = document.createElementNS(SVGNS, 'g');
    const state = v === null ? 'pending' : v.valid ? 'legal' : 'illegal';
    g.setAttribute('class', `ghost ${state}`);
    g.setAttribute('data-unit', unitId);
    g.setAttribute('data-valid', v === null ? '' : String(v.valid));
    g.setAttribute('transform', `translate(${dx} ${dy})`);
    g.setAttribute('pointer-events', 'none');
    const colour = state === 'illegal' ? '#e01e1e' : state === 'legal' ? '#1ea84a' : '#888';
    for (const m of Array.from(src.querySelectorAll('g.model'))) {
      const c = m.cloneNode(true) as SVGGElement;
      c.removeAttribute('data-model');
      c.setAttribute('class', 'ghost-model');
      for (const s of Array.from(c.querySelectorAll('circle,ellipse,rect'))) {
        s.setAttribute('fill', colour);
        s.setAttribute('fill-opacity', '0.45');
        s.setAttribute('stroke', colour);
        s.setAttribute('stroke-width', '3');
        s.removeAttribute('stroke-dasharray');
      }
      g.appendChild(c);
    }
    if (v && !v.valid) {
      const first = src.querySelector('g.model') as SVGGElement | null;
      const t = /translate\(([-\d.]+)[ ,]+([-\d.]+)\)/.exec(first?.getAttribute('transform') ?? '');
      const x = t ? Number(t[1]) : 0;
      const y = t ? Number(t[2]) - 40 : 0;
      const text = document.createElementNS(SVGNS, 'text');
      text.setAttribute('class', 'ghost-reason');
      text.setAttribute('x', String(x));
      text.setAttribute('y', String(y));
      text.setAttribute('font-family', 'sans-serif');
      text.setAttribute('font-size', '26');
      text.setAttribute('font-weight', '700');
      text.setAttribute('fill', '#e01e1e');
      text.setAttribute('stroke', '#fff');
      text.setAttribute('stroke-width', '5');
      text.setAttribute('paint-order', 'stroke');
      text.textContent = v.reason;
      g.appendChild(text);
    }
    svg.appendChild(g);
  }

  #panel(): void {
    const s = this.session;
    const st = s.state;
    const av = availableActionsFor(s.ctx, st);
    const out: string[] = [];
    out.push(`<div class="where" id="where">R${esc(String(st.meta?.battle_round ?? '?'))} · P${esc(String(st.meta?.active_player ?? '?'))} · ${esc(av.phaseName)}</div>`);
    out.push(`<div class="hash">state hash <code id="state-hash">${s.hash}</code> · ${s.history.length} action(s) ${s.canUndo === false ? '' : `<button data-ui="undo" id="undo"${s.history.length ? '' : ' disabled'}>Undo</button>`}${s.pending ? ' <span id="pending">sending…</span>' : ''}</div>`);
    if (this.selected) {
      const u = st.units?.[this.selected];
      const name = String(u?.meta?.display_name ?? u?.meta?.name ?? this.selected);
      out.push(`<h3 id="sel" data-unit="${esc(this.selected)}">${esc(name)} <small>(${esc(this.selected)}, P${esc(String(u?.owner ?? '?'))})</small></h3>`);
      if (!av.available) out.push(`<div id="actions" data-available="false" class="na">Available actions: not available — the engine has no availableActions for ${esc(av.phaseName)} yet.</div>`);
      else {
        const mine = actionsForUnit(av.actions, this.selected);
        out.push(`<div id="actions" data-available="true" data-via="${av.via}" data-count="${mine.length}"><b>Available actions (${esc(av.phaseName)}):</b>`);
        out.push(mine.length ? `<ul>${mine.map((a) => `<li>${esc(describeAction(a))}</li>`).join('')}</ul>` : '<div class="na">none for this unit</div>');
        out.push(`<div class="hint">${av.actions.length} action(s) in the phase</div></div>`);
      }
      if (this.#draggable(this.selected)) out.push('<div class="hint">Drag the unit to move it (validated live by the engine).</div>');
    } else out.push('<div class="hint">Click a unit.</div>');
    if (this.last) {
      const v = this.last.verdict;
      out.push(`<div id="move-result" data-valid="${v.valid}" data-dispatched="${this.last.dispatched}" class="${v.valid ? 'ok' : 'bad'}">${v.valid ? `${s.pending ? 'Sent' : 'Moved'} ${esc(this.last.unitId)} by (${this.last.dx.toFixed(0)}, ${this.last.dy.toFixed(0)}) px — hash ${s.hash}` : `Illegal move: ${esc(v.reason)}`}</div>`);
    }
    if (s.history.length) {
      out.push('<details open><summary>History</summary><ol id="history">');
      for (const h of s.history.slice(-12)) out.push(`<li data-hash="${h.hash}">${esc(String(h.action.type))} ${esc(String(h.action.actor_unit_id ?? ''))} ${esc(String(h.action.payload?.model_id ?? ''))} → <code>${h.hash}</code></li>`);
      out.push('</ol></details>');
    }
    this.opts.panel.innerHTML = out.join('');
  }
}

function cssEsc(s: string): string {
  return s.replace(/["\\]/g, '\\$&');
}
