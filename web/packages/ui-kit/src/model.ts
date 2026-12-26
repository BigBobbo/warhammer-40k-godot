// The contract every panel shares (agreed with @w40k/board, session Z2):
//   UiModel  — what the host passes in (engine ctx + state, the seat the UI is
//              for, the log it keeps, the selection);
//   UiEvents — what panels hand back (engine actions to dispatch, selection,
//              hover); panels never dispatch themselves;
//   Panel    — a mounted panel: update(model) re-renders, destroy() unmounts.
// Each panel module has three layers: a pure view model built through engine
// queries (no rules copied), a pure HTML renderer (snapshot-testable) and a
// mount that wires DOM events through data-uk-* attributes.

import type { Action, EngineContext } from '@w40k/engine/core';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
export type Dict = { [key: string]: any };
export type State = Dict;

/** One entry of the game log the host keeps (from dispatch results, or rebuilt from a recording). */
export interface LogEntry {
  /** Monotonic index (action index in a recording). */
  seq: number;
  round: number;
  phase: number;
  player: number;
  /** Engine action type (DECLARE_CHARGE, SHOOT, ...) or a pseudo type for phase changes (PHASE). */
  type: string;
  /** Human text: Godot's _log_text, else the AI description, else a summary of the action. */
  text: string;
  actorUnitId?: string;
  /** Dice blocks from the dispatch result (ProcessResult.dice): context, rolls, total, successes... */
  dice?: Dict[];
  /** The Game Log filter category (log.ts LOG_FILTERS key: 'note', 'ability', ...); else derived from the text (log.ts logCategory). */
  category?: string;
  /**
   * A card's body lines (GameLogPanel._make_ai_thinking_block_card, e.g. GameEventLog.add_ai_turn_summary's per-phase
   * breakdown): the entry renders as a card — its text the bold header, these lines behind a details toggle (open).
   */
  details?: readonly string[];
}

export interface UiModel {
  ctx: EngineContext;
  state: State;
  /** The seat the UI is for (1 | 2): "your" / "opponent" wording and prompt ownership. */
  viewer: number;
  log?: readonly LogEntry[];
  selectedUnitId?: string | null;
  /** The phase's available actions, when the host has its own table (default: the engine's per-phase functions, phase-bar.ts PHASE_AVAILABLE_ACTIONS). */
  available?(ctx: EngineContext, state: State): Dict[];
  /**
   * A game the host has ended outside the engine (the room's game_over: concede, turn timeout, disconnect; Godot
   * NetworkManager.game_over -> Main._on_network_game_over). meta.game_ended covers the engine's own end.
   */
  gameOver?: { winner?: number; reason?: string } | null;
  /** The game's VP timeline (vp-timeline.ts vpTimelineFromSteps: Main._vp_timeline_history), for the HUD's VP Timeline panel. */
  vpTimeline?: readonly import('./vp-timeline.ts').VpTimelineEntry[];
}

/** The game is over: the engine ended it (meta.game_ended) or the host did (UiModel.gameOver). Nothing is asked or offered then. */
export function isGameOver(model: Pick<UiModel, 'state' | 'gameOver'>): boolean {
  return model.state?.meta?.game_ended === true || (model.gameOver !== undefined && model.gameOver !== null);
}

/** The winner of an ended game (0 = draw / unknown): the host's verdict first, else meta.winner. */
export function gameOverWinner(model: Pick<UiModel, 'state' | 'gameOver'>): number {
  return Number(model.gameOver?.winner ?? model.state?.meta?.winner ?? 0);
}

