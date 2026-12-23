// The board inside @w40k/ui-kit's HUD (the contract Z2 and Y5 agreed, as in
// packages/board/demo/kit.ts): mountHud owns the layout; BoardUI draws into
// hud.boardSlot and puts its control panel in the "Controls" tab. The ui-kit panels
// never dispatch: their actions come back through onAction and run on the board's
// session. Over the net the session is a NetBoardSession (the seat this screen plays);
// hot-seat swaps the session when the device changes hands.
import { mountHud, requestFromEvent, requestFromResult } from '@w40k/ui-kit';
import type { Hud, LogEntry, UiModel } from '@w40k/ui-kit';
import { availableActionsFor } from '@w40k/board/actions';
import { BoardUI } from '@w40k/board/interact';
import type { BoardMoveSpec } from '@w40k/board/interact';
import type { BoardSession } from '@w40k/board/session';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
type Dict = { [key: string]: any };

export interface Mounted {
  ui: BoardUI;
  hud: Hud;
  /** Show another seat's session (hot-seat handoff). */
  setSession(s: BoardSession, viewer: number): void;
  /** Redraw after a server message. */
  refresh(): void;
}

export function mountBoard(host: HTMLElement, session: BoardSession, viewer: number, caption: () => string): Mounted {
  let s = session;
  let seat = viewer;
  const log: LogEntry[] = [];
  const available = (ctx: never, state: Dict) => availableActionsFor(ctx, state).actions;
  // eslint-disable-next-line prefer-const -- the model/handlers closures read `ui` before it is assigned (const would hit the TDZ), as in board/demo/kit.ts
  let ui: BoardUI;
  const model = (): UiModel => ({ ctx: s.ctx, state: s.state, viewer: seat, log, selectedUnitId: ui?.selected || null, available: available as never });
  const syncLog = (): void => {
    log.length = 0;
    s.history.forEach((h, i) => {
      const r = h.recorded as Dict;
      log.push({ seq: i + 1, round: Number(s.state.meta?.battle_round ?? 0), phase: Number(s.state.meta?.phase ?? 0), player: Number(r.player ?? 0), type: String(r.type ?? ''), text: String(r._log_text ?? r.type ?? ''), actorUnitId: String(r.actor_unit_id ?? r.unit_id ?? '') || undefined });
    });
  };
  const hud = mountHud(host, model(), {
    onAction: (a) => {
      if (String((a as Dict).type ?? '').startsWith('__UI_')) {
        hud.prompt(null);
        return;
      }
      ui.run(a as Dict);
    },
    onSelectUnit: (u) => ui.select(u ?? ''),
    onHighlight: (ids) => ui.setHighlights(ids),
    onBoardMove: (m) => ui?.beginMove((m ?? null) as BoardMoveSpec | null),
  }, { boardPanel: true, tab: 'controls' });
  const refresh = (): void => {
    syncLog();
    hud.update(model());
    const ev = (s.lastEvents ?? []).find((e) => e?.type === 'decision_required' && e.kind !== 'stratagem_window' && Number(e.player ?? 0) === seat);
    const req = (ev ? requestFromEvent(s.ctx, s.state, ev, available as never) : null) ?? (ui.lastAction ? requestFromResult(s.state, ui.lastAction as never, ui.lastResult ?? undefined) : null);
    hud.prompt(req && req.options.some((o) => s.validate(o.action as Dict).valid) ? req : null);
  };
  ui = new BoardUI({ board: hud.boardSlot, panel: hud.boardPanelSlot!, session: s, caption, hud: false, prompts: false, onChange: refresh, onSelect: () => hud.update(model()), onDraft: (d) => void hud.setDraft(d) });
  refresh();
  return {
    ui,
    hud,
    setSession(next, v) {
      s = next;
      seat = v;
      ui.setSession(next);
      refresh();
    },
    refresh() {
      ui.render();
      refresh();
    },
  };
}
