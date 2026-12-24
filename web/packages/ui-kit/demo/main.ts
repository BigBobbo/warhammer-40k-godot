// ui-kit demo: the HUD on cf_g01 engine states (scripts/make-demo-states.ts),
// live against the engine in the browser — prompt answers and panel actions
// are dispatched and the HUD re-renders from the new state (requestFromResult
// raises result-driven prompts). The board slot shows a plain model plot:
// @w40k/board mounts there once it is on the integration branch.
// #gallery: one prompt per variant (the 33-dialog table and its variants).

import '../src/ui-kit.css';
import { cloneValue, dispatch } from '@w40k/engine/core';
import type { Action, EngineContext } from '@w40k/engine/core';
import { engineContextFor } from '@w40k/engine/replay';
import { SeedSource } from '@w40k/engine/rng';
import { DIALOGS, SCRIPT_DIALOGS, mountHotkeyHelp, mountGameOver, mountSettings, mountMathhammer, attackAssignmentRequest, characterAttachRequest, confirmRequest, fixedMissionsRequest, formationsRequest, mountHud, mountPrompt, pendingRequests, pileInRequest, requestFromResult, transportEmbarkRequest, logEntryFromDispatch, noteEntry } from '../src/index.ts';
import type { DecisionRequest, Hud, LogEntry, State, UiModel } from '../src/index.ts';

interface DemoScenario { id: string; title: string; step: number; viewer: number; selectedUnitId: string | null; state: State; log: LogEntry[]; game?: string; target?: string; /** an online seat (ctx.seats.networked): the HUD shows only this seat's own actions */ networked?: boolean }
// Written by `npm run demo:states` into demo/public (fetched: the typecheck does not need the file).
const SCENARIOS = (await (await fetch('./states.json')).json()) as DemoScenario[];

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector(sel) as T;
const status = $('#demo-status');
const pick = $<HTMLSelectElement>('#demo-scenario');
const seat = $<HTMLSelectElement>('#demo-viewer');
for (const s of SCENARIOS) pick.add(new Option(`${s.id} — ${s.title}`, s.id));

/** A human seat at both chairs: windows stay open for the UI to answer (no AI decider). */
function contextFor(state: State, networked = false): EngineContext {
  // Dice from a fixed test seed (reproducible screenshots); a real host passes its session's seeds.
  return engineContextFor({ initialState: state } as never, { windowDecider: null, seats: { isAi: () => false, networked }, seeds: new SeedSource({ testModeSeed: 4001, counter: 0 }) });
}

/** The host-raised FormationsDeclarationDialog (Main opens it in Declare Battle Formations): null outside it. */
function formations(state: State): DecisionRequest | null {
  return formationsRequest(ctx, state, model?.viewer ?? Number(state.meta?.active_player ?? 1));
}

let ctx: EngineContext;
let model: UiModel;
let hud: Hud | null = null;
let gameOver: { destroy(): void } | null = null;
let seq = 0;

function boardPlot(state: State): string {
  const units = Object.values(state.units ?? {}) as State[];
  const dots: string[] = [];
  for (const u of units) {
    for (const m of u.models ?? []) {
      const p = m.position;
      if (!p || m.alive === false) continue;
      const r = Math.max(10, Number(m.base_mm ?? 32) * 0.79);
      dots.push(`<circle cx="${p.x}" cy="${p.y}" r="${r}" fill="${u.owner === 1 ? '#4f8fe8' : '#e0574f'}" fill-opacity="${model.selectedUnitId === u.id ? 1 : 0.55}" data-unit="${u.id}"/>`);
    }
  }
  return `<svg class="demo-board" viewBox="0 0 1760 2400" preserveAspectRatio="xMidYMid meet"><rect width="1760" height="2400" fill="#1d2a1d"/>${(state.board?.objectives ?? []).map((o: State) => `<circle cx="${o.position?.x}" cy="${o.position?.y}" r="40" fill="none" stroke="#d9a441" stroke-width="6"/>`).join('')}${dots.join('')}</svg><div class="demo-board-note">board slot — @w40k/board mounts here</div>`;
}

