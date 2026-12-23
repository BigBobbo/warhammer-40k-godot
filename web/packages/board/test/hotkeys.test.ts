// Godot's board tool keys as state (src/hotkeys.ts): MeasuringTapeManager's click-to-measure (T / Y / ESC) and
// LoSDebugVisual.show_overview's held-L sight-line map, on the Godot save ork11e_orks_active. The real keys and
// clicks on the board are in scripts/e2e.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { liveSessionFromRecipe } from '../src/setup.ts';
import { losOverview, MAX_MEASUREMENTS, MeasuringTape, measuringTapeSvg } from '../src/hotkeys.ts';
import { engineTables } from './support/cf-g01.ts';
import type { Dict } from '../src/flows.ts';

test('measuring tape (measuring_tape_click_to_measure): arm, two clicks = one 6" line, ESC cancels a line then exits, Y clears', () => {
  const t = new MeasuringTape();
  assert.equal(t.click({ x: 700, y: 1000 }), false, 'unarmed: clicks are not the tool\'s');
  t.toggleMeasureMode();
  assert.equal(t.measureModeActive, true);
  assert.ok(t.click({ x: 700, y: 1000 }));
  assert.equal(t.isMeasuring, true);
  t.move({ x: 940, y: 1000 });
  assert.ok(Math.abs(t.preview!.distance - 6) < 1e-9);
  t.click({ x: 940, y: 1000 });
  assert.equal(t.isMeasuring, false);
  assert.equal(t.measurements.length, 1);
  assert.ok(Math.abs(t.measurements[0].distance - 6) < 1e-9);
  assert.match(measuringTapeSvg(t), /data-distance="6\.00"[\s\S]*>6\.0&quot;</);
  t.click({ x: 700, y: 1400 });
  assert.ok(t.cancelOrExit());
  assert.equal(t.isMeasuring, false, 'ESC 1: the line in progress goes');
  assert.equal(t.measureModeActive, true);
  assert.equal(t.measurements.length, 1);
  assert.ok(t.cancelOrExit());
  assert.equal(t.measureModeActive, false, 'ESC 2: the tool exits');
  assert.equal(t.cancelOrExit(), false, 'ESC when unarmed is not the tool\'s');
  t.clearAll();
  assert.equal(t.measurements.length, 0);
  t.toggleMeasureMode();
  for (let i = 0; i < MAX_MEASUREMENTS + 2; i++) {
    t.click({ x: 100, y: 100 + i });
    t.click({ x: 200, y: 100 + i });
  }
  assert.equal(t.measurements.length, MAX_MEASUREMENTS, 'capped at 10 (MeasuringTapeManager.MAX_MEASUREMENTS)');
});

test('held-L overview (los_overlay_l_key): Movement draws active-player unit -> enemy unit lines; Shooting colours by the target list', () => {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/ork11e_orks_active.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  r.state.meta.phase = 7;
  const s = liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'start' });
  const active = Number(s.state.meta.active_player);
  const lines = losOverview(s.ctx, s.state);
  assert.ok(lines.length >= 1, `${lines.length} lines`);
  for (const l of lines) {
    assert.equal(Number(s.state.units[l.src].owner), active, 'sources: the active player\'s units');
    assert.notEqual(Number(s.state.units[l.tgt].owner), active, 'targets: enemy units');
    assert.ok(l.verdict === 'targetable' || l.verdict === 'blocked', 'outside Shooting: a pure sight map');
    assert.equal(l.is_clear, l.verdict !== 'blocked');
  }
  const src = lines[0].src;
  const one = losOverview(s.ctx, s.state, src);
  assert.ok(one.every((l) => l.src === src), 'a selected unit: its lines only');
  s.state.meta.phase = 8;
  const shoot = losOverview(s.ctx, s.state, src);
  assert.ok(shoot.length >= 1);
  assert.ok(shoot.some((l) => l.verdict === 'targetable' || l.verdict === 'visible_not_targetable' || l.verdict === 'blocked'));
  for (const l of shoot) if (l.verdict === 'visible_not_targetable') assert.notEqual(l.reason, '', 'amber lines carry the reason');
});
