// The Plan Editor session's screen pieces (Main.gd PM-4 / PM-5 / PM-6) over editor-model.ts:
//   #plan-editor-banner  _setup_plan_editor_banner: "PLAN EDITOR", "No opponent · deployment stays open",
//                        Save as Plan, Exit to Menu
//   #plan-save-dialog    dialogs/PlanSaveDialog.gd: Name / Description / Author, the recorder + validator's
//                        feedback inline (a refused save stays open with its errors), "Saved to …"
//   #intent-painter      scripts/IntentPainter.gd, shown once nothing of Player 1's is left to place
//   the badge layer      scripts/IntentOverlay.gd as a @w40k/board host layer (BoardUI.setLayers, board px):
//                        a badge over each earmarked unit and a dashed line to the objective it is about
// and the absent opponent's steps (Formations confirm, the deployment roll-off), submitted for it.
import type { AiData } from '@w40k/ai/data';
import type { PlanFiles } from '@w40k/ai/plans/store';
import { defaultPlanName } from '@w40k/ai/plans/record';
import type { BoardLayer } from '@w40k/board';
import { IntentModel, VERB_BUTTONS, editorAutoAction, paintingReady, recordAndSave } from './editor-model.ts';
import type { IntentBadge } from './editor-model.ts';

type Dict = { [key: string]: unknown };
const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** What the editor needs from the game screen (PlayScreen with a LocalGame). */
export interface EditorHost {
  /** The #game element: the banner goes above the board, the panel and dialog inside. */
  root: HTMLElement;
  roomId: string;
  /** The room's (authoritative) state. */
  state(): Dict;
  /** The actions the room offers now, each with its `player`. */
  offered(): Dict[];
  /** The room's sequence number (one auto step per seq). */
  seq(): number;
  submit(seat: number, action: Dict): void;
  setLayers(layers: readonly BoardLayer[]): void;
  aiData(): Promise<AiData>;
  files: PlanFiles;
  kv: Storage;
  log(line: string): void;
  exit(): void;
}

const EARMARKS_KEY = 'w40k.plan_editor.earmarks/';

export class PlanEditorView {
  readonly h: EditorHost;
  readonly intents: IntentModel;
  /** The save dialog's last result (scenarios read it, as PlanSaveDialog.last_result). */
  lastSave: { success: boolean; path: string; errors: string[]; warnings: string[] } | null = null;
  saveOpen = false;
  #autoSeq = -1;
  #closeTimer = 0;

  constructor(h: EditorHost) {
    this.h = h;
    let saved: Dict[] = [];
    try {
      saved = JSON.parse(h.kv.getItem(EARMARKS_KEY + h.roomId) ?? '[]') as Dict[];
    } catch {
      saved = [];
    }
    this.intents = new IntentModel(Array.isArray(saved) ? saved : [], (e) => h.kv.setItem(EARMARKS_KEY + h.roomId, JSON.stringify(e)));
    this.#mountBanner();
    this.#boardClicks();
    h.log('Main: Plan Editor banner created');
    this.update();
  }

  /** After every room message: the absent opponent's step, the painter, the badges. */
  update(): void {
    this.#autoStep();
    this.#renderPainter();
    this.h.setLayers([intentBadgesLayer(this.intents.badges(this.h.state()))]);
  }

  #autoStep(): void {
    const seq = this.h.seq();
    if (seq === this.#autoSeq) return;
    let offered: Dict[] = [];
    try {
      offered = this.h.offered();
    } catch (e) {
      this.h.log(`Plan Editor: offered actions: ${String(e)}`);
      return;
    }
    const step = editorAutoAction(Number((this.h.state().meta as Dict | undefined)?.phase), offered);
    if (step === null) return;
    this.#autoSeq = seq;
    this.h.log(`Main: Plan Editor — ${step.why}: ${JSON.stringify(step.action)}`);
    this.h.submit(step.seat, step.action);
  }

  // ── banner ──────────────────────────────────────────────────────────

