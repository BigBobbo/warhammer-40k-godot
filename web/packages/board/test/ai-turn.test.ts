// Board parity #10: the AI turn (ai-turn.ts) — Main's T7-52 highlight colours and lifetime, T7-38's targeting line from
// the engine's ai_shooting_visual signal (both payload shapes), T-049's token slide durations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AI_COLOR_CHARGE, AI_COLOR_MOVE, AI_COLOR_SHOOT, AI_SHOT_TOTAL_MS, aiHighlightAfter, aiHighlightColor, aiHighlightSvg, aiShotsFrom, aiShotsSvg, closestModelPositions, modelPositions, slideAnimation, slideRemainingMs, slideWrapperPointerEvents, tokenSlides } from '../src/ai-turn.ts';

const unit = (owner: number, models: Array<[number, number, boolean?]>, base = 32) => ({ owner, models: models.map(([x, y, dead], i) => ({ id: `m${i + 1}`, base_mm: base, position: { x, y }, alive: dead ? false : true })) });
const state = () => ({ units: { A: unit(2, [[100, 100], [140, 100]]), B: unit(1, [[400, 100], [300, 100], [200, 100, true]]) } });

test('highlight colour by action type (Main._get_ai_action_highlight_color)', () => {
  assert.equal(aiHighlightColor('CONFIRM_UNIT_MOVE', 7), AI_COLOR_MOVE);
  assert.equal(aiHighlightColor('REMAIN_STATIONARY', 7), AI_COLOR_MOVE);
  assert.equal(aiHighlightColor('SHOOT', 8), AI_COLOR_SHOOT);
  assert.equal(aiHighlightColor('SKIP_UNIT', 8), AI_COLOR_SHOOT);
  assert.equal(aiHighlightColor('SKIP_UNIT', 9), '', 'SKIP_UNIT is red only in Shooting');
  assert.equal(aiHighlightColor('DECLARE_CHARGE', 9), AI_COLOR_CHARGE);
  assert.equal(aiHighlightColor('PILE_IN', 10), AI_COLOR_CHARGE);
  assert.equal(aiHighlightColor('USE_WINDOW_STRATAGEM', 8), '');
  assert.deepEqual([AI_COLOR_MOVE, AI_COLOR_SHOOT, AI_COLOR_CHARGE], ['rgb(51,128,255)', 'rgb(255,38,38)', 'rgb(255,140,26)']);
});

test('highlight lifetime: set by a unit action, kept by unit-less ones, cleared by END_* (Main._on_ai_action_taken)', () => {
  let h = aiHighlightAfter(null, { type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'A' }, 7);
  assert.deepEqual(h, { unitId: 'A', color: AI_COLOR_MOVE });
  h = aiHighlightAfter(h, { type: 'DECLINE_WINDOW_STRATAGEM' }, 7);
  assert.deepEqual(h, { unitId: 'A', color: AI_COLOR_MOVE });
  h = aiHighlightAfter(h, { type: 'SHOOT', actor_unit_id: 'A' }, 8);
  assert.equal(h?.color, AI_COLOR_SHOOT);
  assert.equal(aiHighlightAfter(h, { type: 'END_SHOOTING' }, 8), null);
  assert.deepEqual(aiHighlightAfter(h, { type: 'END_SCORING', unit_id: 'A' }, 11), h, 'END_SCORING neither clears nor draws');
});

test('highlight rings: one per live model, max(bounds)/2 + 6 (AIUnitHighlight)', () => {
  const svg = aiHighlightSvg(state(), { unitId: 'B', color: AI_COLOR_SHOOT });
  assert.match(svg, /<g class="ai-highlight" data-unit="B" data-color="rgb\(255,38,38\)" data-count="2"/);
  const r = (32 / 2) * (40 / 25.4) + 6;
  assert.match(svg, new RegExp(`class="ring" r="${Math.round(r * 100) / 100}"`));
  assert.match(svg, /dur="2.09s" repeatCount="indefinite"/, '0.7 + 0.3 sin(3t): a 2π/3 s period');
  assert.equal(aiHighlightSvg(state(), null), '');
});

