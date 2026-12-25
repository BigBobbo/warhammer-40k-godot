// Godot's "Skip Overwatch" HUD toggle (Main.tscn HUD_Bottom/AutoDeclineOverwatch, ON by default;
// Main.gd:16354-16366, 13225-13232; Z2 sweep row 6): with it on, a stratagem window loses its FIRE OVERWATCH
// offers; a window left with none is declined for the player at once (no prompt). Shown in the Movement phase only
// (11e 15.08). cf_g01's movement_window: END_MOVEMENT for a human seat leaves the movement_phase_end window
// (FIRE OVERWATCH only) open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { cloneValue, dispatch } from '@w40k/engine/core';
import type { Action } from '@w40k/engine/core';
import { engineContextFor } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { mountHud } from '../src/hud.ts';
import { FIRE_OVERWATCH_ID, skipOverwatch, windowRequest } from '../src/prompt.ts';
import type { State } from '../src/model.ts';
import { scenarios } from './scenarios.ts';

const doc = (): { win: Window; host: HTMLElement } => {
  const win = new Window({ width: 1440, height: 900 });
  const host = win.document.createElement('div');
  win.document.body.appendChild(host);
  return { win, host: host as unknown as HTMLElement };
};
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

const sc = scenarios().scenarios.find((x) => x.id === 'movement_window')!;
const ctx = engineContextFor(scenarios().source, { windowDecider: null, seats: { isAi: () => false, networked: false } });

test('skipOverwatch(): a FIRE OVERWATCH-only window is declined; a mixed window keeps its other offers; other requests pass', () => {
  const req = windowRequest(sc.state)!;
  assert.ok(req.options.length > 0 && req.options.every((o) => o.action.stratagem_id === FIRE_OVERWATCH_ID), 'cf_g01: FIRE OVERWATCH only');
  const only = skipOverwatch(req);
  assert.equal(only.req, null);
  assert.deepEqual(only.decline, { type: 'DECLINE_WINDOW_STRATAGEM', player: req.player, window_id: 'movement_phase_end' });
  const other = { ...req.options[0], id: 'x', action: { ...req.options[0].action, stratagem_id: 'some_other' } };
  const mixed = skipOverwatch({ ...req, options: [...req.options, other] });
  assert.equal(mixed.decline, null);
  assert.deepEqual(mixed.req!.options.map((o) => o.action.stratagem_id), ['some_other']);
  const notWindow = { ...req, key: 'reactive:1' };
  assert.equal(skipOverwatch(notWindow).req, notWindow);
});

test('HUD "Skip Overwatch": off shows the FIRE OVERWATCH window; on (the toggle or opts) declines it once, through the engine; Movement only; the host hears changes', async () => {
  // Off (the package default): the window is the prompt, nothing is sent.
  {
    const { host } = doc();
    const sent: Action[] = [];
    const hud = mountHud(host, { ctx, state: sc.state, viewer: sc.viewer, log: [], selectedUnitId: null }, { onAction: (a) => sent.push(a) });
    await tick();
    assert.equal(hud.panels.prompt.request()?.key, 'window:movement_phase_end:1');
    const t = hud.el.querySelector('.uk-skip-overwatch') as HTMLElement;
    assert.ok(t && !t.hidden, 'the toggle shows in the Movement phase');
    assert.equal((t.querySelector('input') as HTMLInputElement).checked, false);
    assert.equal(sent.length, 0);
    // Turned on by the player: the host hears it, the prompt goes, the window is declined (once).
    const changes: boolean[] = [];
    hud.destroy();
    const { win, host: h2 } = doc();
    const hud2 = mountHud(h2, { ctx, state: sc.state, viewer: sc.viewer, log: [], selectedUnitId: null }, { onAction: (a) => sent.push(a) }, { onSkipOverwatch: (on) => changes.push(on) });
    const box = hud2.el.querySelector('[data-uk-skip-overwatch]') as unknown as HTMLInputElement;
    box.checked = true;
    box.dispatchEvent(new win.Event('change', { bubbles: true }) as unknown as Event);
    await tick();
    assert.deepEqual(changes, [true]);
    assert.equal(hud2.panels.prompt.request(), null, 'no prompt: Godot shows none');
    hud2.update({ ctx, state: sc.state, viewer: sc.viewer, log: [], selectedUnitId: null });
    await tick();
    assert.equal(sent.length, 1, 'declined once, not per re-render');
    assert.equal(sent[0].type, 'DECLINE_WINDOW_STRATAGEM');
    const s = cloneValue(sc.state) as State;
    const r = dispatch(ctx, s, sent[0]);
    assert.equal(r.success, true, String(r.error));
    assert.equal(windowRequest(s), null, 'the engine closed the window');
    hud2.destroy();
  }
  // On from the start (the host's stored setting, Godot's default): no prompt, one decline.
  {
    const { host } = doc();
    const sent: Action[] = [];
    const hud = mountHud(host, { ctx, state: sc.state, viewer: sc.viewer, log: [], selectedUnitId: null }, { onAction: (a) => sent.push(a) }, { skipOverwatch: true });
    await tick();
    assert.equal(hud.panels.prompt.request(), null);
    assert.equal((hud.el.querySelector('[data-uk-skip-overwatch]') as unknown as HTMLInputElement).checked, true);
    assert.deepEqual(sent.map((a) => a.type), ['DECLINE_WINDOW_STRATAGEM']);
    // Outside the Movement phase the toggle is hidden (11e: one overwatch timing).
    const later = cloneValue(sc.state) as State;
    later.meta.phase = Phase.SHOOTING;
    hud.update({ ctx, state: later, viewer: sc.viewer, log: [], selectedUnitId: null });
    assert.equal((hud.el.querySelector('.uk-skip-overwatch') as HTMLElement).hidden, true);
    hud.destroy();
  }
});

