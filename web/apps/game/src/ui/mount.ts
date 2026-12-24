// The board inside @w40k/ui-kit's HUD (the contract Z2 and Y5 agreed, as in
// packages/board/demo/kit.ts): mountHud owns the layout; BoardUI draws into
// hud.boardSlot and puts its control panel in the "Controls" tab. The ui-kit panels
// never dispatch: their actions come back through onAction and run on the board's
// session. Over the net the session is a NetBoardSession (the seat this screen plays);
// hot-seat swaps the session when the device changes hands.
import { abilityLogEntries, formationsRequest, logEntryFromDispatch, mountHud, noteEntry, pendingRequests, requestFromEvent, requestFromResult } from '@w40k/ui-kit';
import type { DecisionRequest, Hud, LogEntry, UiModel } from '@w40k/ui-kit';
import { Phase } from '@w40k/engine/state';
import { availableActionsFor } from '@w40k/board/actions';
import { BoardUI } from '@w40k/board/interact';
import type { BoardMoveSpec } from '@w40k/board/interact';
import type { BoardSession } from '@w40k/board/session';
// the web Combat Calc's attack math (apps/calc/src/engine.mjs, aliased in vite.config.mjs): the HUD's Mathhammer tab
import { simulate } from '@w40k/calc-engine';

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
  // dialogs BoardUI draws itself (board/attack-dialog.ts: FightController's AttackAssignmentDialog): the HUD skips its own form
  const BOARD_DIALOGS: readonly string[] = ['AttackAssignmentDialog'];
  // eslint-disable-next-line prefer-const -- the model/handlers closures read `ui` before it is assigned (const would hit the TDZ), as in board/demo/kit.ts
  let ui: BoardUI;
  const model = (): UiModel => ({ ctx: s.ctx, state: s.state, viewer: seat, log, selectedUnitId: ui?.selected || null, available: available as never });
  // The HUD's Game Log / Dice tabs (Godot's GameEventLog + the dice log): one entry per step of the session's history,
  // from what the session kept with the step (HistoryEntry.log: its events, its phase result's dice, the round / phase
  // after it), so a step that arrived while this screen showed the other seat (hot-seat) is complete too:
  // - the step's text: a stratagem use named (ui-kit logEntryFromDispatch: the engine's useLogText, the CP spent from
  //   the players' CP before it, when the step is seen as it arrives) and its Game Log lines (free abilities, codex
  //   rules: game_log events);
  // - its dice (ProcessResult.dice: hit / wound / save blocks, charge and advance rolls): the Dice tab and the entry;
  // - the round / phase it was taken in (the previous step's, i.e. the state before it), so the log groups it there;
  // - the passive-ability lines its events carry (GameEventLog.add_ability_entry, C1: entering a phase), their own
  //   'ability' entries after it (GameLogPanel's Abilities filter, off by default);
  // and the players' notes (GameLogPanel's note box -> GameEventLog.add_player_note), after the step they follow.
  const named = new Map<number, string>();
  const notes: Array<{ after: number; entry: LogEntry }> = [];
  const startMeta = { round: Number(s.state.meta?.battle_round ?? 0), phase: Number(s.state.meta?.phase ?? 0) };
  // A room's notes (Y1, @w40k/net: NetClient.sendNote / notes; Godot NetworkManager.send_log_note -> log_note_received,
  // every seat, kept for a rejoin): each placed after the step it followed (its room seq, against the client's last
  // seq). Duck-typed: a client without sendNote keeps the local path.
  type NoteClient = { sendNote(text: string): boolean; notes?: ReadonlyArray<{ player: number; text: string; seq: number; n: number }>; seq?: number };
  const noteClient = (): NoteClient | null => {
    const c = (s as unknown as { client?: Partial<NoteClient> }).client;
    return c !== undefined && typeof c.sendNote === 'function' ? (c as NoteClient) : null;
  };
  const roomNotes = (): Array<{ after: number; entry: LogEntry }> => {
    const c = noteClient();
    if (c === null || !Array.isArray(c.notes)) return [];
    const last = Number(c.seq ?? -1);
    return c.notes.flatMap((n) => {
      const after = Math.max(0, Math.min(s.history.length, s.history.length - (last - Number(n.seq))));
      const entry = noteEntry(after, s.state as never, Number(n.player), String(n.text));
      return entry === null ? [] : [{ after, entry }];
    });
  };
  const syncLog = (): void => {
    log.length = 0;
    const all = [...notes, ...roomNotes()];
    const pushNotes = (after: number): void => {
      for (const n of all) if (n.after === after) log.push(n.entry);
    };
    pushNotes(0);
    let before = s.history.length > 0 && s.history[0].log === undefined ? { round: Number(s.state.meta?.battle_round ?? 0), phase: Number(s.state.meta?.phase ?? 0) } : startMeta;
    s.history.forEach((h, i) => {
      const r = h.recorded as Dict;
      const sl = h.log;
      const after = sl ? { round: sl.round, phase: sl.phase } : { round: Number(s.state.meta?.battle_round ?? 0), phase: Number(s.state.meta?.phase ?? 0) };
      log.push({
        seq: i + 1,
        round: before.round,
        phase: before.phase,
        player: Number(r.player ?? 0),
        type: String(r.type ?? ''),
        text: named.get(i + 1) ?? stepText(i + 1, r, sl?.events) ?? String(r._log_text ?? r.type ?? ''),
        actorUnitId: String(r.actor_unit_id ?? r.unit_id ?? '') || undefined,
        dice: sl?.dice && sl.dice.length > 0 ? [...sl.dice] as Dict[] : undefined,
      });
      if (sl) log.push(...abilityLogEntries(i + 1, { meta: { battle_round: after.round, phase: after.phase } } as never, sl.events));
      pushNotes(i + 1);
      before = after;
    });
  };
  // A step's own Game Log lines (and its stratagem use named): not the passive-ability lines, which are their own entries.
  const ownLines = (events: readonly Dict[] | undefined): boolean => (events ?? []).some((e) => e?.type === 'stratagem_used' || (e?.type === 'game_log' && e.entry_type !== 'ability'));
  const stepText = (n: number, a: Dict, events: readonly Dict[] | undefined, before?: unknown): string | undefined => {
    if (!ownLines(events)) return undefined;
    const entry = logEntryFromDispatch(n, s.state as never, { success: true, phase: Number(s.state.meta?.phase ?? 0), action: a as never, events: events ?? [] }, a as never, { ctx: s.ctx, before: before as never });
    return entry?.text;
  };
  // The step seen as it arrives: its stratagem's CP read from the players' CP before it (the session keeps no CP history).
  let seenSteps = s.history.length;
  let cpBefore: Dict = structuredClone((s.state.players ?? {}) as Dict);
  const nameStep = (): void => {
    const n = s.history.length;
    if (n === seenSteps + 1) {
      const h = s.history[n - 1];
      const events = (h.log?.events ?? s.lastEvents ?? []) as Dict[];
      const text = stepText(n, h.recorded as Dict, events, { ...s.state, players: cpBefore });
      if (text !== undefined) named.set(n, text);
    }
    seenSteps = n;
    cpBefore = structuredClone((s.state.players ?? {}) as Dict);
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
    // GameLogPanel's note box -> Main._on_log_note_submitted -> GameEventLog.add_player_note ("P<n> note: …"): the
    // note goes in after the last step, from the seat at this screen
    onNote: (text) => {
      // a room: send it (the room broadcasts it back to every seat, this one included); else the local Game Log
      const c = noteClient();
      if (c !== null) {
        c.sendNote(text);
        return;
      }
      const entry = noteEntry(s.history.length, s.state as never, seat, text);
      if (entry === null) return;
      notes.push({ after: s.history.length, entry });
      syncLog();
      hud.update(model());
    },
  }, { boardPanel: true, tab: 'controls', skipDialogs: BOARD_DIALOGS, simulate: simulate as never });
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
  // A Command Re-roll (or free ability re-roll) the phase's offers do not list: MovementPhase / ChargePhase hold it in
  // their locals and Godot opens CommandRerollDialog from the dispatch result, which a net session does not keep (nor a
  // reload). Built from the room's decision data as ui-kit's own awaiting_reroll prompt (requestFromResult).
  const rerollRequest = (ev: Dict): DecisionRequest | null => {
    if (ev.kind !== 'command_reroll' && ev.kind !== 'ability_reroll') return null;
    const data = (ev.data ?? {}) as Dict;
    const rc = (data.roll_context ?? {}) as Dict;
    const uid = String(data.unit_id ?? rc.unit_id ?? '');
    const req = requestFromResult(s.state, { type: 'REROLL_PROMPT', actor_unit_id: uid, player: Number(ev.player ?? seat) } as never, { awaiting_reroll: true });
    if (req === null) return null;
    if (ev.kind === 'ability_reroll') {
      // the free re-roll's own answers (USE_ / DECLINE_ABILITY_REROLL), Godot's label with the ability's name
      const name = String(rc.free_ability_name ?? data.ability_name ?? 'ability');
      req.options = req.options.map((o) => ({ ...o, label: `${name} — Free Re-roll`, action: { ...(o.action as Dict), type: 'USE_ABILITY_REROLL' } as never }));
      if (req.decline) req.decline = { ...req.decline, action: { ...(req.decline.action as Dict), type: 'DECLINE_ABILITY_REROLL' } as never };
    }
    // a free re-roll offered through the Command Re-roll (MovementPhase: Waaagh! on an Advance roll): no CP, Godot's label
    const free = String(rc.free_ability_name ?? '');
    if (ev.kind === 'command_reroll' && free !== '') req.options = req.options.map((o) => ({ ...o, label: `${free} — Free Re-roll` }));
    if (typeof rc.context_text === 'string' && rc.context_text !== '') req.body = `${rc.context_text}\n${req.body ?? ''}`;
    return req;
  };
  const refresh = (): void => {
    nameStep();
    syncLog();
    formations = formationsFor();
    if (formations !== null) {
      // hud.update re-mounts the prompt it holds: give it the form first
      hud.prompt(formations);
      hud.update(model());
      return;
    }
    hud.update(model());
    // the prompt's event: the last result's, else (after a reload / rejoin, the result long gone) the room's open
    // decision for this seat, which the room re-sends on every hello (a Command Re-roll left unanswered before a reload
    // otherwise had no prompt and the game could not go on)
    const open = [...((s as unknown as { client?: { decisions?: Map<string, { kind: string; player: number; data: Dict }> } }).client?.decisions?.values() ?? [])]
      .filter((d) => d.kind !== 'stratagem_window' && Number(d.player) === seat)
      .map((d) => ({ type: 'decision_required', kind: d.kind, player: d.player, data: d.data }) as Dict);
    const ev = (s.lastEvents ?? []).find((e) => e?.type === 'decision_required' && e.kind !== 'stratagem_window' && Number(e.player ?? 0) === seat) ?? open[0];
    let req = (ev ? requestFromEvent(s.ctx, s.state, ev, available as never) : null) ?? (ev ? rerollRequest(ev) : null) ?? (ui.lastAction ? requestFromResult(s.state, ui.lastAction as never, ui.lastResult ?? undefined) : null);
    // Two seats' prompts open at once (P2's Beacon pick while P1's War Cry window waits): requestFromEvent has no
    // dialog for every kind (secondary_interaction) and falls back to the FIRST pending request — the other seat's
    // window, shown here as "Waiting for Player 1" while the room waits on this seat. This seat's own prompt wins.
    if (ev && (req === null || req.player !== seat)) req = pendingRequests(s.ctx, s.state, available as never).find((r) => r.player === seat) ?? req;
    // the board renders its own AttackAssignmentDialog (Godot's dialog): the HUD's form would sit over it (phone)
    if (req && BOARD_DIALOGS.includes(req.dialog)) req = null;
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