function render(): void {
  hud?.update(model);
  if (hud) {
    hud.boardSlot.innerHTML = boardPlot(model.state);
    hud.boardSlot.onclick = (e) => {
      const id = (e.target as Element).getAttribute?.('data-unit');
      if (id) select(id);
    };
  }
}

function select(id: string | null): void {
  model = { ...model, selectedUnitId: id };
  render();
  if (id) hud?.tab('unit');
}

function onAction(a: Action): void {
  const before = model.state;
  const state = cloneValue(model.state) as State;
  let r: ReturnType<typeof dispatch>;
  try {
    r = dispatch(ctx, state, a);
  } catch (e) {
    status.dataset.ok = 'false';
    status.textContent = `${a.type}: threw ${String(e)}`;
    console.warn('[ui-kit demo] dispatch threw', a, e);
    return;
  }
  status.dataset.ok = String(r.success);
  status.textContent = `${a.type}: ${r.success ? 'ok' : r.error ?? (r.errors ?? []).join('; ')}`;
  console.info('[ui-kit demo] dispatch', a, r.success, r.error ?? '');
  if (!r.success) return;
  // The Game Log line as a host builds it (log.ts logEntryFromDispatch: a stratagem use names its card).
  const entry: LogEntry = logEntryFromDispatch(++seq, state, r, a, { ctx, before }) ?? { seq, round: Number(state.meta?.battle_round ?? 0), phase: r.phase, player: Number(a.player ?? 0), type: String(a.type), text: String(a.type) };
  model = { ...model, state, log: [...(model.log ?? []), entry] };
  hud?.update(model);
  hud?.prompt(requestFromResult(state, r.action ?? a, r.result as State | undefined, ctx, r.events as unknown as State[]) ?? formations(state));
  if (hud) hud.boardSlot.innerHTML = boardPlot(model.state);
}

/** The Game Log's note box (GameLogPanel.note_submitted -> GameEventLog.add_player_note): the viewer's note joins the log. */
function onNote(text: string): void {
  const entry = noteEntry(++seq, model.state, model.viewer, text);
  if (entry === null) return;
  model = { ...model, log: [...(model.log ?? []), entry] };
  hud?.update(model);
  status.dataset.ok = 'true';
  status.textContent = `note: ${entry.text}`;
}

function load(id: string): void {
  const sc = SCENARIOS.find((s) => s.id === id) ?? SCENARIOS[0];
  const state = cloneValue(sc.state) as State;
  ctx = contextFor(state, sc.networked === true);
  model = { ctx, state, viewer: Number(seat.value || sc.viewer), log: sc.log, selectedUnitId: sc.selectedUnitId };
  seq = sc.log.length;
  hud?.destroy();
  hud = mountHud($('#app'), model, { onAction, onNote, onSelectUnit: select, onHighlight: (ids) => console.info('[ui-kit demo] highlight', ids) }, { boardPanel: true });
  hud.boardPanelSlot!.innerHTML = '<div class="uk-panel"><b>Board controls</b><div class="uk-muted uk-tiny">BoardUI opts.panel renders here (Controls tab).</div></div>';
  hud.el.dataset.scenario = sc.id;
  render();
  hud.prompt(formations(state));
  // GameOverDialog when the state is a finished game (Main.gd:12517-12560: reason rounds_complete).
  gameOver?.destroy();
  gameOver = state.meta?.game_ended === true
    ? mountGameOver(document.body, state, { reason: 'rounds_complete' }, { onReturnToMenu: () => { status.dataset.ok = 'true'; status.textContent = 'Return to Menu requested'; } })
    : null;
  status.textContent = `${sc.title} (${sc.game ?? 'cf_g01'} step ${sc.step})`;
  delete status.dataset.ok;
}

pick.onchange = () => {
  const sc = SCENARIOS.find((s) => s.id === pick.value)!;
  seat.value = String(sc.viewer);
  history.replaceState(null, '', `#${pick.value}`);
  load(pick.value);
};
seat.onchange = () => load(pick.value);

// ── gallery ──────────────────────────────────────────────────────────────

