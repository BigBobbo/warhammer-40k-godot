// The board inside @w40k/ui-kit's HUD (the contract Z2 and Y5 agreed, as in
// packages/board/demo/kit.ts): mountHud owns the layout; BoardUI draws into
// hud.boardSlot and puts its control panel in the "Controls" tab. The ui-kit panels
// never dispatch: their actions come back through onAction and run on the board's
// session. Over the net the session is a NetBoardSession (the seat this screen plays);
// hot-seat swaps the session when the device changes hands.
import { rollOffNotice } from '../core/rolloff.ts';
import { normRotation } from '@w40k/board/rotate';
import { mountActionBar } from './action-bar.ts';
import { mountZoomButtons } from './zoom-buttons.ts';
import type { ZoomButtons } from './zoom-buttons.ts';
import { loadAiData, RELEASES } from './data.ts';
import { abilityLogEntries, formationsRequest, logEntryFromDispatch, mountHud, noteEntry, pendingRequests, requestFromEvent, requestFromResult, vpTimelineFromSteps } from '@w40k/ui-kit';
import type { DecisionRequest, HotkeyBinding, Hud, LogEntry, UiModel, VpTimelineEntry } from '@w40k/ui-kit';
import { Phase } from '@w40k/engine/state';
import { gameBindings } from '@w40k/ui-kit';
import { availableActionsFor } from '@w40k/board/actions';
import { decisionAnswers, decisionLabel } from '@w40k/board/flows';
import { BoardUI } from '@w40k/board/interact';
import type { BoardMoveSpec } from '@w40k/board/interact';
import type { BoardSession } from '@w40k/board/session';
// the web Combat Calc's attack math (apps/calc/src/engine.mjs, aliased in vite.config.mjs): the HUD's Mathhammer tab
import { simulate } from '@w40k/calc-engine';
import { autoFightMoveDraft } from '@w40k/ai/move/auto-fight-move';
import type { AiData } from '@w40k/ai';

type Dict = { [key: string]: unknown };

export interface Mounted {
  ui: BoardUI;
  hud: Hud;
  /** Show another seat's session (hot-seat handoff). */
  setSession(s: BoardSession, viewer: number): void;
  /** Redraw after a server message. */
  refresh(): void;
  /** Extra game-log entries from the host (e.g. the AI turn summary cards, ai-turns-view.ts), merged by seq. */
  setExtraLog(f: (() => readonly LogEntry[]) | null): void;
  /** The key bindings in play: the player's, with rotate_board per GODOT DEFECT Y5-UI-V (the hotkey card shows these). */
  bindings: readonly HotkeyBinding[];
}

/**
 * mountBoard options. origin: a line pinned at the top of the game log (a game started from a what-if branch:
 * GameConfig.origin). isAiSeat: the game's AI seats (AI4's K suggestion does not re-ask for their decisions;
 * BoardUIOptions.isAiSeat). readOnly (the replay viewer, Godot ReplayUI): the board and HUD show the state; no form,
 * prompt or action is offered.
 */
export interface MountOptions {
  readOnly?: boolean;
  origin?: string;
  isAiSeat?: (player: number) => boolean;
  /** BoardUIOptions.autoAssignSingleTarget (a tutorial lesson's boot.auto_assign_single_target: false). */
  autoAssignSingleTarget?: boolean;
  /** The player's key bindings (Settings › Controls, KeybindingManager; null / absent: Godot's defaults). */
  bindings?: readonly HotkeyBinding[] | null;
}

