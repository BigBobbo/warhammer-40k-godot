// The phase transition banner (PhaseTransitionBanner.gd): Godot's texts per phase, shown by the HUD on a phase change
// (not when it mounts, not on an update in the same phase), hidden again after 0.4 + 2.5 + 0.35 s.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { cloneValue } from '@w40k/engine/core';
import { engineContextFor } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { mountHud } from '../src/hud.ts';
import { phaseBannerView, phaseDisplay, phaseRulesBrief } from '../src/phase-banner.ts';
import type { State } from '../src/model.ts';
import { scenarios } from './scenarios.ts';

test('Godot\'s banner texts: "<icon>  <NAME>  <icon>", "Round N  •  <faction>", the 11e rules brief', () => {
  assert.deepEqual(phaseDisplay(Phase.SHOOTING), { name: 'SHOOTING PHASE', icon: '\u25ce' });
  assert.equal(phaseDisplay(999).name, 'UNKNOWN PHASE');
  assert.match(phaseRulesBrief(Phase.MOVEMENT), /At the end, your opponent may Fire Overwatch or Rapid Ingress\.$/);
  assert.match(phaseRulesBrief(Phase.CHARGE), /Heroic Intervention may follow\.$/);
  const st = { meta: { phase: Phase.FIGHT, battle_round: 3, active_player: 2 }, factions: { '2': { name: 'Orks' } } } as unknown as State;
  assert.deepEqual(phaseBannerView(st), { phase: Phase.FIGHT, title: '\u2620  FIGHT PHASE  \u2620', round: 'Round 3  \u2022  Orks', player: 2, rules: 'Fights First, then alternate combats. Pile In 3", resolve melee attacks, Consolidate 3".' });
});

test('HUD: no banner at mount; a phase change shows it (title, round, rules); an update in the same phase does not; it hides after 3.25s', async () => {
  const sc = scenarios().scenarios.find((x) => x.id === 'movement_window')!;
  const ctx = engineContextFor(scenarios().source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
  const win = new Window({ width: 1440, height: 900 });
  const host = win.document.createElement('div');
  win.document.body.appendChild(host);
  const st = cloneValue(sc.state) as State;
  const model = (s: State) => ({ ctx, state: s, viewer: sc.viewer, log: [], selectedUnitId: null });
  const hud = mountHud(host as unknown as HTMLElement, model(st));
  const banner = hud.el.querySelector('.uk-phase-banner') as unknown as HTMLElement;
  assert.equal(banner.hidden, true, 'nothing at mount');
  hud.update(model(st));
  assert.equal(banner.hidden, true, 'same phase: nothing');
  const next = cloneValue(st) as State;
  next.meta.phase = Phase.SHOOTING;
  hud.update(model(next));
  assert.equal(banner.hidden, false);
  assert.equal(banner.querySelector('[data-uk-pb-title]')!.textContent, '\u25ce  SHOOTING PHASE  \u25ce');
  assert.match(banner.textContent ?? '', /Round \d+  \u2022  .+Select units to shoot\./);
  assert.ok(banner.classList.contains('uk-pb-show'));
  await new Promise((r) => setTimeout(r, 3400));
  assert.equal(banner.hidden, true, 'gone after the slide out');
  hud.destroy();
});