function gallery(): void {
  const host = $('#gallery');
  host.innerHTML = '';
  const byId = (id: string): DemoScenario => SCENARIOS.find((s) => s.id === id)!;
  const real = (id: string, dialog: string): { req: DecisionRequest; sc: DemoScenario } => {
    const sc = byId(id);
    const req = pendingRequests(contextFor(sc.state), sc.state).find((r) => r.dialog === dialog)!;
    return { req, sc };
  };
  const fight = byId('fight');
  const deploy = byId('deployment');
  const fctx = contextFor(fight.state);
  const dctx = contextFor(deploy.state);
  const enemies = Object.values(fight.state.units).filter((u) => (u as State).owner === 2).slice(0, 3) as State[];
  const real2 = (sc: DemoScenario, req: DecisionRequest | null, what: string): { req: DecisionRequest; sc: DemoScenario } => {
    if (req === null) throw new Error(`no ${what} request on ${sc.id}`);
    return { req, sc };
  };
  const cards: Array<{ name: string; req: DecisionRequest; sc: DemoScenario }> = [
    { name: 'stratagem — StratagemDialog (cf_g01 movement_phase_end window)', ...real('movement_window', 'StratagemDialog') },
    { name: 'dice — CommandRerollDialog (cf_g01 charge roll)', ...real('charge_reroll', 'CommandRerollDialog') },
    { name: 'choose — HeroicInterventionDialog (cf_g01)', ...real('charge_hi', 'HeroicInterventionDialog') },
    { name: 'dice — BattleShockSequenceDialog (cf_g01)', ...real('command', 'BattleShockSequenceDialog') },
    { name: 'choose — SecondaryMissionReviewDialog (cf_g01)', ...real('secondaries', 'SecondaryMissionReviewDialog') },
    { name: 'multi — CharacterAttachDialog (cf_g01 deployment)', ...real2(deploy, characterAttachRequest(dctx, deploy.state, 'U_CUSTODIAN_GUARD_A'), 'attach') },
    { name: 'multi — TransportEmbarkDialog (cf_g01 Stompa)', ...real2(deploy, transportEmbarkRequest(dctx, deploy.state, 'U_STOMPA_A'), 'embark') },
    { name: 'multi — FixedMissionSelectionDialog (new-game setup, cf_g01 armies)', sc: deploy, req: fixedMissionsRequest(dctx, 1, deploy.state) },
    { name: 'assign — AttackAssignmentDialog (cf_g01 fight)', ...real2(fight, attackAssignmentRequest(fctx, fight.state, fight.selectedUnitId!), 'attacks') },
    { name: 'board — PileInDialog (cf_g01 fight)', ...real2(fight, pileInRequest(fight.state, fight.selectedUnitId!), 'pile in') },
    { name: 'confirm — EndFightConfirmationDialog (p.74 pass)', sc: fight, req: confirmRequest('EndFightConfirmationDialog', 1, { type: 'END_FIGHT', player: 1, pass: true }, 'UNABLE TO FIGHT: pass the selection to your opponent?') },
    {
      // Marked for Death is retired from the 11e deck: no state reaches it; the request is hand-built.
      name: 'multi — MarkedForDeathDialog (hand-built: card retired in 11e)',
      sc: fight,
      req: { key: 'g:mfd', dialog: 'MarkedForDeathDialog', variant: 'multi', player: 1, title: 'Marked for Death', body: 'Pick the Alpha target, then the Gamma target', options: enemies.map((u) => ({ id: String(u.id), label: String(u.meta?.name), action: { type: 'X' } })), pick: { min: 2, max: 2, submit: (ids) => ({ type: 'RESOLVE_MARKED_FOR_DEATH', player: 2, alpha_targets: ids.slice(0, 1), gamma_target: ids[1] }) } },
    },
  ];
  for (const c of cards) {
    const card = document.createElement('div');
    card.className = 'demo-card';
    card.dataset.variant = c.req.variant;
    card.innerHTML = `<h4>${c.name}</h4>`;
    host.appendChild(card);
    mountPrompt(card, { ctx: contextFor(c.sc.state), state: c.sc.state, viewer: c.req.player }, { onAction: (a) => { status.textContent = `gallery → ${JSON.stringify(a).slice(0, 160)}`; status.dataset.ok = 'true'; } }, c.req);
  }
  const table = document.createElement('div');
  table.className = 'uk-panel demo-dialogs';
  table.innerHTML = `<h3>Godot's 33 dialogs → prompt variants</h3><table class="uk-table"><thead><tr><th>Dialog</th><th>Variant</th><th>Answers</th></tr></thead><tbody>${DIALOGS.map((d) => `<tr data-dialog="${d.id}"><td>${d.id}</td><td>${d.variant}</td><td class="uk-tiny">${[...d.use, ...d.decline].join(', ') || '—'}</td></tr>`).join('')}</tbody></table>`;
  host.appendChild(table);
  const t2 = document.createElement('div');
  t2.className = 'uk-panel demo-dialogs demo-script-dialogs';
  t2.innerHTML = `<h3>40k/scripts dialogs → builders</h3><table class="uk-table"><thead><tr><th>Dialog</th><th>Variant</th><th>Builder</th><th>Notes</th></tr></thead><tbody>${SCRIPT_DIALOGS.map((d) => `<tr data-dialog="${d.id}"><td>${d.id}</td><td>${d.variant}</td><td>${d.builder ?? '—'}</td><td class="uk-tiny">${d.note}</td></tr>`).join('')}</tbody></table>`;
  host.appendChild(t2);
}

