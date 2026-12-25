// Board parity #11 (row 53): the Strategic Reserves set-up band (reserves-band.ts, Godot StrategicReservesZoneVisual).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isStrategicReservesPlacement, reservesBand, reservesBandSvg } from '../src/reserves-band.ts';

const state = (round: number) => ({
  meta: { battle_round: round, active_player: 2 },
  board: { size: { width: 44, height: 60 }, deployment_zones: [{ player: 1, poly: [{ x: 0, y: 0 }, { x: 44, y: 0 }, { x: 44, y: 12 }, { x: 0, y: 12 }] }, { player: 2, poly: [{ x: 0, y: 48 }, { x: 44, y: 48 }, { x: 44, y: 60 }, { x: 0, y: 60 }] }] },
  units: { K: { owner: 2, reserve_type: 'strategic_reserves', models: [{ base_mm: 50.8 }] }, D: { owner: 2, reserve_type: 'deep_strike', models: [{ base_mm: 32 }] } },
});

test('which placements show it (Main._is_strategic_reserves_placement)', () => {
  const s = state(2);
  assert.equal(isStrategicReservesPlacement(s, 'K'), true);
  assert.equal(isStrategicReservesPlacement(s, 'D'), false);
  assert.equal(isStrategicReservesPlacement(s, 'K', 'deep_strike'), false, 'the DeepStrikePlacementDialog choice wins');
  assert.equal(isStrategicReservesPlacement(s, 'D', 'strategic_reserves'), true);
  assert.equal(isStrategicReservesPlacement(s, ''), false);
});

test('band inset by the base radius; the opponent DZ carved out before round 3 only', () => {
  const b = reservesBand(state(2), 'K', 2)!;
  // 50.8 mm base: 1" radius -> centres from 1" to 5" off each edge
  assert.equal(b.outer, 40);
  assert.equal(b.inner, 200);
  assert.deepEqual(b.rects[0], [40, 40, 1720, 200]);
  // P1's zone (the top 12") cuts the top band and the top of both side bands
  assert.equal(b.banned.length, 3);
  assert.deepEqual(b.banned[0]!.map((p) => [p.x, p.y]).sort(), [[40, 40], [40, 200], [1720, 40], [1720, 200]].sort());
  const svg = reservesBandSvg(b);
  assert.match(svg, /<g class="reserves-band" data-banned="3"/);
  assert.match(svg, /mask="url\(#sr-legal\)"/);
  assert.match(svg, /Opponent&#39;s DZ|Opponent's DZ — barred until battle round 3/);
  assert.match(svg, /Reserves: wholly within 6&quot; of edge/);
  const late = reservesBand(state(3), 'K', 2)!;
  assert.equal(late.banned.length, 0);
  assert.doesNotMatch(reservesBandSvg(late), /mask=|band-banned/);
  assert.equal(reservesBandSvg(null), '');
});