test('HUD "Skip Overwatch": the same window opening again (the next turn\'s movement_phase_end) is declined again', async () => {
  const { host } = doc();
  const sent: Action[] = [];
  const hud = mountHud(host, { ctx, state: sc.state, viewer: sc.viewer, log: [], selectedUnitId: null }, { onAction: (a) => sent.push(a) }, { skipOverwatch: true });
  await tick();
  assert.deepEqual(sent.map((a) => a.type), ['DECLINE_WINDOW_STRATAGEM']);
  // the decline lands: the window closes
  const after = cloneValue(sc.state) as State;
  const r = dispatch(ctx, after, sent[0]);
  assert.equal(r.success, true, String(r.error));
  assert.equal(windowRequest(after), null, 'the engine closed the window');
  hud.update({ ctx, state: after, viewer: sc.viewer, log: [], selectedUnitId: null });
  await tick();
  assert.equal(sent.length, 1, 'no second decline while the window is closed');
  // a later turn: the same window id opens again for the same seat -> declined again, nothing shown
  hud.update({ ctx, state: sc.state, viewer: sc.viewer, log: [], selectedUnitId: null });
  await tick();
  assert.equal(hud.panels.prompt.request(), null);
  assert.deepEqual(sent.map((a) => a.type), ['DECLINE_WINDOW_STRATAGEM', 'DECLINE_WINDOW_STRATAGEM']);
  hud.destroy();
});

test('HUD "Skip Overwatch" also covers a host-raised window (the app\'s decision event -> hud.prompt(req)): declined once, nothing shown', async () => {
  const { host } = doc();
  const sent: Action[] = [];
  const hud = mountHud(host, { ctx, state: sc.state, viewer: sc.viewer, log: [], selectedUnitId: null }, { onAction: (a) => sent.push(a) }, { skipOverwatch: true });
  await tick();
  sent.length = 0;
  const req = windowRequest(sc.state)!;
  // a fresh HUD state: forget the start-up decline so the host-raised path is the one tested
  const hud2 = mountHud(doc().host, { ctx, state: sc.state, viewer: sc.viewer, log: [], selectedUnitId: null }, { onAction: (a) => sent.push(a) }, { skipOverwatch: true, skipDialogs: ['StratagemDialog'] });
  await tick();
  assert.equal(sent.length, 0, 'the state path skips StratagemDialog here (skipDialogs)');
  hud2.prompt(req);
  await tick();
  assert.equal(hud2.panels.prompt.request(), null, 'not shown');
  assert.deepEqual(sent.map((a) => a.type), ['DECLINE_WINDOW_STRATAGEM']);
  hud2.prompt(req);
  hud2.update({ ctx, state: sc.state, viewer: sc.viewer, log: [], selectedUnitId: null });
  await tick();
  assert.equal(sent.length, 1, 'once');
  hud.destroy();
  hud2.destroy();
});

test('HUD "Skip Overwatch": another seat\'s FIRE OVERWATCH window is not declined from this screen (hot-seat: the mover\'s screen before the handoff)', async () => {
  const { host } = doc();
  const sent: Action[] = [];
  const other = sc.viewer === 1 ? 2 : 1;
  const hud = mountHud(host, { ctx, state: sc.state, viewer: other, log: [], selectedUnitId: null }, { onAction: (a) => sent.push(a) }, { skipOverwatch: true });
  await tick();
  assert.equal(sent.length, 0, 'nothing sent from the other seat');
  // the deciding seat's screen (after the handoff) declines it
  hud.update({ ctx, state: sc.state, viewer: sc.viewer, log: [], selectedUnitId: null });
  await tick();
  assert.deepEqual(sent.map((a) => a.type), ['DECLINE_WINDOW_STRATAGEM']);
  hud.destroy();
});