function route(): void {
  const h = location.hash.slice(1);
  document.body.classList.toggle('gallery', h === 'gallery');
  if (h === 'gallery') gallery();
  else {
    const id = SCENARIOS.some((s) => s.id === h) ? h : SCENARIOS[0].id;
    pick.value = id;
    seat.value = String(SCENARIOS.find((s) => s.id === id)!.viewer);
    load(id);
  }
}
// Keyboard shortcuts card (hotkeys.ts): Shift+/ or ? toggles, Esc closes; the header link for touch.
const hotkeys = mountHotkeyHelp(document.body);
$('#demo-shortcuts').onclick = (e) => {
  e.preventDefault();
  hotkeys.toggle();
};

// Settings (settings.ts): the header link opens it in-game; changes go to the status line (persistence is the host's).
let settings: { destroy(): void } | null = null;
$('#demo-settings').onclick = (e) => {
  e.preventDefault();
  settings?.destroy();
  const close = (): void => {
    settings?.destroy();
    settings = null;
  };
  settings = mountSettings(document.body, { inGame: true }, {
    onChange: (v, key) => { status.dataset.ok = 'true'; status.textContent = `setting ${String(key)} = ${String(v[key])}`; },
    onBindingsChange: (_b, ids) => { status.dataset.ok = 'true'; status.textContent = `rebound ${ids.join(', ')}`; },
    onClose: close,
    onReturnToMenu: () => { status.textContent = 'Return to Main Menu requested'; },
    onSaveLoad: () => { status.textContent = 'Save / Load requested'; },
  });
};

// Mathhammer (mathhammer.ts): an adapter onto the web Combat Calc's attack math — the host injects the calc's
// simulate (web/apps/calc/src/engine.mjs). Attacker: the selected unit; defender:
// the scenario's target, else the first enemy unit on the table.
import('@w40k/calc-engine').then((calc) => {
  let mh: { destroy(): void } | null = null;
  $('#demo-mathhammer').onclick = (e) => {
    e.preventDefault();
    if (mh) {
      mh.destroy();
      mh = null;
      return;
    }
    const sc = SCENARIOS.find((s) => s.id === pick.value);
    const attackerId = model.selectedUnitId ?? Object.keys(model.state.units).find((id) => Number(model.state.units[id].owner) === model.viewer) ?? '';
    const enemy = (id: string): boolean => Number(model.state.units[id].owner) !== Number(model.state.units[attackerId]?.owner) && Number(model.state.units[id].status ?? 0) !== 0;
    const defenderId = sc?.target ?? Object.keys(model.state.units).find(enemy) ?? '';
    const host = document.createElement('div');
    host.className = 'demo-mh-host';
    document.body.appendChild(host);
    const panel = mountMathhammer(host, model, { attackerId, defenderId, phase: 'shooting', trials: 5000, seed: 1 }, { simulate: calc.simulate });
    mh = { destroy: () => { panel.destroy(); host.remove(); } };
  };
  (window as unknown as { __ukCalc: boolean }).__ukCalc = true;
});

window.addEventListener('hashchange', route);
route();
(window as unknown as { __ukReady: boolean }).__ukReady = true;