export interface UiEvents {
  /** An engine action to dispatch (stratagem use, prompt answer, phase end...). */
  onAction?(action: Action): void;
  /** A card / strip / log click: the host forwards it to the board (selection + camera). */
  onSelectUnit?(unitId: string | null): void;
  onHover?(unitId: string | null): void;
  /** Units the board should highlight (e.g. a stratagem's eligible targets); null clears (BoardUI.setHighlights). */
  onHighlight?(unitIds: readonly string[] | null): void;
  /** A 'board' prompt option became active (forms.ts BoardMove): the board enters drag mode for it; null ends it. */
  onBoardMove?(move: import('./forms.ts').BoardMove | null): void;
  /**
   * Auto Pile In / Auto Consolidate (PileInDialog.gd:77, ConsolidateDialog.gd:96 -> FightController.auto_pile_in_movements /
   * auto_consolidate_movements): the host's solver for a pile-in / consolidate move (the AI's, @w40k/ai). Returns the
   * draft (BoardDraft keys: model index, "<char_unit_id>:<index>" for attached characters); {} or null when no model
   * moves. Without it the prompt shows no Auto button.
   */
  autoMove?(move: import('./forms.ts').BoardMove): import('./forms.ts').BoardDraft | null;
  /** The prompt made the move's draft itself (Auto, Reset Positions: {}): the board shows it as the drafted move (ghosts). */
  onMoveDraft?(draft: import('./forms.ts').BoardDraft): void;
  /** The Game Log's note box (GameLogPanel.note_submitted): the trimmed text; the host adds log.ts noteEntry() (and sends it to the peer). */
  onNote?(text: string): void;
  /** "Examine Board" on a reactive window (ReactiveDecisionUI): the window is folded to its "Back to the … decision" bar; the host keeps board clicks blocked (looking is not acting). */
  onExamine?(on: boolean, decision: string | null): void;
  /** A short notice (Main._show_toast: "Finish the open stratagem decision first (Player 2)"). */
  onNotice?(text: string): void;
  /**
   * The prompt's footprint over the board changed (open, close, resize; null when none is shown, or while it is hidden
   * for a board pick): client px. The HUD also sets --uk-prompt-h on its root and dispatches a bubbling
   * 'uk-prompt-rect' CustomEvent with the same detail (the board listens at document level: its overlay-aware fit).
   */
  onPromptRect?(rect: { top: number; bottom: number; left: number; right: number } | null): void;
  /**
   * "Pick on board" (CommandController._begin_board_pick): the prompt is hidden and the board arms a pick over
   * `eligible` (Z2's BoardUI.beginBoardPick takes this object as is). Without it the prompts show no "Pick on board".
   */
  boardPick?(pick: import('./prompt.ts').BoardPickRequest): void;
  /** Disarm a pick the prompt started (its request went away): BoardUI.endBoardPick(true). */
  endBoardPick?(): void;
  /**
   * ArmyPanel's row swatch / label field ([data-uk-unit-visual]): the host opens its colour picker
   * (UnitColorPickerPopup) or Custom Label dialog for the unit, at `at` (client px, beside the button).
   */
  onUnitVisuals?(unitId: string, kind: 'color' | 'label', at: { x: number; y: number }): void;
}

export interface Panel {
  readonly el: HTMLElement;
  update(model: UiModel): void;
  destroy(): void;
}

export function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

