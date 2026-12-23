// The board inside @w40k/ui-kit's HUD (the contract Z2 and Y5 agreed, as in
// packages/board/demo/kit.ts): mountHud owns the layout; BoardUI draws into
// hud.boardSlot and puts its control panel in the "Controls" tab. The ui-kit panels
// never dispatch: their actions come back through onAction and run on the board's
// session. Over the net the session is a NetBoardSession (the seat this screen plays);
// hot-seat swaps the session when the device changes hands.
import { formationsRequest, mountHud, requestFromEvent, requestFromResult } from '@w40k/ui-kit';
import type { DecisionRequest, Hud, LogEntry, UiModel } from '@w40k/ui-kit';
import { Phase } from '@w40k/engine/state';
import { availableActionsFor } from '@w40k/board/actions';
import { BoardUI } from '@w40k/board/interact';
import type { BoardMoveSpec } from '@w40k/board/interact';
import type { BoardSession } from '@w40k/board/session';

type Dict = { [key: string]: unknown };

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
  // Godot's FormationsDeclarationDialog (Main.gd:10518-10805): the declaring seat's Battle Formations form, mounted
  // while the FORMATIONS phase waits on it. The HUD re-mounts its prompt on every update, so the form's picks are
  // kept in the request it is given (a change of a row's dropdown writes `assign.selected`).
  let formations: DecisionRequest | null = null;
  host.addEventListener('change', (e) => {
    const t = e.target as HTMLSelectElement | null;
    const row = t?.getAttribute?.('data-uk-assign');
    if (row == null || formations?.assign === undefined) return;
    formations.assign.selected = { ...(formations.assign.selected ?? {}), [row]: t!.value };
  });
  const formationsFor = (): DecisionRequest | null => {
    if (Number(s.state.meta?.phase) !== Phase.FORMATIONS || Number(s.state.meta?.active_player) !== seat) return null;
    const req = formationsRequest(s.ctx, s.state as never, seat);
    // The form's pre-check dispatches its whole sequence on a copy; past CONFIRM_FORMATIONS the phase moves on to the
    // roll-offs, which need dice a network client does not hold (SeedSource throws): no local verdict then, the room
    // validates the actions it receives (and a refusal comes back as a rejection).
    const problem = req?.assign?.problem;
    if (req?.assign && problem) {
      req.assign.problem = (map) => {
        try {
          return problem(map);
        } catch {
          return null;
        }
      };
    }
    // the same seat's form rebuilt (after a codex row's action, or a server message): its picks carry over where the row still exists
    if (req?.assign && formations?.key === req.key && formations.assign) {
      const rows = new Set(req.assign.rows.map((r) => r.id));
      const kept = Object.fromEntries(Object.entries(formations.assign.selected ?? {}).filter(([r]) => rows.has(r)));
      req.assign.selected = { ...(req.assign.selected ?? {}), ...kept };
    }
    return req;
  };
  const refresh = (): void => {
    syncLog();
    formations = formationsFor();
    if (formations !== null) {
      // hud.update re-mounts the prompt it holds: give it the form first
      hud.prompt(formations);
      hud.update(model());
      return;
    }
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
