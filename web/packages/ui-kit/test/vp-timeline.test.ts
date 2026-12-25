// The in-game VP Timeline (Main.gd T-099): built from the steps' victory_points_scored events (MissionManager's: no
// missionId), each in the round it was played in, capped at 200; Godot's panel text; the HUD toggles it with V (not
// Shift+V: the board's rotate_board under Y5-UI-V fixed), the Missions tab's button opens it and its hint closes it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { engineContextFor } from '@w40k/engine/replay';
import { mountHud } from '../src/hud.ts';
import { VP_TIMELINE_CAP, vpTimelineFromSteps, vpTimelinePanelHtml } from '../src/vp-timeline.ts';
import type { VpTimelineEntry } from '../src/vp-timeline.ts';
import { scenarios } from './scenarios.ts';

const vp = (player: number, points: number, reason: string, missionId?: string) => ({ type: 'victory_points_scored', player, points, reason, ...(missionId ? { missionId } : {}) });

test('vpTimelineFromSteps: the primary mission\'s VP events (no missionId), in their step\'s round; secondaries left out (Main._on_score_changed); last 200', () => {
  const list = vpTimelineFromSteps([
    { round: 1, events: [{ type: 'phase_changed' }] },
    { round: 2, events: [vp(1, 5, 'Take and Hold'), vp(1, 3, 'secondary', 'assassination')] },
    { round: 2, events: [vp(2, 10, 'Take and Hold')] },
    { round: 3 },
  ]);
  assert.deepEqual(list, [
    { round: 2, player: 1, points: 5, reason: 'Take and Hold' },
    { round: 2, player: 2, points: 10, reason: 'Take and Hold' },
  ]);
  const many = vpTimelineFromSteps(Array.from({ length: 250 }, (_, i) => ({ round: 1, events: [vp(1, 1, `r${i}`)] })));
  assert.equal(many.length, VP_TIMELINE_CAP);
  assert.equal(many[0].reason, 'r50', 'the oldest dropped');
});

test('vpTimelinePanelHtml: Godot\'s rows "R<n> P<n> +<vp> <reason>", the totals line, the empty text and the close hint', () => {
  const html = vpTimelinePanelHtml([{ round: 1, player: 1, points: 5, reason: 'Take & Hold' }, { round: 2, player: 2, points: 8, reason: 'Hold' }, { round: 2, player: 1, points: 2, reason: 'More' }]);
  assert.match(html, /<div class="uk-vpt-title">VP Timeline<\/div>/);
  assert.match(html, /R1<\/span><span class="uk-vpt-p uk-vpt-p1">P1<\/span><span class="uk-vpt-pts">\+5<\/span><span class="uk-vpt-reason">Take &amp; Hold</);
  assert.match(html, /Totals — P1: 7 {3}P2: 8/);
  assert.match(html, /Press V to close/);
  assert.match(vpTimelinePanelHtml([]), /\(no VP scored yet\)/);
});

test('HUD: V toggles the VP Timeline over the board (Shift+V does not), the Missions tab button opens it, its hint closes it; it follows updates', () => {
  const sc = scenarios().scenarios.find((x) => x.id === 'movement_window')!;
  const ctx = engineContextFor(scenarios().source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
  const win = new Window({ width: 1440, height: 900 });
  const host = win.document.createElement('div');
  win.document.body.appendChild(host);
  let entries: VpTimelineEntry[] = [];
  const model = () => ({ ctx, state: sc.state, viewer: sc.viewer, log: [], selectedUnitId: null, vpTimeline: entries });
  const hud = mountHud(host as unknown as HTMLElement, model());
  const panel = hud.el.querySelector('.uk-vp-timeline') as unknown as HTMLElement;
  assert.equal(panel.hidden, true, 'closed at first');
  const press = (shift = false) => win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: shift ? 'V' : 'v', code: 'KeyV', shiftKey: shift, bubbles: true }) as never);
  press(true);
  assert.equal(panel.hidden, true, 'Shift+V is not the timeline');
  press();
  assert.equal(panel.hidden, false, 'V opens it');
  assert.match(panel.textContent ?? '', /\(no VP scored yet\)/);
  entries = [{ round: 1, player: 2, points: 4, reason: 'Take and Hold' }];
  hud.update(model());
  assert.match(panel.textContent ?? '', /R1P2\+4Take and Hold/);
  assert.match(panel.textContent ?? '', /Totals — P1: 0 {3}P2: 4/);
  press();
  assert.equal(panel.hidden, true, 'V again closes it');
  (hud.el.querySelector('[data-uk-tabpane="missions"] [data-uk-vpt-open]') as unknown as HTMLElement).click();
  assert.equal(panel.hidden, false, 'the Missions tab button opens it (phones have no V)');
  (panel.querySelector('[data-uk-vpt-close]') as unknown as HTMLElement).click();
  assert.equal(panel.hidden, true, 'its "Press V to close" line closes it on a tap');
  hud.destroy();
});
