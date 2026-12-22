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
import { DIALOGS, confirmRequest, mountHud, mountPrompt, pendingRequests, requestFromResult } from '../src/index.ts';
import type { DecisionRequest, Hud, LogEntry, State, UiModel } from '../src/index.ts';
import raw from './generated/states.json';

interface DemoScenario { id: string; title: string; step: number; viewer: number; selectedUnitId: string | null; state: State; log: LogEntry[] }
const SCENARIOS = raw as unknown as DemoScenario[];

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector(sel) as T;
const status = $('#demo-status');
const pick = $<HTMLSelectElement>('#demo-scenario');
const seat = $<HTMLSelectElement>('#demo-viewer');
for (const s of SCENARIOS) pick.add(new Option(`${s.id} — ${s.title}`, s.id));

/** A human seat at both chairs: windows stay open for the UI to answer (no AI decider). */
function contextFor(state: State): EngineContext {
  // Dice from a fixed test seed (reproducible screenshots); a real host passes its session's seeds.
  return engineContextFor({ initialState: state } as never, { windowDecider: null, seats: { isAi: () => false, networked: false }, seeds: new SeedSource({ testModeSeed: 4001, counter: 0 }) });
}

let ctx: EngineContext;
let model: UiModel;
let hud: Hud | null = null;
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
  const entry: LogEntry = { seq: ++seq, round: Number(state.meta?.battle_round ?? 0), phase: r.phase, player: Number(a.player ?? 0), type: String(a.type), text: String((r.result as State | undefined)?.log_text ?? r.action?._log_text ?? a.type), dice: (r.result as State | undefined)?.dice };
  model = { ...model, state, log: [...(model.log ?? []), entry] };
  hud?.update(model);
  hud?.prompt(requestFromResult(state, r.action ?? a, r.result as State | undefined));
  if (hud) hud.boardSlot.innerHTML = boardPlot(model.state);
}

function load(id: string): void {
  const sc = SCENARIOS.find((s) => s.id === id) ?? SCENARIOS[0];
  const state = cloneValue(sc.state) as State;
  ctx = contextFor(state);
  model = { ctx, state, viewer: Number(seat.value || sc.viewer), log: sc.log, selectedUnitId: sc.selectedUnitId };
  seq = sc.log.length;
  hud?.destroy();
  hud = mountHud($('#app'), model, { onAction, onSelectUnit: select, onHighlight: (ids) => console.info('[ui-kit demo] highlight', ids) }, { boardPanel: true });
  hud.boardPanelSlot!.innerHTML = '<div class="uk-panel"><b>Board controls</b><div class="uk-muted uk-tiny">BoardUI opts.panel renders here (Controls tab).</div></div>';
  hud.el.dataset.scenario = sc.id;
  render();
  status.textContent = `${sc.title} (cf_g01 step ${sc.step})`;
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
  const enemies = (Object.values(fight.state.units) as State[]).filter((u: State) => u.owner === 2 && (u.models ?? []).some((m: State) => m.alive)).slice(0, 3) as State[];
  const me = fight.state.units[fight.selectedUnitId!] as State;
  const cards: Array<{ name: string; req: DecisionRequest; sc: DemoScenario }> = [
    { name: 'stratagem — StratagemDialog (cf_g01 movement_phase_end window)', ...real('movement_window', 'StratagemDialog') },
    { name: 'dice — CommandRerollDialog (cf_g01 charge roll)', ...real('charge_reroll', 'CommandRerollDialog') },
    { name: 'choose — HeroicInterventionDialog (cf_g01)', ...real('charge_hi', 'HeroicInterventionDialog') },
    { name: 'dice — BattleShockSequenceDialog (cf_g01)', ...real('command', 'BattleShockSequenceDialog') },
    { name: 'choose — SecondaryMissionReviewDialog (cf_g01)', ...real('command', 'SecondaryMissionReviewDialog') },
    { name: 'confirm — EndFightConfirmationDialog', sc: fight, req: confirmRequest('EndFightConfirmationDialog', 1, { type: 'END_FIGHT', player: 1 }, 'Units can still fight. End the Fight phase?') },
    {
      name: 'multi — MarkedForDeathDialog (pick 2)',
      sc: fight,
      req: { key: 'g:mfd', dialog: 'MarkedForDeathDialog', variant: 'multi', player: 1, title: 'Marked for Death', body: 'Pick the Alpha target, then the Gamma target', options: enemies.map((u) => ({ id: u.id, label: String(u.meta?.name), action: { type: 'X' } })), pick: { min: 2, max: 2, submit: (ids) => ({ type: 'RESOLVE_MARKED_FOR_DEATH', player: 2, alpha_targets: ids.slice(0, 1), gamma_target: ids[1] }) } },
    },
    {
      name: 'assign — AttackAssignmentDialog (weapons → targets)',
      sc: fight,
      req: { key: 'g:aa', dialog: 'AttackAssignmentDialog', variant: 'assign', player: 1, title: `Assign attacks — ${me.meta?.name}`, options: [], assign: { rows: (me.meta?.weapons ?? []).filter((w: State) => w.type === 'Melee').map((w: State) => ({ id: String(w.name), label: String(w.name) })), targets: enemies.map((u) => ({ id: u.id, label: String(u.meta?.name) })), submit: (map) => ({ type: 'ASSIGN_ATTACKS', player: 1, unit_id: me.id, assignments: map }) } },
    },
    {
      name: 'board — PileInDialog',
      sc: fight,
      req: { key: 'g:pi', dialog: 'PileInDialog', variant: 'board', player: 1, title: `Pile in — ${me.meta?.name}`, body: 'Drag models up to 3" towards the closest enemy on the board, then confirm.', options: [{ id: 'ok', label: 'Confirm pile-in', tone: 'primary', action: { type: 'PILE_IN', player: 1, unit_id: me.id, movements: {} } }], decline: { id: 'skip', label: 'Skip', tone: 'decline', action: { type: 'SKIP_PILE_IN', player: 1, unit_id: me.id } } },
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
window.addEventListener('hashchange', route);
route();
(window as unknown as { __ukReady: boolean }).__ukReady = true;
