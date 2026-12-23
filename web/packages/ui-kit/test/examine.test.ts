// "Examine Board" on the reactive decision windows (ReactiveDecisionUI.gd add_examine_toggle /
// Main.begin_board_examine): the toggle and the no-timer hint, the window folded to its
// "Back to the … decision" bar while the player looks, back by the bar, the toggle or Escape;
// nothing is decided while looking, and the decision still answers afterwards.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { cloneValue, dispatch } from '@w40k/engine/core';
import type { Action } from '@w40k/engine/core';
import { engineContextFor } from '@w40k/engine/replay';
import { mountHud } from '../src/hud.ts';
import { examineLabel } from '../src/prompt.ts';
import type { DecisionRequest } from '../src/prompt.ts';
import { scenarios } from './scenarios.ts';

const doc = (): { win: Window; host: HTMLElement } => {
  const win = new Window({ width: 1440, height: 900 });
  const host = win.document.createElement('div');
  win.document.body.appendChild(host);
  return { win, host: host as unknown as HTMLElement };
};

test('which windows carry it: StratagemDialog (window / reactive), Heroic Intervention, Fire Overwatch, Counter-Offensive, Rapid Ingress (not its board set-up)', () => {
  const r = (dialog: string, key = 'k', variant: DecisionRequest['variant'] = 'choose'): DecisionRequest => ({ key, dialog, variant, player: 1, title: '', options: [] });
  assert.equal(examineLabel(r('StratagemDialog', 'window:movement_phase_end:1', 'stratagem')), 'Stratagem');
  assert.equal(examineLabel(r('StratagemDialog', 'reactive:2', 'stratagem')), 'Reactive Stratagem');
  assert.equal(examineLabel(r('HeroicInterventionDialog')), 'Heroic Intervention');
  assert.equal(examineLabel(r('FireOverwatchDialog')), 'Fire Overwatch');
  assert.equal(examineLabel(r('CounterOffensiveDialog')), 'Counter-Offensive');
  assert.equal(examineLabel(r('RapidIngressDialog')), 'Rapid Ingress');
  assert.equal(examineLabel(r('RapidIngressDialog', 'rapid-ingress-place:u', 'board')), null);
  assert.equal(examineLabel(r('WoundAllocation')), null);
});

test('Heroic Intervention (cf_g01 charge_hi) in the HUD: Examine Board folds the window to its bar and tells the host; Back / Escape / the toggle return; an answer afterwards is accepted', () => {
  const sc = scenarios().scenarios.find((x) => x.id === 'charge_hi')!;
  const ctx = engineContextFor(scenarios().source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
  const { win, host } = doc();
  const sent: Action[] = [];
  const looks: Array<[boolean, string | null]> = [];
  const model = { ctx, state: sc.state, viewer: sc.viewer, log: [], selectedUnitId: null };
  const hud = mountHud(host, model, { onAction: (a) => sent.push(a), onExamine: (on, d) => looks.push([on, d]) });
  const req = hud.panels.prompt.request()!;
  assert.equal(req.dialog, 'HeroicInterventionDialog');
  // The HUD re-mounts the prompt on every update: read the live element each time.
  const pe = (): HTMLElement => hud.panels.prompt.el;
  const box = (): HTMLInputElement => pe().querySelector('input[data-uk-examine]') as unknown as HTMLInputElement;
  assert.match(pe().textContent ?? '', /🔍 {2}Examine Board/);
  assert.match(pe().textContent ?? '', /This window waits for you — nothing is declined automatically\./);
  assert.ok(!pe().classList.contains('uk-examining'));
  // On: the window folds to the bar; the host hears it; nothing is sent.
  box().checked = true;
  box().dispatchEvent(new win.Event('change', { bubbles: true }) as unknown as Event);
  assert.ok(pe().classList.contains('uk-examining'));
  assert.ok(hud.el.classList.contains('uk-examining'), 'the HUD root too (the board can key off it)');
  assert.equal(hud.panels.prompt.examining(), true);
  assert.deepEqual(looks, [[true, 'Heroic Intervention']]);
  assert.equal(pe().querySelector('.uk-examine-bar span')!.textContent, 'Examining the board — your Heroic Intervention decision is on hold');
  assert.equal(pe().querySelector('[data-uk-examine-back]')!.textContent, '◀  Back to the Heroic Intervention decision');
  assert.equal(sent.length, 0);
  // A state update for the same request keeps looking (the toggle stays on after the re-render).
  hud.update({ ...model, state: cloneValue(sc.state) });
  assert.equal(hud.panels.prompt.examining(), true);
  assert.equal(box().checked, true);
  // Back to the decision (the bar's button).
  (pe().querySelector('[data-uk-examine-back]') as unknown as HTMLElement).click();
  assert.equal(hud.panels.prompt.examining(), false);
  assert.ok(!pe().classList.contains('uk-examining') && !hud.el.classList.contains('uk-examining'));
  assert.equal(box().checked, false);
  // Escape returns too.
  box().checked = true;
  box().dispatchEvent(new win.Event('change', { bubbles: true }) as unknown as Event);
  win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(hud.panels.prompt.examining(), false);
  assert.deepEqual(looks.map((l) => l[0]), [true, false, true, false]);
  // The decision still answers: the first option, accepted by the engine.
  (pe().querySelector('.uk-prompt [data-uk-action]') as unknown as HTMLElement).click();
  assert.equal(sent.length, 1);
  const r = dispatch(ctx, cloneValue(sc.state), sent[0]);
  assert.equal(r.success, true, `${String(sent[0].type)}: ${r.error}`);
  hud.destroy();
});