export function mountBoard(host: HTMLElement, session: BoardSession, viewer: number, caption: () => string, opts: MountOptions = {}): Mounted {
  let s = session;
  let seat = viewer;
  const log: LogEntry[] = [];
  const origin = opts.origin;
  // the origin line's round / phase / player: where the game started (pinned once, not the game's current ones; Y1)
  const originAt = { round: Number(session.state.meta?.battle_round ?? 0), phase: Number(session.state.meta?.phase ?? 0), player: Number(session.state.meta?.active_player ?? 0) };
  const available = (ctx: never, state: Dict) => (opts.readOnly ? [] : availableActionsFor(ctx, state).actions);
  // dialogs BoardUI draws itself (board/attack-dialog.ts: FightController's AttackAssignmentDialog): the HUD skips its own form
  const BOARD_DIALOGS: readonly string[] = ['AttackAssignmentDialog'];
  // eslint-disable-next-line prefer-const -- the model/handlers closures read `ui` before it is assigned (const would hit the TDZ), as in board/demo/kit.ts
  let ui: BoardUI;
  // The room's verdict (game_over: concede, turn timeout, disconnect; Godot NetworkManager.game_over) for ui-kit's
  // UiModel.gameOver (Y5 9666c088e): the phase bar, the Stratagems pane and the prompts go inert as on meta.game_ended.
  const roomGameOver = (): { winner: number; reason: string } | null => (s as unknown as { client?: { gameOver?: { winner: number; reason: string } | null } }).client?.gameOver ?? null;
  // The VP Timeline (Main._vp_timeline_history, T-099): the steps' victory_points_scored events, each in the round it
  // was played in (the state before it), rebuilt when the history grows.
  let vpCache: { n: number; list: readonly VpTimelineEntry[] } = { n: -1, list: [] };
  const vpTimeline = (): readonly VpTimelineEntry[] => {
    if (vpCache.n === s.history.length) return vpCache.list;
    let round = startMeta.round;
    const steps = s.history.map((h) => {
      const step = { round, events: (h.log?.events ?? []) as Dict[] };
      if (h.log) round = h.log.round;
      return step;
    });
    vpCache = { n: s.history.length, list: vpTimelineFromSteps(steps) };
    return vpCache.list;
  };
  // The player's bindings with rotate_board per GODOT DEFECT Y5-UI-V (ui-kit hotkeys.ts gameBindings): the board, the HUD and the hotkey card.
  const bindings = gameBindings(s.ctx, opts.bindings);
  const model = (): UiModel => {
    const m: UiModel = { ctx: s.ctx, state: s.state, viewer: seat, log, selectedUnitId: ui?.selected || null, available: available as never, vpTimeline: vpTimeline() };
    const over = roomGameOver();
    return over === null ? m : Object.assign(m, { gameOver: over });
  };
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
  let extraLog: (() => readonly LogEntry[]) | null = null;
  const syncLog = (): void => {
    log.length = 0;
    if (origin) log.push({ seq: 0, ...originAt, type: 'NOTE', text: origin });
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
    // the host's own entries (fractional seq: after the step they follow)
    if (extraLog !== null) {
      log.push(...extraLog());
      log.sort((a, b) => a.seq - b.seq);
    }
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
  // Auto Pile In / Auto Consolidate (PileInDialog.gd:77 -> FightController.auto_pile_in_movements): the AI's solver
  // (AI2 @w40k/ai/move/auto-fight-move) with ai_config.json's overrides, as AIDecisionMaker reads them; until the
  // data is in, the solver's defaults.
  let aiData: AiData | undefined;
  loadAiData().then((d) => { aiData = d; }, (e) => console.warn('[game mount] AI data not loaded: Auto Pile In uses the solver defaults', e));
  // A phone on its side (ui-kit layout 'landscape'): a board taller than wide is shown lying down, on top of the player's
  // own turn of it, which is what is kept
  let zoom: ZoomButtons | null = null;
  const sideTurn = (): number => {
    const size = ((s.state.board as Dict | undefined)?.size ?? {}) as Dict;
    return hud.layout() === 'landscape' && Number(size.height ?? 60) > Number(size.width ?? 44) ? 90 : 0;
  };
  const turnBoard = (): void => {
    ui?.setRotation(savedRotation() + sideTurn());
    zoom?.sync();
  };
  const hud = mountHud(host, model(), {
    onAction: (a) => {
      if (opts.readOnly) return;
      if (String((a as Dict).type ?? '').startsWith('__UI_')) {
        hud.prompt(null);
        return;
      }
      // (debug) what a prompt press does: the seat shown, the session's in-flight state, its open room decisions
      const sd = s as unknown as { pending?: boolean; openDecisions?(): Array<{ kind: string; responses: string[] }> };
      console.info(`[game] prompt press P${seat}: ${String((a as Dict).type)} (player ${String((a as Dict).player ?? '-')}); pending ${String(sd.pending ?? false)}; decisions ${JSON.stringify((sd.openDecisions?.() ?? []).map((d) => `${d.kind}:${d.responses.join('|')}`))}`);
      const ok = ui.run(a as Dict);
      if (!ok) console.info(`[game] prompt press P${seat}: ${String((a as Dict).type)} not sent (${String(ui.error ?? '')})`);
    },
    onSelectUnit: (u) => {
      ui.select(u ?? '');
      // (a phone: a unit picked in the army list is looked at on the board, not under the sheet)
      if (hud.el.getAttribute('data-uk-tab-active') === 'army') hud.sheet(false);
    },
    // ArmyPanel's row swatch / label field -> the board's UnitColorPickerPopup / Custom Label dialog (row 68)
    onUnitVisuals: (u, kind, at) => {
      console.info(`[game] army strip: ${kind} of ${u}`);
      if (kind === 'color') ui.openColorPicker(u, at.x, at.y);
      else ui.openLabelDialog(u, at.x, at.y);
    },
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
    autoMove: (m) => {
      if (m.kind !== 'pile_in' && m.kind !== 'consolidate') return null;
      // the live state (this seat's copy), never one captured at mount
      const d = autoFightMoveDraft(s.ctx, s.state as never, m.kind, m.unitId, m.player, { data: aiData, forcedObjectiveId: m.objective ?? '' });
      console.info(`[game mount] Auto ${m.kind} ${m.unitId}: ${Object.keys(d).length} model(s)${aiData ? '' : ' (solver defaults)'}`);
      return d;
    },
    onMoveDraft: (d) => void ui?.loadMoveDraft(d),
    // Godot's "Skip Overwatch" HUD toggle starts ON (Main.tscn AutoDeclineOverwatch button_pressed = true; coordinator
    // 2026-12-24: match Godot). Y1: keep the player's choice in settings via onSkipOverwatch.
  }, { boardPanel: true, tab: 'controls', onLayout: () => turnBoard(), skipDialogs: BOARD_DIALOGS, simulate: simulate as never, skipOverwatch: true, bindings });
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
    if (opts.readOnly) return null;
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
  // Roll-offs (Godot's RollOffDialog shows both dice and "TIED"): the web rolls from a button in the panel, and a tie
  // left that button as it was, as if the press had been ignored
  let rollsSeen = s.history.length;
  const sayRollOff = (): void => {
    const n = s.history.length;
    const last = s.lastResults?.[0];
    const type = String(last?.action?.type ?? '');
    if (n > rollsSeen && /^ROLL_OFF_/.test(type)) {
      const text = rollOffNotice((last?.result ?? {}) as Dict);
      if (text !== '') hud.notice(text);
    }
    rollsSeen = n;
  };
  const refresh = (): void => {
    nameStep();
    syncLog();
    sayRollOff();
    zoom?.sync();
    formations = formationsFor();
    if (formations !== null) {
      // hud.update re-mounts the prompt it holds: give it the form first
      hud.prompt(formations);
      hud.update(model());
      return;
    }
    hud.update(model());
    if (opts.readOnly) {
      hud.prompt(null);
      return;
    }
    // the prompt's event: the last result's, else (after a reload / rejoin, the result long gone) the room's open
    // decision for this seat, which the room re-sends on every hello (a Command Re-roll left unanswered before a reload
    // otherwise had no prompt and the game could not go on)
    const open = [...((s as unknown as { client?: { decisions?: Map<string, { kind: string; player: number; data: Dict }> } }).client?.decisions?.values() ?? [])]
      .filter((d) => d.kind !== 'stratagem_window' && Number(d.player) === seat)
      .map((d) => ({ type: 'decision_required', kind: d.kind, player: d.player, data: d.data }) as Dict);
    const ev = (s.lastEvents ?? []).find((e) => e?.type === 'decision_required' && e.kind !== 'stratagem_window' && Number(e.player ?? 0) === seat) ?? open[0];
    // the defender's reactive stratagem while being shot (ShootingController.gd:3682-3765) from the room's decision: in
    // hot-seat / online the defender's seat never had the attacker's CONFIRM_TARGETS result, so the prompt never showed
    // and the shot waited on that seat for good (Z1, 2026-12-23)
    const reactive = (e: Dict): DecisionRequest | null => (e.kind === 'reactive_stratagem' ? requestFromResult(s.state, { type: 'CONFIRM_TARGETS' } as never, { ...((e.data ?? {}) as Dict), reactive_stratagem_opportunity: true }, s.ctx) : null);
    let req = (ev ? requestFromEvent(s.ctx, s.state, ev, available as never) : null) ?? (ev ? rerollRequest(ev) : null) ?? (ev ? reactive(ev) : null) ?? (ui.lastAction ? requestFromResult(s.state, ui.lastAction as never, ui.lastResult ?? undefined, s.ctx) : null);
    // Two seats' prompts open at once (P2's Beacon pick while P1's War Cry window waits): requestFromEvent has no
    // dialog for every kind (secondary_interaction) and falls back to the FIRST pending request — the other seat's
    // window, shown here as "Waiting for Player 1" while the room waits on this seat. This seat's own prompt wins.
    if (ev && (req === null || req.player !== seat)) req = pendingRequests(s.ctx, s.state, available as never).find((r) => r.player === seat) ?? req;
    // any other decision the room waits on from this seat that the HUD has no dialog for (a melee defender's saves in
    // hot-seat / online: the attacker's result never reached this seat): the board's own answers for it
    // (flows.decisionAnswers, its room-decision rows), so the game cannot stall on it (Z1, 2026-12-23)
    if (ev && (req === null || req.player !== seat)) req = roomRequest(ev) ?? req;
    // the board renders its own AttackAssignmentDialog (Godot's dialog): the HUD's form would sit over it (phone)
    if (req && BOARD_DIALOGS.includes(req.dialog)) req = null;
    // a board-placement option (DisembarkDialog's set-up, 'board' variant) is valid once the board drafts positions: its
    // base action (CONFIRM_DISEMBARK with no positions yet) is not, so it is let through on its board spec
    hud.prompt(req && req.options.some((o) => (o as { board?: unknown }).board !== undefined || s.validate(o.action as Dict).valid) ? req : null);
  };
  const roomRequest = (e: Dict): DecisionRequest | null => {
    const d = { kind: String(e.kind ?? ''), player: Number(e.player ?? 0), data: (e.data ?? {}) as Dict };
    const answers = decisionAnswers((a) => s.validate(a), availableActionsFor(s.ctx as never, s.state).actions as Dict[], d, s.state);
    if (answers.length === 0) return null;
    return { key: `room:${d.kind}`, dialog: 'RoomDecision', variant: 'choose', player: d.player, title: decisionLabel(d.kind), options: answers.map((a, i) => ({ id: String(i), label: String(a.description ?? a.type), action: a as never, tone: 'primary' })) };
  };
  let shownUnit = '';
  ui = new BoardUI({ board: hud.boardSlot, panel: hud.boardPanelSlot!, session: s, caption, hud: false, prompts: false, onChange: refresh, onSelect: () => {
      hud.update(model());
      // desktop: another unit picked, its panel comes back into view (the column may be down at the log)
      if (ui.selected !== shownUnit) {
        shownUnit = ui.selected;
        const side = hud.el.querySelector<HTMLElement>('.uk-hud-side');
        if (side && !hud.el.classList.contains('uk-phone')) side.scrollTop = 0;
      }
      zoom?.sync();
    }, onDraft: (d) => void hud.setDraft(d), rotation: savedRotation() + sideTurn(), onRotate: (deg) => saveRotation(normRotation(deg - sideTurn())), touchLens: true, bindings,
    // K / "Suggest (K)": the AI's suggestion for this seat (Godot AISuggestionOverlay); the AI data loads on the first ask
    aiData: loadAiData,
    // an AI test case's game_version (AISuggestionTestCases._game_version: version_history.json releases[0])
    gameVersion: RELEASES[0]?.version ?? '',
    ...(opts.isAiSeat ? { isAiSeat: opts.isAiSeat } : {}),
    ...(opts.autoAssignSingleTarget === false ? { autoAssignSingleTarget: false } : {}) });
  // the panel's developer lines (state hash, action types): out of the player's sight unless the address has ?debug
  hud.el.classList.toggle('uk-debug', new URLSearchParams(globalThis.location?.search ?? '').has('debug'));
  if (!opts.readOnly) mountActionBar(hud);
  zoom = mountZoomButtons(ui, hud.boardSlot);
  refresh();
  return {
    ui,
    hud,
    bindings,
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
    setExtraLog(f) {
      extraLog = f;
      refresh();
    },
  };
}

// The board view's turn (the Board button / V; @w40k/board rotate.ts): this device's choice, kept for the next game.
// View only: the game, its saves and the other seat never see it.
const ROTATION_KEY = 'w40k-board-rot';
function savedRotation(): number {
  try {
    return Number(globalThis.localStorage?.getItem(ROTATION_KEY) ?? 0) || 0;
  } catch {
    return 0;
  }
}
function saveRotation(deg: number): void {
  try {
    globalThis.localStorage?.setItem(ROTATION_KEY, String(deg));
  } catch {
    // (no storage: the turn lasts this page)
  }
  console.log(`[game] board view rotation ${deg}° (kept on this device)`);
}
