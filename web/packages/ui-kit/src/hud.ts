// The game HUD: every panel mounted in one responsive layout around a board
// slot the host (@w40k/board) fills. Desktop: phase bar on top, army strip on
// the left, board in the middle, a side column (unit card, stratagems,
// secondaries, log / dice tabs) on the right, the prompt floating over the
// board. Phone (container narrower than 760px): phase bar on top, the board,
// the action bar (the host's next actions + the End button) and the tabs. A tab
// slides its panel up over the board's lower part, a second tap closes it; the
// prompt docks over the action bar. One update(model) re-renders all.

import { mountDiceLog, mountGameLog } from './log.ts';
import type { Action } from '@w40k/engine/core';
import { esc, isGameOver } from './model.ts';
import type { Dict, Panel, UiEvents, UiModel } from './model.ts';
import { mountArmyStrip, mountPhaseBar, phaseActions } from './phase-bar.ts';
import { BS_ROLL_NOW, BS_ROLL_REST, mountPrompt, pendingRequests, shownTo, skipOverwatch } from './prompt.ts';
import { getUntestedBattleShockUnits } from '@w40k/engine/phases/command';
import { Phase } from '@w40k/engine/state';
import { endPhaseRequest, mayStillSwap } from './endphase.ts';
import type { DecisionRequest, PromptPickState } from './prompt.ts';
import type { BoardDraft } from './forms.ts';
import { mountSecondaries } from './secondaries.ts';
import { PANEL_USE, mountStratagems } from './stratagems.ts';
import { stratagemPanelNext, stratagemPanelRoute } from './stratagem-panel.ts';
import type { StratagemPanelRoute } from './stratagem-panel.ts';
import { SHEET_PIN_KEY } from './sheet-pin.ts';
import { mountUnitCard } from './unit-card.ts';
import { mountMathhammerPanel } from './mathhammer.ts';
import type { Simulate } from './mathhammer.ts';
import { HOTKEY_BINDINGS, hotkeyActions, keyDisplay } from './hotkeys.ts';
import { weaponRangePanelHtml, weaponRangeRows } from './weapon-ranges.ts';
import type { HotkeyBinding } from './hotkeys.ts';
import { PANEL_TOGGLE_KEYS, reservesPanelHtml, reservesPanelView } from './panel-toggles.ts';
import { vpTimelinePanelHtml } from './vp-timeline.ts';
import { DICE_DISPLAY_DURATION, DICE_FADE_DURATION, animateDice, diceRollHtml, diceRollView } from './dice-roll.ts';
import { hudLayout } from './layout.ts';
import type { HudLayout } from './layout.ts';
import { BANNER_HOLD, BANNER_SLIDE_IN, BANNER_SLIDE_OUT, phaseBannerHtml, phaseBannerView } from './phase-banner.ts';
import { chargeStatusHtml, chargeStatusView } from './charge-status.ts';

export const HUD_TABS = ['controls', 'unit', 'army', 'stratagems', 'missions', 'log', 'dice', 'calc'] as const;
export type HudTab = (typeof HUD_TABS)[number];

/** One button of the phone's action bar. */
export interface HudAction {
  key: string;
  label: string;
  tone: 'primary' | 'plain' | 'icon';
  disabled: boolean;
  press(): void;
}

/** The action bar's width holds this many buttons beside the End button; the rest are behind "More" (the Controls sheet). */
export const HUD_MAX_ACTIONS = 4;

export interface Hud {
  readonly el: HTMLElement;
  /** Where the host mounts the board canvas. */
  readonly boardSlot: HTMLElement;
  /** With opts.boardPanel: where the host mounts the board's own control panel (BoardUI opts.panel), the "Controls" tab. */
  readonly boardPanelSlot: HTMLElement | null;
  readonly panels: {
    phaseBar: Panel;
    army: Panel;
    unit: Panel;
    stratagems: Panel;
    secondaries: Panel;
    log: Panel;
    dice: Panel;
    /** With opts.simulate: the Mathhammer pane. */
    calc?: ReturnType<typeof mountMathhammerPanel>;
    prompt: ReturnType<typeof mountPrompt>;
  };
  update(model: UiModel): void;
  /** A short notice over the board (Main._show_toast), gone after 3 s. */
  notice(text: string): void;
  /** Show a specific request (host-raised confirmations); null returns to the state's own pending requests. */
  prompt(req: DecisionRequest | null | undefined): void;
  /** Show a tab's pane (on a phone its sheet opens). */
  tab(name: HudTab): void;
  /** The layout now (layout.ts); it follows the window (opts.onLayout says when it changes). */
  layout(): HudLayout;
  /** Phone: open / close the sheet over the board (no argument: whether it is open). Always false on a desktop. */
  sheet(open?: boolean): boolean;
  /** Phone: the action bar's buttons and the line over it (why a move cannot end, what to tap next). */
  setActions(actions: readonly HudAction[], note?: string, noteTone?: 'bad' | 'info'): void;
  /** The VP Timeline panel (Main._toggle_vp_timeline_panel, V): toggle, or set with `on`; returns whether it is open. */
  vpTimeline(on?: boolean): boolean;
  /** The key table the HUD's keys follow (Settings > Controls; default KeybindingManager's). */
  setBindings(bindings: readonly HotkeyBinding[]): void;
  /** S / M / U: hide or show a pane (desktop), or switch to its tab and back (phone). */
  togglePane(name: HudTab): void;
  /** P: the Reserves panel over the board (null closes). */
  overlay(name: 'reserves' | null): void;
  /** The Weapon Range Comparison panel (Main._toggle_weapon_range_comparison_panel, weapon_range_panel): toggle or set. */
  weaponRanges(on?: boolean): boolean;
  /** The board's current draft for the active board move (null resets); returns the engine's verdict. */
  setDraft(draft: BoardDraft | null): { valid: boolean; errors: string[] } | null;
  destroy(): void;
}