test('targeting line: closest live models, both signal shapes, the summary on the first target only', () => {
  assert.deepEqual(closestModelPositions(state(), 'A', 'B'), { from: { x: 140, y: 100 }, to: { x: 300, y: 100 } }, 'the dead model at 200 is skipped');
  const ev = [
    { type: 'phase_signal', name: 'ai_shooting_visual', data: { shooter_id: 'A', target_data: [{ target_unit_id: 'B', weapon_names: ['Big shoota', 'Rokkit'] }, { target_unit_id: 'A' }], hits: 3, wounds: 2, casualties: 1 } },
    { type: 'phase_signal', name: 'ai_shooting_visual', data: { unit_id: 'B', targets: [{ target_unit_id: 'A', weapon_names: ['Slugga'] }], summary: { hits: 1, wounds: 0, casualties: 0 } } },
    { type: 'phase_signal', name: 'unit_selected_for_shooting', data: {} },
  ];
  const shots = aiShotsFrom(state(), ev);
  assert.deepEqual(shots.map((s) => [s.shooterId, s.targetId, s.weapons, s.summary]), [
    ['A', 'B', 'Big shoota, Rokkit', '3 hits, 2 wounds → 1 slain'],
    ['A', 'A', '', ''],
    ['B', 'A', 'Slugga', '1 hits, 0 wounds'],
  ]);
  const svg = aiShotsSvg(shots.slice(0, 1), 2);
  assert.match(svg, /class="core"[^>]*stroke="rgb\(255,38,26\)" stroke-opacity="0.85" stroke-width="3"/);
  assert.match(svg, /attributeName="stroke-dashoffset" from="160" to="0" begin="2s" dur="0.25s"/, 'drawn in 0.25 s');
  assert.match(svg, /attributeName="opacity" from="1" to="0" begin="4.1s" dur="0.8s"/, 'fades after 0.25 + 0.35 + 1.5 s');
  assert.match(svg, /data-text="3 hits, 2 wounds → 1 slain"/);
  assert.match(svg, /to="0 -50" begin="2s" dur="2.5s"/, 'the float rises 50 px in 2.5 s');
  assert.equal(AI_SHOT_TOTAL_MS, 2900);
  assert.equal(aiShotsSvg([]), '');
});

test('token slide: models moved 1 px+ since the last render, not the local drag; 0.25 s + 0.0005 s/px, max 0.6 s', () => {
  const s1 = state();
  const prev = modelPositions(s1);
  assert.deepEqual(tokenSlides(null, prev), [], 'the first render slides nothing');
  const s2 = state();
  s2.units.A.models[0].position = { x: 100, y: 500 }; // 400 px: 0.45 s
  s2.units.A.models[1].position = { x: 140.5, y: 100 }; // under 1 px: snaps
  s2.units.B.models[0].position = { x: 400, y: 2000 }; // 1900 px: capped at 0.6 s
  const sl = tokenSlides(prev, modelPositions(s2));
  assert.deepEqual(sl.map((x) => [x.unitId, x.modelId, x.dx, x.dy, x.durS]), [['A', 'm1', 0, -400, 0.45], ['B', 'm1', 0, -1900, 0.6]]);
  assert.deepEqual(tokenSlides(prev, modelPositions(s2), new Set(['A'])).map((x) => x.unitId), ['B'], "the local player's drop does not slide");
  assert.match(slideAnimation(sl[0]!, 1.25), /type="translate" from="0 -400" to="0 0" begin="1.25s" dur="0.45s" calcMode="spline"/);
});

test('a sliding token takes no presses until its slide ends (g70 fixed #514: Blade Champion C sliding over Battlewagon Alpha)', () => {
  const sl = { unitId: 'U_BLADE_CHAMPION_C', modelId: 'm1', dx: -80, dy: 60, durS: 0.4 };
  assert.equal(slideRemainingMs(sl, 1000, 1000), 400, 'just begun: its whole duration left');
  assert.equal(slideWrapperPointerEvents(sl, 1000, 1000), 'none', 'begun: the wrapper takes no pointer events (a press reaches the token under it)');
  assert.equal(slideWrapperPointerEvents(sl, 1000, 1399), 'none', 'still running 1 ms before the end');
  assert.equal(slideRemainingMs(sl, 1000, 1400), 0, 'over at its duration');
  assert.equal(slideWrapperPointerEvents(sl, 1000, 1400), null, 'over: the token takes presses again');
  assert.equal(slideWrapperPointerEvents(sl, 1000, 5000), null, 'a re-render long after: no pointer-events set');
});