  #mountBanner(): void {
    const board = this.h.root.querySelector('#board-host');
    const banner = document.createElement('div');
    banner.id = 'plan-editor-banner';
    banner.innerHTML = `<b class="pe-title">PLAN EDITOR</b><span class="pe-sub">No opponent · deployment stays open</span>
      <button id="btn-plan-save" title="Write this deployment out as an AI plan">Save as Plan</button>
      <button id="btn-plan-exit" title="Leave the plan editor and return to the main menu">Exit to Menu</button>`;
    this.h.root.insertBefore(banner, board);
    banner.querySelector('#btn-plan-save')!.addEventListener('click', () => void this.openSave());
    banner.querySelector('#btn-plan-exit')!.addEventListener('click', () => {
      this.h.log('Main: Plan Editor — exiting to main menu');
      this.h.exit();
    });
  }

  // ── Save as Plan ────────────────────────────────────────────────────

  async openSave(): Promise<void> {
    this.h.log('Main: Plan Editor — opening Save as Plan dialog');
    window.clearTimeout(this.#closeTimer);
    this.saveOpen = true;
    this.lastSave = null;
    const st = this.h.state();
    const gc = ((st.meta as Dict | undefined)?.game_config ?? {}) as Dict;
    const host = this.#dialogHost();
    host.innerHTML = `<div class="dialog" id="plan-save-dialog" role="dialog" aria-modal="true" aria-label="Save as Plan"><h2>Save as Plan</h2>
      <p class="pe-blurb">Records the board as it stands: deployment order, every model's position, plus anything held in reserve, embarked or attached. Unit roles (intents) are added separately.</p>
      <label>Name <input id="plan-name" title="Used for the filename — two plans with the same name overwrite each other." value="${esc(defaultPlanName(st, 1))}"></label>
      <label>Description <input id="plan-description" title="Optional. What this plan is trying to do." value=""></label>
      <label>Author <input id="plan-author" title="Optional." value="${esc(gc.player1_name ?? '')}"></label>
      <div id="plan-save-feedback" class="pe-feedback"></div>
      <div class="buttons"><button id="btn-plan-cancel">Cancel</button> <button id="btn-plan-save-go" class="primary">Save Plan</button></div></div>`;
    host.hidden = false;
    const dlg = host.querySelector('#plan-save-dialog') as HTMLElement;
    dlg.querySelector('#btn-plan-cancel')!.addEventListener('click', () => this.closeSave());
    dlg.querySelector('#btn-plan-save-go')!.addEventListener('click', () => void this.save());
    // Enter saves (PlanSaveDialog: "Enter in any field saves", confirmed -> _on_save_pressed); Escape closes (AcceptDialog hide)
    dlg.addEventListener('keydown', (e) => {
      const key = (e as KeyboardEvent).key;
      if (key === 'Enter') void this.save();
      else if (key === 'Escape') this.closeSave();
    });
    (dlg.querySelector('#plan-name') as HTMLInputElement).focus();
  }

  closeSave(): void {
    this.saveOpen = false;
    const host = this.h.root.querySelector('#plan-dialog-host') as HTMLElement | null;
    if (host) {
      host.innerHTML = '';
      host.hidden = true;
    }
  }

  /** _on_save_pressed */
  async save(): Promise<void> {
    const val = (id: string): string => (this.h.root.querySelector(`#${id}`) as HTMLInputElement | null)?.value ?? '';
    const data = await this.h.aiData();
    const r = recordAndSave(data, this.h.files, this.h.state(), this.intents.earmarks, { name: val('plan-name'), description: val('plan-description'), author: val('plan-author') });
    this.lastSave = { success: r.success, path: r.path, errors: r.errors, warnings: r.warnings };
    this.h.log(r.success ? `Main: Plan Editor — plan saved to ${r.path}` : `Main: Plan Editor — save refused: ${r.errors.join('; ')}`);
    const fb = this.h.root.querySelector('#plan-save-feedback') as HTMLElement | null;
    if (fb) {
      fb.innerHTML = [
        ...(r.success ? [`<p class="pe-ok">Saved to ${esc(r.path)}</p>`] : []),
        ...r.errors.map((e) => `<p class="plan-error">${esc(e)}</p>`),
        ...r.warnings.map((w) => `<p class="plan-note">${esc(w)}</p>`),
      ].join('');
    }
    // leave the dialog up for a beat so the author sees the path it wrote, then close
    if (r.success) this.#closeTimer = window.setTimeout(() => this.closeSave(), 1200);
  }

  #dialogHost(): HTMLElement {
    let host = this.h.root.querySelector('#plan-dialog-host') as HTMLElement | null;
    if (host === null) {
      host = document.createElement('div');
      host.id = 'plan-dialog-host';
      this.h.root.appendChild(host);
    }
    return host;
  }

  // ── INTENTS ─────────────────────────────────────────────────────────

  #renderPainter(): void {
    const st = this.h.state();
    let panel = this.h.root.querySelector('#intent-painter') as HTMLElement | null;
    if (!paintingReady(st)) {
      panel?.remove();
      return;
    }
    if (panel === null) {
      panel = document.createElement('div');
      panel.id = 'intent-painter';
      this.h.root.appendChild(panel);
      panel.addEventListener('click', (e) => this.#onPainterClick(e));
      // ItemList keyboard: Enter / Space on a focused row picks it
      panel.addEventListener('keydown', (e) => {
        const k = (e as KeyboardEvent).key;
        if ((k === 'Enter' || k === ' ') && (e.target as HTMLElement).closest('li[data-unit]')) {
          e.preventDefault();
          this.#onPainterClick(e);
          (this.h.root.querySelector(`#intent-unit-list li[data-unit="${CSS.escape(this.intents.selectedUnit)}"]`) as HTMLElement | null)?.focus();
        }
      });
      this.h.log(`Main: Plan Editor — intent painter created (Player 1's zone: ${playerZoneHalf(st, 1)} half; panel docked ${playerZoneHalf(st, 1) === 'bottom' ? 'top' : 'bottom'}; zones ${JSON.stringify(((st.board as Dict | undefined)?.deployment_zones as unknown[] | undefined)?.map((z) => Object.keys(z as Dict)))})`);
    }
    const m = this.intents;
    const rows = m.rows(st);
    // IntentPainter.setup: over the half of the board that is always empty in an editor session (no opponent), so the
    // panel never covers the units it annotates; while a HOLD waits for its objective it shrinks to its status line
    panel.dataset.dock = playerZoneHalf(st, 1) === 'bottom' ? 'top' : 'bottom';
    panel.classList.toggle('binding', m.awaitingObjectiveFor !== '');
    panel.innerHTML = `<div class="ip-title">INTENTS — what each unit is for</div>
      <div class="ip-body">
        <ul id="intent-unit-list" role="listbox">${rows.map((r) => `<li role="option" data-unit="${esc(r.unit)}" tabindex="0"${r.unit === m.selectedUnit ? ' class="selected" aria-selected="true"' : ''}>${esc(r.label)}</li>`).join('')}</ul>
        <div class="ip-verbs">
          <div class="ip-grid">${VERB_BUTTONS.map((b) => `<button data-verb-button="${b.id}" title="${esc(b.tooltip)}"${b.fields === 'hold' && m.awaitingObjectiveFor !== '' ? ' class="armed"' : ''}>${esc(b.text)}</button>`).join('')}</div>
          <button data-verb-button="IntentVerbClear" title="Remove this unit's intent — it goes back to the AI's own judgement.">Clear intent</button>
          <p id="intent-status">${esc(m.status)}</p>
          ${m.awaitingObjectiveFor !== '' ? '<button data-verb-button="IntentCancelHold">Cancel</button>' : ''}
        </div>
      </div>`;
  }

  #onPainterClick(e: Event): void {
    const t = e.target as HTMLElement;
    const st = this.h.state();
    const li = t.closest('li[data-unit]') as HTMLElement | null;
    if (li) this.intents.select(st, li.dataset.unit ?? '');
    const b = t.closest('button[data-verb-button]') as HTMLElement | null;
    if (b) {
      const id = b.dataset.verbButton;
      if (id === 'IntentVerbClear') this.intents.clear(st);
      else if (id === 'IntentCancelHold') this.intents.cancelHold(st);
      else {
        const v = VERB_BUTTONS.find((x) => x.id === id);
        if (v?.fields === 'hold') this.intents.beginHold(st);
        else if (v) this.intents.setEarmark(st, v.fields as Dict);
      }
    }
    if (li || b) this.update();
  }

  /** HOLD binding: a press on the board (board px through the SVG's CTM) while the painter waits for an objective. */
  #boardClicks(): void {
    const host = this.h.root.querySelector('#board-host') as HTMLElement | null;
    // pointerdown in the capture phase: the board re-renders on its own pointerdown (no click follows), and a pick of
    // the objective must not also select whatever unit stands there
    host?.addEventListener('pointerdown', (e) => {
      if (this.intents.awaitingObjectiveFor === '') return;
      const svg = host.querySelector('svg') as SVGSVGElement | null;
      const ctm = svg?.getScreenCTM();
      if (!svg || !ctm) return;
      const ev = e as MouseEvent;
      const p = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(ctm.inverse());
      this.h.log(`Plan Editor: board click at (${p.x.toFixed(0)}, ${p.y.toFixed(0)}) px while binding HOLD for ${this.intents.awaitingObjectiveFor}`);
      if (this.intents.clickBoard(this.h.state(), p.x, p.y)) {
        e.stopPropagation();
        e.preventDefault();
        this.update();
      }
    }, true);
  }
}