const TAB_LABELS: { [k in HudTab]: string } = { controls: 'Controls', unit: 'Unit', army: 'Army', stratagems: 'Stratagems', missions: 'Missions', log: 'Log', dice: 'Dice', calc: 'Mathhammer' };

export function mountHud(host: HTMLElement, model: UiModel, events: UiEvents = {}, opts: { /** the HUD changed its layout (a phone turned on its side) */ onLayout?: (layout: HudLayout) => void; boardSlot?: HTMLElement; boardPanel?: boolean; tab?: HudTab; /** ask Godot's End-Phase question first (endphase.ts); default true */ confirmEndPhase?: boolean; /** the board's staged charge move (APPLY_CHARGE_MOVE) for the "Confirm your charge move first" prompt */ stagedChargeMove?: () => Action | null; /** dialogs the host renders itself (its board): pendingRequests of these are not shown, e.g. ["AttackAssignmentDialog"] */ skipDialogs?: readonly string[]; /** the Combat Calc's simulate (a package does not import an app): adds the Mathhammer tab (MathhammerUI, H) */ simulate?: Simulate; /** Godot's "Skip Overwatch" HUD toggle (Main.tscn: ON by default) — its starting state; the host keeps it (onSkipOverwatch). Default false. */ skipOverwatch?: boolean; /** the toggle changed (the host stores it) */ onSkipOverwatch?: (on: boolean) => void; /** the player's key bindings (Settings › Controls; default Godot's) for the HUD's own keys (V, H) */ bindings?: readonly HotkeyBinding[] } = {}): Hud {
  const doc = host.ownerDocument;
  const root = doc.createElement('div');
  root.className = 'uk-hud';
  root.setAttribute('data-uk-tab-active', opts.tab ?? 'unit');
  root.innerHTML = `<div class="uk-hud-top"></div>
<aside class="uk-hud-left" data-uk-tabpane="army"></aside>
<main class="uk-hud-board"></main>
<aside class="uk-hud-side">
  <nav class="uk-tabs" role="tablist"><button type="button" class="uk-sheet-close" data-uk-sheet-close aria-label="Close the panel">▾</button>${HUD_TABS.filter((t) => (t !== 'controls' || opts.boardPanel) && (t !== 'calc' || opts.simulate)).map((t) => `<button type="button" role="tab" class="uk-tab" data-uk-hud-tab="${t}">${TAB_LABELS[t]}</button>`).join('')}</nav>
  ${opts.boardPanel ? '<div class="uk-hud-pane uk-hud-controls" data-uk-tabpane="controls"></div>' : ''}
  <div class="uk-hud-pane" data-uk-tabpane="unit"></div>
  <div class="uk-hud-pane uk-hud-army-sheet" data-uk-tabpane="army"></div>
  <div class="uk-hud-pane" data-uk-tabpane="stratagems"></div>
  <div class="uk-hud-pane" data-uk-tabpane="missions"></div>
  <div class="uk-hud-pane uk-hud-logs" data-uk-tabpane="log"></div>
  <div class="uk-hud-pane uk-hud-logs" data-uk-tabpane="dice"></div>
  ${opts.simulate ? '<div class="uk-hud-pane uk-hud-logs" data-uk-tabpane="calc"></div>' : ''}
</aside>
<div class="uk-hud-acts" role="toolbar" aria-label="Actions"><div class="uk-acts-row"></div><div class="uk-acts-note" role="status" aria-live="polite" hidden></div></div>
<div class="uk-hud-prompt"></div>
<section class="uk-panel uk-vp-timeline" role="dialog" aria-label="VP Timeline" hidden></section>
<section class="uk-panel uk-weapon-ranges" role="dialog" aria-label="Weapon Range Comparison" hidden></section>
<div class="uk-phase-banner" role="status" aria-live="polite" hidden></div>
<div class="uk-hud-toast" role="status" aria-live="polite" hidden></div>
<div class="uk-hud-overlay" hidden></div>`;
  host.appendChild(root);
  const q = (sel: string): HTMLElement => root.querySelector(sel) as HTMLElement;
  const boardMain = q('.uk-hud-board');
  const boardSlot = opts.boardSlot ?? doc.createElement('div');
  boardSlot.classList.add('uk-board-slot');
  boardMain.appendChild(boardSlot);

  let current = model;
  // The phase bar's End button: Godot's End-Phase gate first (endphase.ts), then the END_* action.
  const barEvents: UiEvents = {
    ...events,
    onAction(a) {
      const ask = opts.confirmEndPhase !== false && /^END_/.test(String(a.type)) ? endPhaseRequest(current.ctx, current.state, a, { stagedChargeMove: opts.stagedChargeMove?.() ?? null }) : null;
      if (ask !== null) hud.prompt(ask);
      else events.onAction?.(a);
    },
  };
  // Prompt answers: a host-side cancel (__UI_CANCEL__) closes the prompt; a prompt raised from the state (the
  // drawn-missions review's Continue) stays dismissed until its key changes.
  const dismissed = new Set<string>();
  let remounting = false;
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  // Dialogs the host's board renders itself (e.g. the board's AttackAssignmentDialog port): not raised here too.
  const skip = new Set<string>(opts.skipDialogs ?? []);
  // A host-ended game (UiModel.gameOver: concede, timeout) asks nothing more, as meta.game_ended does in phaseRequests.
  // Skip Overwatch (Main.gd:16354-16366): FIRE OVERWATCH dropped from the viewer's windows; a window left empty is
  // declined at once, once per window (a re-render before the answer lands does not send it twice).
  let skipOw = opts.skipOverwatch === true;
  const autoDeclined = new Set<string>();
  /** Skip Overwatch on one request: the request to show (null: none), declining a FIRE OVERWATCH-only window once. */
  const skipOw1 = (r0: DecisionRequest, viewer: number): DecisionRequest | null => {
    // only the deciding player's screen answers (another seat's window shows as "Waiting for Player N"; a hot-seat
    // decline sent from the mover's screen before the handoff was refused and never retried)
    if (!skipOw || r0.player !== viewer) return r0;
    const { req: r, decline } = skipOverwatch(r0);
    if (decline === null) return r;
    if (!autoDeclined.has(r0.key)) {
      autoDeclined.add(r0.key);
      console.info(`[ui-kit hud] Skip Overwatch is ON — FIRE OVERWATCH dropped from ${r0.key}; nothing else offered: declined for Player ${r0.player}`);
      queueMicrotask(() => events.onAction?.(decline));
    }
    return null;
  };
  const pickPrompt = (m: UiModel): DecisionRequest | null => {
    if (isGameOver(m)) return null;
    const pending = pendingRequests(m.ctx, m.state, m.available);
    // a window that is no longer open is forgotten: its key (window:<window_id>) comes back with the next turn's
    // window, which must be declined again (else it stays open, unanswered and unshown, from the 2nd time on)
    for (const k of [...autoDeclined]) {
      if (!pending.some((r) => r.key === k)) {
        autoDeclined.delete(k);
        console.debug(`[ui-kit hud] Skip Overwatch: ${k} answered — its next opening is declined again`);
      }
    }
    for (const r0 of pending) {
      if (dismissed.has(r0.key) || skip.has(r0.dialog) || !shownTo(r0, m.viewer)) continue;
      const r = skipOw1(r0, m.viewer);
      if (r !== null) return r;
    }
    return null;
  };
  // The Stratagem panel's Use (Main._on_stratagem_panel_use_requested): a prompt chain, the use, or a toast.
  const runPanel = (route: StratagemPanelRoute): void => {
    if (route.kind === 'prompt') hud.prompt(route.request);
    else if (route.kind === 'use') {
      hud.prompt(null);
      events.onAction?.(route.action);
    } else {
      hud.prompt(null);
      // Main: the pending-window refusal is a toast (_show_toast); "no eligible friendly unit / enemy target" is only
      // a print() (Main.gd:16065-16273), so nothing shows on screen for it.
      if (route.kind === 'refused') hud.notice(route.text);
      else console.info(`[ui-kit] S panel: ${route.text}`);
    }
  };
  const panelEvents: UiEvents = {
    ...events,
    onAction(a) {
      if (a.type === PANEL_USE) runPanel(stratagemPanelRoute(current.ctx, current.state, Number(a.player ?? current.viewer), String(a.stratagem_id ?? '')));
      else events.onAction?.(a);
    },
  };
  // Battle-shock roll call (CommandController): "Roll the rest for me" sends the remaining BATTLE_SHOCK_TESTs one per
  // update (a Command Re-roll pause is declined so the roll stands, _on_bs_auto_resolve_requested); "Roll them now"
  // ends the Command phase once no test is left and nothing else is asked (start_battle_shock_sequence end_phase_after).
  let bsRollRest = false;
  let bsEndAfter = false;
  let bsLastKey = '';
  const autoBattleShock = (m: UiModel): void => {
    if (!bsRollRest && !bsEndAfter) return;
    if (Number(m.state.meta?.phase) !== Phase.COMMAND || isGameOver(m)) {
      bsRollRest = false;
      bsEndAfter = false;
      return;
    }
    const acts = phaseActions(m.ctx, m.state, m.available);
    const mine = (a: Action): boolean => Number(a.player ?? m.state.meta?.active_player ?? 0) === m.viewer;
    const untested = (getUntestedBattleShockUnits(m.state as never) as unknown[]).length;
    let next: Action | null = null;
    if (bsRollRest) {
      next = (acts.find((a) => a.type === 'DECLINE_COMMAND_REROLL' && mine(a as Action)) ?? acts.find((a) => a.type === 'BATTLE_SHOCK_TEST' && mine(a as Action)) ?? null) as Action | null;
      if (next === null) bsRollRest = false;
    }
    // Main._on_battle_shock_sequence_finished: END_COMMAND once the roll call is over (no test left, no Command Re-roll
    // question open), whatever else the phase shows
    if (next === null && bsEndAfter && untested === 0 && !acts.some((a) => a.type === 'DECLINE_COMMAND_REROLL')) {
      const end = acts.find((a) => a.type === 'END_COMMAND') as Action | undefined;
      if (end !== undefined) {
        bsEndAfter = false;
        next = { ...end, player: Number(end.player ?? m.state.meta?.active_player ?? m.viewer) };
        // the end of the Command phase is when a secondary card may be swapped: ask instead of ending it
        if (mayStillSwap(m.ctx, m.state, Number(next.player))) {
          const req = endPhaseRequest(m.ctx, m.state, next);
          queueMicrotask(() => hud.prompt(req));
          return;
        }
      }
    }
    if (next === null) return;
    // once per state of the roll call (a re-render before the answer lands does not send it twice)
    const key = `${String(next.type)}:${String(next.unit_id ?? next.actor_unit_id ?? '')}:${untested}`;
    if (key === bsLastKey) return;
    bsLastKey = key;
    const send = next;
    console.info(`[ui-kit hud] Battle-shock auto: ${String(send.type)} ${String(send.unit_id ?? '')}`);
    queueMicrotask(() => events.onAction?.(send));
  };
  // "Pick on board": one pick state across the prompt's re-mounts (mountPrompt opts.pickState).
  const pickState: PromptPickState = { picking: null, held: null };
  const promptEvents: UiEvents = {
    ...events,
    onAction(a) {
      const next = stratagemPanelNext(a);
      if (next !== null) {
        runPanel(next);
        return;
      }
      if (a.type === BS_ROLL_NOW) {
        // "▶  Roll them now": the question closes; END_COMMAND follows the last test (autoBattleShock)
        bsEndAfter = true;
        console.info('[ui-kit hud] Battle-shock: roll them now — End Command Phase after the last test');
        hud.prompt(null);
        autoBattleShock(current);
        return;
      }
      if (a.type === BS_ROLL_REST) {
        bsRollRest = true;
        console.info('[ui-kit hud] Battle-shock: roll the rest for me');
        autoBattleShock(current);
        return;
      }
      if (a.type === '__UI_CANCEL__') {
        const key = panels.prompt.request()?.key;
        if (key !== undefined) dismissed.add(key);
        hud.prompt(null);
      } else events.onAction?.(a);
    },
    // Examine Board: the HUD root carries uk-examining while the player looks (the host's board can key off it).
    // The prompt is re-mounted on every update: that is not the player leaving the look (hud.prompt carries it over).
    onExamine(on, decision) {
      if (remounting) return;
      root.classList.toggle('uk-examining', on);
      events.onExamine?.(on, decision);
    },
  };
  // The army strip lives in the left column on desktop and in the sheet on
  // phones: one panel, moved by CSS (the sheet copy shares its element).
  const panels = {
    phaseBar: mountPhaseBar(q('.uk-hud-top'), model, barEvents),
    army: mountArmyStrip(q('.uk-hud-left'), model, events),
    unit: mountUnitCard(q('[data-uk-tabpane="unit"].uk-hud-pane'), model, events),
    stratagems: mountStratagems(q('[data-uk-tabpane="stratagems"]'), model, panelEvents),
    secondaries: mountSecondaries(q('[data-uk-tabpane="missions"]'), model, events),
    log: mountGameLog(q('[data-uk-tabpane="log"]'), model, events),
    dice: mountDiceLog(q('[data-uk-tabpane="dice"]'), model, events),
    ...(opts.simulate ? { calc: mountMathhammerPanel(q('[data-uk-tabpane="calc"]'), model, { simulate: opts.simulate }) } : {}),
    prompt: mountPrompt(q('.uk-hud-prompt'), model, promptEvents, skip.size > 0 || skipOw || isGameOver(model) ? pickPrompt(model) : undefined, { pickState }),
  };
  let promptReq: DecisionRequest | null | undefined;
  // ChargeController's status block (Charges: N completed, M eligible + FAILED CHARGES), on top of the Unit tab in the
  // Charge phase only (charge-status.ts).
  const chargeHost = doc.createElement('div');
  chargeHost.className = 'uk-charge-host';
  const unitPane = q('[data-uk-tabpane="unit"].uk-hud-pane');
  unitPane.insertBefore(chargeHost, unitPane.firstChild);
  const paintCharge = (m: UiModel): void => {
    const v = chargeStatusView(m);
    chargeHost.hidden = v === null;
    chargeHost.innerHTML = v === null ? '' : chargeStatusHtml(v);
  };
  paintCharge(model);
  // The "Skip Overwatch" CheckButton (Main.tscn HUD_Bottom AutoDeclineOverwatch): shown in the Movement phase only at
  // 11e (Main.gd:13225-13232: 15.08's single overwatch timing is the end of the opponent's Movement phase).
  const owToggle = doc.createElement('label');
  owToggle.className = 'uk-skip-overwatch';
  owToggle.title = 'Auto-decline all Fire Overwatch opportunities';
  owToggle.innerHTML = `<input type="checkbox" data-uk-skip-overwatch${skipOw ? ' checked' : ''}> Skip Overwatch`;
  q('.uk-hud-top').appendChild(owToggle);
  const showOwToggle = (m: UiModel): void => void (owToggle.hidden = Number(m.state.meta?.phase) !== Phase.MOVEMENT);
  showOwToggle(model);
  owToggle.addEventListener('change', (e) => {
    skipOw = (e.target as HTMLInputElement).checked;
    console.info(`[ui-kit hud] Skip Overwatch ${skipOw ? 'ON' : 'OFF'}`);
    opts.onSkipOverwatch?.(skipOw);
    hud.prompt(promptReq);
  });
  const sheetArmy = q('.uk-hud-army-sheet');
  let layout: HudLayout = 'desktop';
  const placeArmy = (): void => {
    const view = doc.defaultView;
    const width = root.getBoundingClientRect().width || view?.innerWidth || 1024;
    const next = hudLayout({ width, viewWidth: view?.innerWidth ?? width, viewHeight: view?.innerHeight ?? 900, coarse: view?.matchMedia?.('(pointer: coarse)').matches === true });
    const phone = next !== 'desktop';
    root.classList.toggle('uk-phone', phone);
    root.classList.toggle('uk-land', next === 'landscape');
    if (next !== layout) {
      layout = next;
      console.info(`[ui-kit hud] layout: ${next}`);
      opts.onLayout?.(next);
    }
    const want = phone ? sheetArmy : q('.uk-hud-left');
    if (panels.army.el.parentElement !== want) want.appendChild(panels.army.el);
    if (wrHost.nextElementSibling !== panels.army.el) want.insertBefore(wrHost, panels.army.el);
  };
  // ── the phone's sheet and action bar ──────────────────────────────────
  const isPhone = (): boolean => root.classList.contains('uk-phone');
  let pinned = false;
  try {
    pinned = doc.defaultView?.localStorage?.getItem(SHEET_PIN_KEY) === 'pinned';
  } catch {
    // (no storage)
  }
  let sheetOpen = pinned;
  root.classList.toggle('uk-sheet-pinned', pinned);
  root.classList.toggle('uk-sheet-open', sheetOpen);
  const setSheet = (open: boolean, why: string): void => {
    const next = open || pinned;
    if (next === sheetOpen) return;
    sheetOpen = next;
    root.classList.toggle('uk-sheet-open', next);
    console.info(`[ui-kit hud] phone sheet ${next ? 'opened' : 'closed'} (${why})`);
  };
  const setTab = (name: HudTab): void => {
    root.setAttribute('data-uk-tab-active', name);
    for (const b of root.querySelectorAll('[data-uk-hud-tab]')) b.setAttribute('aria-selected', String(b.getAttribute('data-uk-hud-tab') === name));
  };
  const onTab = (e: Event): void => {
    const el = e.target as HTMLElement | null;
    if (el?.closest?.('[data-uk-sheet-close]')) return setSheet(false, 'close button');
    const t = el?.closest?.('[data-uk-hud-tab]') as HTMLElement | null;
    if (t === null || t === undefined) return;
    const name = t.getAttribute('data-uk-hud-tab') as HudTab;
    if (isPhone() && sheetOpen && root.getAttribute('data-uk-tab-active') === name) setSheet(false, `${name} tapped again`);
    else hud.tab(name);
  };
  const actsRow = q('.uk-acts-row');
  const actsNote = q('.uk-acts-note');
  let acts: readonly HudAction[] = [];
  let actsKey = '';
  const MORE = 'uk-more';
  const paintActs = (note: string, tone: 'bad' | 'info'): void => {
    const main = acts.filter((a) => a.tone !== 'icon');
    const over = main.length > HUD_MAX_ACTIONS;
    const shown = over ? acts.filter((a) => a.tone === 'icon' || main.indexOf(a) < HUD_MAX_ACTIONS - 1) : acts;
    const html = shown.map((a) => `<button type="button" class="uk-act uk-act-${a.tone}" data-uk-act="${esc(a.key)}"${a.disabled ? ' disabled' : ''}><span>${esc(a.label)}</span></button>`).join('')
      + (over ? `<button type="button" class="uk-act uk-act-plain" data-uk-act="${MORE}"><span>More…</span></button>` : '');
    // unchanged buttons stay the same elements: the board's panel is redrawn often, a finger on a button must not lose it
    if (html !== actsKey) {
      actsKey = html;
      actsRow.innerHTML = html;
      root.classList.toggle('uk-has-acts', html !== '');
    }
    if (actsNote.textContent !== note) actsNote.textContent = note;
    actsNote.hidden = note === '';
    actsNote.classList.toggle('uk-bad', tone === 'bad');
  };
  actsRow.addEventListener('click', (e) => {
    const key = (e.target as HTMLElement | null)?.closest?.('[data-uk-act]')?.getAttribute('data-uk-act');
    if (key === MORE) hud.tab('controls');
    else acts.find((a) => a.key === key)?.press();
  });
  const markEnd = (): void => void root.classList.toggle('uk-has-end', panels.phaseBar.el.querySelector('.uk-end') !== null);
  markEnd();
  root.addEventListener('click', onTab);
  const win = doc.defaultView;
  // Main._unhandled_input's panel keys (panel-toggles.ts): toggle_mathhammer (H) shows / hides the Mathhammer pane (back
  // to the tab before it); V the VP Timeline (vp-timeline.ts); S / M / U the Stratagems / Missions / Army panes; C the
  // log's note box; P the Reserves panel over the board. Keys typed into a field, and keys the board took first, are not ours.
  let bindings: readonly HotkeyBinding[] = opts.bindings ?? HOTKEY_BINDINGS;
  let beforeCalc: HudTab = opts.tab ?? 'unit';
  let beforeToggle: HudTab = opts.tab ?? 'unit';
  const hiddenPanes = new Set<HudTab>();
  let overlayName: 'reserves' | null = null;
  const keyOf = (id: string): string => bindings.find((b) => b.id === id)?.key || '—';
  const renderOverlay = (): void => {
    const el = q('.uk-hud-overlay');
    if (overlayName === null) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    el.hidden = false;
    el.innerHTML = reservesPanelHtml(reservesPanelView(current.ctx, current.state, current.viewer), keyOf('toggle_reserves_panel'));
  };
  // The VP Timeline panel (Main._toggle_vp_timeline_panel): an overlay on the right, V toggles it. Godot has no touch
  // affordance for it (its "Board" toolbar key synthesizes V); the Missions tab carries a "VP Timeline" button here
  // (WEB DEVIATION: phones have no V key), and the panel's "Press V to close" line closes it on a tap.
  const vpPanel = q('.uk-vp-timeline');
  const vpHost = doc.createElement('div');
  vpHost.className = 'uk-vpt-open-host';
  vpHost.innerHTML = '<button type="button" class="uk-btn uk-vpt-open" data-uk-vpt-open title="VP Timeline (V)">📈 VP Timeline</button>';
  const missionsPane = q('[data-uk-tabpane="missions"]');
  missionsPane.insertBefore(vpHost, missionsPane.firstChild);
  const paintVp = (m: UiModel): void => {
    if (vpPanel.hidden) return;
    vpPanel.innerHTML = vpTimelinePanelHtml(m.vpTimeline ?? [], root.classList.contains('uk-phone') ? 'Tap to close' : 'Press V to close');
  };
  // The Weapon Range Comparison panel (T-103): its key (weapon_range_panel) is unbound by default, so a button above the
  // army strip opens it too (WEB DEVIATION: Godot has no button).
  const wrPanel = q('.uk-weapon-ranges');
  const wrHost = doc.createElement('div');
  wrHost.className = 'uk-wr-open-host';
  wrHost.innerHTML = '<button type="button" class="uk-btn uk-wr-open" data-uk-wr-open title="Weapon Range Comparison">📏 Weapon ranges</button>';
  const wrKey = (): string => {
    const b = (opts.bindings ?? HOTKEY_BINDINGS).find((x) => x.id === 'weapon_range_panel');
    return b === undefined || b.key === '' ? '' : keyDisplay(b);
  };
  const paintWr = (m: UiModel): void => {
    if (wrPanel.hidden) return;
    wrPanel.innerHTML = weaponRangePanelHtml(weaponRangeRows(m.state), wrKey(), root.classList.contains('uk-phone'));
  };
  root.addEventListener('click', (e) => {
    const t = e.target as HTMLElement | null;
    if (t?.closest?.('[data-uk-vpt-open]')) hud.vpTimeline(true);
    else if (t?.closest?.('[data-uk-vpt-close]')) hud.vpTimeline(false);
    else if (t?.closest?.('[data-uk-wr-open]')) hud.weaponRanges(true);
    else if (t?.closest?.('[data-uk-wr-close]')) hud.weaponRanges(false);
    // (phone: the short badge opens the Reserves panel, P on a keyboard)
    else if (isPhone() && t?.closest?.('[data-uk-reserves]')) hud.overlay('reserves');
  });
  // PhaseTransitionBanner (Main._on_phase_changed): on every phase change after the HUD is up, the banner slides in,
  // holds and slides out (phase-banner.ts; CSS keyframes, none under prefers-reduced-motion), clicks pass through.
  const banner = q('.uk-phase-banner');
  let bannerPhase = Number(model.state?.meta?.phase ?? -1);
  let bannerTimer: ReturnType<typeof setTimeout> | null = null;
  const showBanner = (m: UiModel): void => {
    const v = phaseBannerView(m.state);
    if (bannerTimer !== null) clearTimeout(bannerTimer);
    banner.innerHTML = phaseBannerHtml(v);
    banner.hidden = false;
    banner.classList.remove('uk-pb-show');
    void banner.offsetWidth; // restart the animation (show_phase_banner kills a running tween)
    banner.classList.add('uk-pb-show');
    banner.setAttribute('data-uk-pb-phase', String(v.phase));
    console.info(`[ui-kit hud] PhaseTransitionBanner: ${v.title} (${v.round}) — ${v.rules}`);
    bannerTimer = setTimeout(() => {
      banner.hidden = true;
      banner.classList.remove('uk-pb-show');
      bannerTimer = null;
    }, (BANNER_SLIDE_IN + BANNER_HOLD + BANNER_SLIDE_OUT) * 1000);
    (bannerTimer as unknown as { unref?(): void }).unref?.(); // (a Node test host: the banner never keeps it alive)
  };
  // DiceRollVisual (T5-V1): the newest step's dice, each die on its own, rolling then settling (dice-roll.ts), over the
  // board's top-left corner; it fades out DICE_DISPLAY_DURATION after the last die settles. Only dice that arrive
  // after the HUD is up roll (the history does not).
  const tray = doc.createElement('div');
  tray.className = 'uk-dice-tray';
  tray.hidden = true;
  tray.setAttribute('aria-live', 'polite');
  boardMain.appendChild(tray);
  const lastDiceSeq = (m: UiModel): number => (m.log ?? []).reduce((n, e) => (e.dice && e.dice.length > 0 && e.seq > n ? e.seq : n), 0);
  let diceSeq = lastDiceSeq(model);
  let trayStop: () => void = () => undefined;
  let trayTimer: ReturnType<typeof setTimeout> | null = null;
  const reducedMotion = (): boolean => win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  const showDice = (m: UiModel): void => {
    const seq = lastDiceSeq(m);
    if (seq < diceSeq) diceSeq = seq; // another game / a reload: start over from here
    if (seq <= diceSeq) return;
    diceSeq = seq;
    const entry = [...(m.log ?? [])].reverse().find((e) => e.seq === seq);
    const views = (entry?.dice ?? []).map((b) => diceRollView(b as Dict)).filter((v): v is NonNullable<typeof v> => v !== null).slice(-4);
    if (views.length === 0) return;
    trayStop();
    if (trayTimer !== null) clearTimeout(trayTimer);
    tray.classList.remove('uk-dice-fade');
    tray.innerHTML = views.map((v) => diceRollHtml(v, false)).join('');
    tray.hidden = false;
    const reduced = reducedMotion();
    console.info(`[ui-kit hud] DiceRollVisual: ${views.map((v) => `${v.label} [${v.dice.map((d) => d.value).join(',')}]`).join(' | ')}${reduced ? ' (reduced motion)' : ''}`);
    trayStop = animateDice(tray, {
      reduced,
      done: () => {
        trayTimer = setTimeout(() => {
          if (reduced) {
            tray.hidden = true;
            return;
          }
          tray.classList.add('uk-dice-fade');
          trayTimer = setTimeout(() => {
            tray.hidden = true;
            tray.classList.remove('uk-dice-fade');
          }, DICE_FADE_DURATION * 1000);
          (trayTimer as unknown as { unref?(): void }).unref?.();
        }, DICE_DISPLAY_DURATION * 1000);
        (trayTimer as unknown as { unref?(): void }).unref?.();
      },
    });
  };
  const checkBanner = (m: UiModel): void => {
    const phase = Number(m.state?.meta?.phase ?? -1);
    if (phase === bannerPhase) return;
    bannerPhase = phase;
    if (!isGameOver(m)) showBanner(m);
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.defaultPrevented) return;
    const t = e.target as HTMLElement | null;
    if (t !== null && /^(INPUT|SELECT|TEXTAREA)$/.test(String(t.tagName))) return;
    if (e.key === 'Escape' && overlayName !== null) {
      hud.overlay(null);
      e.preventDefault();
      return;
    }
    if (e.repeat) return;
    const acts = hotkeyActions(e, bindings);
    // Main._input "toggle_vp_timeline" (V; T-099). A binding without modifiers leaves them to the caller: Shift+V is
    // the board's rotate_board when Y5-UI-V is fixed (the app's bindings), so V with a modifier is not the timeline.
    if (acts.includes('toggle_vp_timeline') && !(e.shiftKey || e.ctrlKey || e.metaKey || e.altKey)) {
      hud.vpTimeline();
      return;
    }
    if (acts.includes('weapon_range_panel') && !e.repeat) {
      hud.weaponRanges();
      return;
    }
    if (opts.simulate && acts.includes('toggle_mathhammer')) {
      const now = root.getAttribute('data-uk-tab-active') as HudTab;
      if (now === 'calc') hud.tab(beforeCalc);
      else {
        beforeCalc = now;
        hud.tab('calc');
      }
      return;
    }
    const pane = acts.map((a) => PANEL_TOGGLE_KEYS[a]).find((x) => x !== undefined);
    if (pane !== undefined) {
      hud.togglePane(pane);
      return;
    }
    if (acts.includes('focus_log_note')) {
      // GameLogPanel.focus_note_input (Main: falls through when the log is hidden or on the Dice tab)
      if (root.classList.contains('uk-phone') || root.getAttribute('data-uk-tab-active') === 'dice') hud.tab('log');
      const input = root.querySelector('.uk-log-note-input') as HTMLInputElement | null;
      if (input !== null) {
        input.focus();
        e.preventDefault();
        console.info('[ui-kit hud] focus_log_note: the caret is in the log note box');
      }
      return;
    }
    if (acts.includes('toggle_reserves_panel')) hud.overlay(overlayName === 'reserves' ? null : 'reserves');
  };
  root.addEventListener('click', (e) => {
    const c = (e.target as HTMLElement | null)?.closest?.('[data-uk-overlay-close]');
    if (c) hud.overlay(null);
  });
  doc.addEventListener('keydown', onKey);
  // The prompt's footprint over the board (Godot pins its step dialogs to the bottom: DialogUtils.popup_at_bottom; its
  // camera pans the board's edge clear of them). Published for the board's overlay-aware fit (Z2): --uk-prompt-h on the
  // root, a bubbling 'uk-prompt-rect' CustomEvent and events.onPromptRect — on open, close and resize, deduplicated.
  let lastRect: string | null = null;
  let destroyed = false;
  const measurePrompt = (): void => {
    if (destroyed) return;
    const el = panels.prompt.el;
    const r = el.getBoundingClientRect();
    const rect = el.hidden || el.classList.contains('uk-board-picking') || r.width <= 0 || r.height <= 0
      ? null
      : { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) };
    const key = JSON.stringify(rect);
    if (key === lastRect) return;
    lastRect = key;
    root.style.setProperty('--uk-prompt-h', `${rect ? rect.bottom - rect.top : 0}px`);
    console.info(`[ui-kit hud] prompt rect: ${rect ? `${rect.left},${rect.top} – ${rect.right},${rect.bottom}` : 'none'}`);
    const CE = win?.CustomEvent;
    if (CE) root.dispatchEvent(new CE('uk-prompt-rect', { bubbles: true, detail: rect }));
    events.onPromptRect?.(rect);
  };
  const RO = (win as (Window & { ResizeObserver?: typeof ResizeObserver }) | null)?.ResizeObserver;
  const promptObserver = RO ? new RO(() => measurePrompt()) : null;
  let observed: HTMLElement | null = null;
  /** After a (re-)mount: watch the new prompt element and measure once laid out. */
  const watchPrompt = (): void => {
    const el = panels.prompt.el;
    if (promptObserver && observed !== el) {
      if (observed) promptObserver.unobserve(observed);
      promptObserver.observe(el);
      observed = el;
    }
    queueMicrotask(measurePrompt);
  };
  const onResize = (): void => {
    placeArmy();
    measurePrompt();
  };
  win?.addEventListener('resize', onResize);
  placeArmy();

  let lastAsked = panels.prompt.request()?.key ?? '';
  const hud: Hud = {
    el: root,
    boardSlot,
    boardPanelSlot: opts.boardPanel ? q('.uk-hud-controls') : null,
    panels,
    update(m) {
      current = m;
      if (overlayName !== null) renderOverlay();
      for (const [k, p] of Object.entries(panels)) if (k !== 'prompt') p.update(m);
      markEnd();
      showOwToggle(m);
      paintCharge(m);
      paintVp(m);
      paintWr(m);
      checkBanner(m);
      showDice(m);
      autoBattleShock(m);
      hud.prompt(promptReq);
    },
    prompt(req) {
      promptReq = req;
      const was = panels.prompt.examineKey();
      remounting = true;
      panels.prompt.destroy();
      // a host-raised window (the app's decision event -> requestFromEvent) goes through Skip Overwatch too, for its seat
      const own = req != null ? skipOw1(req, current.viewer) : req;
      const pick = req != null && own === null ? pickPrompt(current) : (own ?? pickPrompt(current));
      panels.prompt = mountPrompt(q('.uk-hud-prompt'), current, promptEvents, pick, { examineKey: was, pickState });
      remounting = false;
      // A new request ends the look (Godot: stop_examining on every resolution path).
      if (was !== null && !panels.prompt.examining()) {
        root.classList.remove('uk-examining');
        events.onExamine?.(false, null);
      }
      const asked = panels.prompt.request();
      root.classList.toggle('uk-has-prompt', asked !== null);
      // a new question is not left behind the phone's open sheet
      if (asked !== null && asked.key !== lastAsked) setSheet(false, `prompt ${asked.key}`);
      lastAsked = asked?.key ?? '';
      watchPrompt();
    },
    setDraft: (d) => panels.prompt.setDraft(d),
    notice(text) {
      // Main._show_toast: a short-lived line over the board (events.onNotice for a host that shows its own).
      const t = q('.uk-hud-toast');
      t.textContent = text;
      t.hidden = false;
      if (toastTimer !== null) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        t.hidden = true;
        toastTimer = null;
      }, 3000);
      events.onNotice?.(text);
    },
    vpTimeline(on) {
      const open = on ?? vpPanel.hidden;
      if (open === !vpPanel.hidden) return open;
      vpPanel.hidden = !open;
      root.classList.toggle('uk-vpt-shown', open);
      if (open) paintVp(current);
      console.info(`[ui-kit hud] VP timeline panel ${open ? `opened, ${(current.vpTimeline ?? []).length} entries` : 'closed'}`);
      return open;
    },
    weaponRanges(on) {
      const open = on ?? wrPanel.hidden;
      if (open === !wrPanel.hidden) return open;
      wrPanel.hidden = !open;
      if (open) paintWr(current);
      console.info(`[ui-kit hud] Weapon range comparison panel ${open ? `opened (${weaponRangeRows(current.state).length} weapons)` : 'closed'}`);
      return open;
    },
    tab(name) {
      setTab(name);
      if (isPhone()) setSheet(true, `${name} tab`);
    },
    layout: () => layout,
    sheet(open) {
      if (open !== undefined && isPhone()) setSheet(open, 'host');
      return isPhone() && sheetOpen;
    },
    setActions(list, note = '', noteTone = 'info') {
      acts = list;
      paintActs(note, noteTone);
    },
    setBindings(b) {
      bindings = b;
      if (overlayName !== null) renderOverlay();
    },
    togglePane(name) {
      if (root.classList.contains('uk-phone')) {
        // one pane at a time: the key switches to it, and again goes back
        const now = root.getAttribute('data-uk-tab-active') as HudTab;
        if (now === name) hud.tab(beforeToggle === name ? 'unit' : beforeToggle);
        else {
          beforeToggle = now;
          hud.tab(name);
        }
      } else {
        if (hiddenPanes.has(name)) hiddenPanes.delete(name);
        else hiddenPanes.add(name);
        if (hiddenPanes.size === 0) root.removeAttribute('data-uk-hidden');
        else root.setAttribute('data-uk-hidden', [...hiddenPanes].join(' '));
      }
      console.info(`[ui-kit hud] panel ${name}: ${root.classList.contains('uk-phone') ? `tab ${root.getAttribute('data-uk-tab-active')}` : hiddenPanes.has(name) ? 'hidden' : 'shown'}`);
    },
    overlay(name) {
      overlayName = name;
      renderOverlay();
      console.info(`[ui-kit hud] overlay: ${name ?? 'closed'}`);
    },
    destroy() {
      if (toastTimer !== null) clearTimeout(toastTimer);
      win?.removeEventListener('resize', onResize);
      promptObserver?.disconnect();
      destroyed = true;
      doc.removeEventListener('keydown', onKey);
      root.removeEventListener('click', onTab);
      if (pickState.picking !== null) events.endBoardPick?.();
      if (bannerTimer !== null) clearTimeout(bannerTimer);
      trayStop();
      if (trayTimer !== null) clearTimeout(trayTimer);
      for (const p of Object.values(panels)) p.destroy();
      root.remove();
    },
  };
  setTab(opts.tab ?? 'unit');
  root.classList.toggle('uk-has-prompt', panels.prompt.request() !== null);
  watchPrompt();
  return hud;
}

/**
 * The board's onMoveCancel (BoardUI: Escape during a placed move, or the host's cancelMove; DisembarkController.
 * _cancel_disembark -> MovementController._on_disembark_canceled): the HUD's open board-move prompt is dismissed and
 * its decline returned when it is an engine action the host must send (READIED BRAWLERS: SKIP_ASSAULT_DISEMBARK);
 * null for a local dismiss (a plain disembark: DISEMBARK_UNIT changed no state) or when no board-move prompt is open.
 *   ui = new BoardUI({ ..., onMoveCancel: () => { const a = boardMoveCancelled(hud); if (a) ui.run(a); } })
 */
export function boardMoveCancelled(hud: Hud): Action | null {
  const req = hud.panels.prompt.request();
  if (req === null || !req.options.some((o) => o.board)) return null;
  const decline = req.decline?.action ?? null;
  console.info(`[ui-kit] board move cancelled: ${req.dialog} (${req.key}) dismissed${decline && !String(decline.type).startsWith('__UI_') ? `, sends ${String(decline.type)}` : ''}`);
  hud.prompt(null);
  return decline !== null && !String(decline.type).startsWith('__UI_') ? decline : null;
}