/** Godot's numbers come as floats (6.0): show integers without ".0". */
export function num(v: unknown): string {
  if (v === null || v === undefined || v === '') return '–';
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

export const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Mount `render(model)` into a fresh element under `host`, re-rendered on
 * update(). Clicks on [data-uk-action] elements hand `actions[index]` to
 * events.onAction; [data-uk-unit] elements select / hover a unit;
 * [data-uk-toggle] toggles a class on the panel root (tabs, expanders).
 */
export function mountPanel<V>(
  host: HTMLElement,
  cls: string,
  build: (model: UiModel) => V,
  render: (view: V) => { html: string; actions: readonly Action[]; highlight?: { [key: string]: readonly string[] }; then?: { [i: number]: readonly Action[] } },
  model: UiModel,
  events: UiEvents = {},
): Panel & { view(): V } {
  const doc = host.ownerDocument;
  const el = doc.createElement('section');
  el.className = `uk-panel ${cls}`;
  host.appendChild(el);
  let actions: readonly Action[] = [];
  let then: { [i: number]: readonly Action[] } = {};
  let highlight: { [key: string]: readonly string[] } = {};
  let current: V;
  const paint = (m: UiModel): void => {
    current = build(m);
    const r = render(current);
    actions = r.actions;
    then = r.then ?? {};
    highlight = r.highlight ?? {};
    el.innerHTML = r.html;
  };
  const target = (e: Event, attr: string): HTMLElement | null => {
    const t = e.target as HTMLElement | null;
    return t && typeof t.closest === 'function' ? (t.closest(`[${attr}]`) as HTMLElement | null) : null;
  };
  const onClick = (e: Event): void => {
    const a = target(e, 'data-uk-action');
    if (a !== null && !a.hasAttribute('disabled')) {
      const i = Number(a.getAttribute('data-uk-action'));
      if (Number.isInteger(i) && i >= 0 && i < actions.length) {
        events.onAction?.(actions[i]);
        for (const f of then[i] ?? []) events.onAction?.(f);
      }
      return;
    }
    const t = target(e, 'data-uk-toggle');
    if (t !== null) {
      const name = t.getAttribute('data-uk-toggle') ?? '';
      const tab = t.getAttribute('data-uk-tab');
      if (tab !== null) {
        el.setAttribute(`data-${name}`, tab);
      } else el.classList.toggle(name);
      return;
    }
    const vis = target(e, 'data-uk-unit-visual');
    if (vis !== null) {
      const kind = vis.getAttribute('data-uk-unit-visual') === 'label' ? 'label' : 'color';
      const r = vis.getBoundingClientRect();
      events.onUnitVisuals?.(vis.getAttribute('data-uk-unit-id') ?? '', kind, { x: Math.round(r.right + 8), y: Math.round(r.top) });
      return;
    }
    const u = target(e, 'data-uk-unit');
    if (u !== null) events.onSelectUnit?.(u.getAttribute('data-uk-unit') || null);
  };
  const onOver = (e: Event): void => {
    const u = target(e, 'data-uk-unit');
    if (u !== null) events.onHover?.(u.getAttribute('data-uk-unit') || null);
    const h = target(e, 'data-uk-highlight');
    if (h !== null) events.onHighlight?.(highlight[h.getAttribute('data-uk-highlight') ?? ''] ?? null);
  };
  const onOut = (e: Event): void => {
    if (target(e, 'data-uk-unit') !== null) events.onHover?.(null);
    if (target(e, 'data-uk-highlight') !== null) events.onHighlight?.(null);
  };
  el.addEventListener('click', onClick);
  el.addEventListener('mouseover', onOver);
  el.addEventListener('mouseout', onOut);
  paint(model);
  return {
    el,
    update: paint,
    view: () => current,
    destroy() {
      el.removeEventListener('click', onClick);
      el.removeEventListener('mouseover', onOver);
      el.removeEventListener('mouseout', onOut);
      el.remove();
    },
  };
}

/** A button wired to actions[index] (mountPanel's click handler). */
export function actionButton(index: number, label: string, opts: { cls?: string; disabled?: boolean; title?: string; highlight?: string } = {}): string {
  const attrs = [`type="button"`, `class="uk-btn${opts.cls ? ' ' + opts.cls : ''}"`, `data-uk-action="${index}"`];
  if (opts.disabled) attrs.push('disabled');
  if (opts.title) attrs.push(`title="${esc(opts.title)}"`);
  if (opts.highlight) attrs.push(`data-uk-highlight="${esc(opts.highlight)}"`);
  return `<button ${attrs.join(' ')}>${esc(label)}</button>`;
}

/** Collects actions while rendering: push() returns the index a button refers to. */
export class ActionList {
  readonly list: Action[] = [];
  /** actions sent right after list[i] (Godot sends several in one click: DISCARD_SECONDARY then END_SCORING) */
  readonly then: { [i: number]: readonly Action[] } = {};
  push(a: Action, then?: readonly Action[]): number {
    this.list.push(a);
    if (then !== undefined && then.length > 0) this.then[this.list.length - 1] = then;
    return this.list.length - 1;
  }
}

export function unitLabel(state: State, unitId: string): string {
  const u = state?.units?.[unitId];
  return String(u?.meta?.display_name ?? u?.meta?.name ?? unitId);
}