/** Which half of the board (top / bottom) a player's deployment zone sits in. */
export function playerZoneHalf(state: Dict, player: number): 'top' | 'bottom' {
  const board = (state.board ?? {}) as Dict;
  const zones = Array.isArray(board.deployment_zones) ? (board.deployment_zones as Dict[]) : [];
  const zone = zones.find((z) => Number(z.player) === player);
  const poly = Array.isArray(zone?.poly) ? (zone.poly as Array<{ y?: number }>) : [];
  if (poly.length === 0) return 'top';
  const cy = poly.reduce((a, p) => a + Number(p.y ?? 0), 0) / poly.length;
  return cy > 30 ? 'bottom' : 'top'; // board.deployment_zones[].poly is in inches; the board is 60" tall
}

/**
 * IntentOverlay._draw as a board host layer (board px, over the units, no pointer events). The markup is a function of
 * the BoardView so a badge is kept inside the board whatever its size (default 44" x 60" = 1760 x 2400 px).
 */
export function intentBadgesLayer(badges: readonly IntentBadge[]): BoardLayer {
  return { id: 'intent-badges', slot: 'over-units', units: 'px', svg: (v: { widthPx: number; heightPx: number }) => intentBadgesSvg(badges, v.widthPx, v.heightPx) };
}

/** The badge markup for a board of `widthPx` x `heightPx`. */
export function intentBadgesSvg(badges: readonly IntentBadge[], widthPx = 1760, heightPx = 2400): string {
  const f1 = (n: number): string => (Math.round(n * 10) / 10).toString();
  const out: string[] = ['<g id="intent-badges" pointer-events="none" font-family="system-ui,sans-serif">'];
  for (const b of badges) {
    out.push(`<g data-intent-badge="${esc(b.unit)}" data-text="${esc(b.text)}">`);
    if (b.linkTo) {
      out.push(`<line x1="${f1(b.at.x)}" y1="${f1(b.at.y)}" x2="${f1(b.linkTo.x)}" y2="${f1(b.linkTo.y)}" stroke="rgba(255,214,89,0.75)" stroke-width="8" stroke-dasharray="30 20"/>`);
      out.push(`<circle cx="${f1(b.linkTo.x)}" cy="${f1(b.linkTo.y)}" r="16" fill="rgba(255,214,89,0.75)"/>`);
    }
    // IntentOverlay draws 15 px text in a 26 px box 46 px above the centroid at the editor camera's zoom; the web board
    // is fitted to the screen (a fifth of that scale on a laptop), so the badge is sized in board px to stay readable.
    // The text is held to the box (textLength) so wide glyphs cannot spill out of it.
    const fs = 44;
    const h = 70;
    const textW = b.text.length * fs * 0.66;
    const w = textW + 36;
    // kept on the board: below the unit when above it would leave the top edge
    const x = Math.min(Math.max(b.at.x - w / 2, 4), widthPx - 4 - w);
    const above = b.at.y - 110 - h / 2;
    const y = above >= 4 ? above : Math.min(b.at.y + 110 - h / 2, heightPx - 4 - h);
    out.push(`<rect x="${f1(x)}" y="${f1(y)}" width="${f1(w)}" height="${h}" rx="8" fill="rgba(26,20,10,0.92)" stroke="rgba(255,214,89,0.95)" stroke-width="5"/>`);
    out.push(`<text x="${f1(x + w / 2)}" y="${f1(y + h / 2)}" font-size="${fs}" font-weight="700" text-anchor="middle" dominant-baseline="central" textLength="${f1(textW)}" lengthAdjust="spacingAndGlyphs" fill="rgb(255,235,184)">${esc(b.text)}</text></g>`);
  }
  out.push('</g>');
  return out.join('');
}
