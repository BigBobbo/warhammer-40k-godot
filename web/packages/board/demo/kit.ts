// The board inside @w40k/ui-kit's HUD (plan Phase 5.5, contract agreed with Y5):
// mountHud owns the layout; BoardUI draws into hud.boardSlot and puts its own
// control panel in the "Controls" tab (hud.boardPanelSlot). The ui-kit panels
// never dispatch: their actions come back through onAction and run on the
// board's session (BoardUI.run), so the board, its history / undo and the
// panels stay one game. Prompts are the ui-kit's (pending window, phase offers,
// decision_required events, result follow-ups); the board's own are off.
import { mountHud, requestFromEvent, requestFromResult } from '@w40k/ui-kit';
import type { Hud, LogEntry, UiModel } from '@w40k/ui-kit';
import { availableActionsFor } from '../src/actions.ts';
import { BoardUI } from '../src/interact.ts';
import type { BoardSession } from '../src/session.ts';
import type { BoardMoveSpec } from '../src/interact.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
type Dict = { [key: string]: any };

export function mountKit(host: HTMLElement, session: BoardSession, caption: () => string): { ui: BoardUI; hud: Hud; setSession(s: BoardSession): void } {
  let s = session;
  const log: LogEntry[] = [];
  const available = (ctx: never, state: Dict) => availableActionsFor(ctx, state).actions;
  // eslint-disable-next-line prefer-const -- model()/refresh read it (ui?.…) before mountHud returns and it is assigned
  let ui: BoardUI;
  const model = (): UiModel => ({ ctx: s.ctx, state: s.state, viewer: Number(s.state.meta?.active_player ?? 1), log, selectedUnitId: ui?.selected || null, available: available as never });
  const syncLog = (): void => {
    log.length = 0;
    s.history.forEach((h, i) => {
      const r = h.recorded as Dict;
      log.push({ seq: i + 1, round: Number(s.state.meta?.battle_round ?? 0), phase: Number(s.state.meta?.phase ?? 0), player: Number(r.player ?? 0), type: String(r.type ?? ''), text: String(r._log_text ?? r.type ?? ''), actorUnitId: String(r.actor_unit_id ?? r.unit_id ?? '') || undefined });
    });
    const last = log[log.length - 1];
    if (last && Array.isArray(ui?.lastResult?.dice)) last.dice = ui.lastResult!.dice as Dict[];
  };
  const hud = mountHud(host, { ctx: s.ctx, state: s.state, viewer: 1, log, available: available as never }, {
    onAction: (a) => {
      // host-side sentinels (a "no" that dispatches nothing; back to the menu)
      if (String((a as Dict).type ?? '').startsWith('__UI_')) {
        hud.prompt(null);
        return;
      }
      ui.run(a as Dict);
    },
    onSelectUnit: (u) => ui.select(u ?? ''),
    onHighlight: (ids) => ui.setHighlights(ids),
    // a 'board' prompt (pile in / consolidate / disembark): the board drafts, the ui-kit confirms
    onBoardMove: (m) => ui?.beginMove((m ?? null) as BoardMoveSpec | null),
  }, { boardPanel: true, tab: 'controls' });
  const refresh = (): void => {
    syncLog();
    hud.update(model());
    // a decision raised by the last step (decision_required events), else what the result asks for
    const ev = (s.lastEvents ?? []).find((e) => e?.type === 'decision_required' && e.kind !== 'stratagem_window');
    const req = (ev ? requestFromEvent(s.ctx, s.state, ev, available as never) : null) ?? (ui.lastAction ? requestFromResult(s.state, ui.lastAction as never, ui.lastResult ?? undefined) : null);
    hud.prompt(req && req.options.some((o) => s.validate(o.action as Dict).valid) ? req : null);
  };
  ui = new BoardUI({ board: hud.boardSlot, panel: hud.boardPanelSlot!, session: s, caption, hud: false, prompts: false, onChange: refresh, onSelect: () => hud.update(model()), onDraft: (d) => void hud.setDraft(d) });
  refresh();
  return {
    ui,
    hud,
    setSession(next) {
      s = next;
      ui.setSession(next);
      refresh();
    },
  };
}
