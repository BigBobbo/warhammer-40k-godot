// Phase 5 movement readouts (move-preview.ts over @w40k/engine/preview/movement) on cf_g01's
// first live MOVEMENT (human seats): the move state of a unit not moving yet is the state after
// its BEGIN_NORMAL_MOVE (LiveSession.trialState), as the board measures a drag.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveSessionFromBundle, resolveAnchor } from '../src/index.ts';
import type { LiveSession } from '../src/index.ts';
import { movePreview, movePreviewSvg, nearBoardEdge, PX_PER_INCH } from '../src/move-preview.ts';
import { B, engineTables } from './support/cf-g01.ts';

import type { Dict } from '../src/flows.ts';
const U = 'U_CUSTODIAN_GUARD_B';

function setup(): { s: LiveSession; ms: { state: Dict; ctx: LiveSession['ctx'] }; m: Dict } {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'movement'), { seats: 'human' });
  const t = s.trialState([{ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: U }]);
  assert.ok(t.verdict.valid, t.verdict.reason);
  const m = (t.state.units[U].models as Dict[]).find((x) => x.alive !== false)!;
  return { s, ms: { state: t.state, ctx: t.ctx }, m };
}

test('trialState: the scratch state after BEGIN_NORMAL_MOVE has the move; the session state is untouched', () => {
  const { s, ms } = setup();
  assert.ok(ms.state.phase_state.movement?.active_moves?.[U] ?? ms.state.phase_state?.movement, 'active move in the scratch state');
  assert.equal(s.trial([{ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: U }]).valid, true);
  assert.notEqual(ms.state, s.state);
});

test('a short drag: green ruler, cost = straight inches on open ground, left = cap - cost, not clamped', () => {
  const { ms, m } = setup();
  const from = { x: Number(m.position.x), y: Number(m.position.y) };
  // try a few directions for a leg with no terrain penalty
  let p = null as ReturnType<typeof movePreview> | null;
  for (let a = 0; a < 16 && (p === null || p.terrainPenaltyInches > 0 || p.rejection !== ''); a++) {
    const ang = (a * Math.PI) / 8;
    p = movePreview({ ...ms, unitId: U, sourceUnitId: U, modelId: String(m.id), from, cursor: { x: from.x + 2 * PX_PER_INCH * Math.cos(ang), y: from.y + 2 * PX_PER_INCH * Math.sin(ang) } });
  }
  assert.ok(p);
  assert.ok(p!.capInches !== null && p!.capInches > 2, `cap ${p!.capInches}`);
  assert.equal(p!.clamped, false);
  assert.ok(Math.abs(p!.costInches - 2) < 0.01, `cost ${p!.costInches}`);
  assert.ok(Math.abs(p!.leftAfterInches! - (p!.capInches! - 2)) < 0.01);
  assert.equal(p!.rulerLabel, '2.0"', 'Godot\'s ruler label within the move');
  assert.ok(p!.runs.length >= 1 && p!.runs.every((r) => r.color_slot === 'CONFIRMED_GREEN'), JSON.stringify(p!.runs.map((r) => r.color_slot)));
  const svg = movePreviewSvg(p!);
  assert.match(svg, /class="range-circle"/);
  assert.match(svg, /data-slot="CONFIRMED_GREEN"/);
  assert.match(svg, /left<\/text>/);
});

test('an over-range drag is clamped to the move; the ruler shows the red run beyond it', () => {
  const { ms, m } = setup();
  const from = { x: Number(m.position.x), y: Number(m.position.y) };
  const p = movePreview({ ...ms, unitId: U, sourceUnitId: U, modelId: String(m.id), from, cursor: { x: from.x, y: from.y - 30 * PX_PER_INCH } });
  assert.equal(p.clamped, true);
  assert.ok(p.costInches <= p.capInches! + 0.05, `cost ${p.costInches} within cap ${p.capInches}`);
  assert.ok(p.leftAfterInches! >= -0.05 && p.leftAfterInches! < 0.1, `left ${p.leftAfterInches}`);
  assert.ok(p.runs.some((r) => r.color_slot === 'INVALID_RED'), 'red beyond the budget');
  assert.match(p.rulerLabel, /out of reach$/, `the ruler label at the cursor: ${p.rulerLabel}`);
  assert.match(movePreviewSvg(p), /data-clamped="true"/);
  // unclamped: Godot's rejection names the cap
  const q = movePreview({ ...ms, unitId: U, sourceUnitId: U, modelId: String(m.id), from, cursor: p.cursor, clamp: false });
  assert.match(q.rejection, /^Movement exceeds .*cap/);
});

test('one model dragged: coherency lines to every other model + the verdict', () => {
  const { ms, s, m } = setup();
  const from = { x: Number(m.position.x), y: Number(m.position.y) };
  const others = (s.state.units[U].models as Dict[]).filter((x) => x.alive !== false).length - 1;
  const near = movePreview({ ...ms, unitId: U, sourceUnitId: U, modelId: String(m.id), from, cursor: { x: from.x + 4, y: from.y }, single: true });
  assert.equal(near.coherency?.lines.length, others);
  assert.equal(near.coherency?.coherent, true);
  const far = movePreview({ ...ms, unitId: U, sourceUnitId: U, modelId: String(m.id), from, cursor: { x: from.x, y: from.y - 6 * PX_PER_INCH }, single: true, clamp: false });
  assert.equal(far.coherency?.coherent, false, far.coherency?.status);
  assert.match(movePreviewSvg(far), /Out of coherency/);
});

test('engagement-range rings: one per alive enemy model, base radius + 2" (11e)', async () => {
  const { engagementRings } = await import('../src/move-preview.ts');
  const { s } = setup();
  const rings = engagementRings(s.state, U);
  const owner = s.state.units[U].owner;
  const enemies = Object.values(s.state.units as Dict).filter((u: Dict) => u.owner !== owner).flatMap((u: Dict) => (u.models as Dict[]).filter((m) => m.alive !== false && m.position));
  assert.equal(rings.length, enemies.length);
  const m = enemies[0];
  assert.ok(Math.abs(rings[0].r - ((Number(m.base_mm) / 2 / 25.4) * 40 + 80)) < 1e-6, `${rings[0].r}`);
});

test('confirmed paths: after a confirmed move, original -> final position per model (> 5px)', async () => {
  const { confirmedPaths, confirmedPathsSvg } = await import('../src/move-preview.ts');
  const { unitMoveActions } = await import('../src/index.ts');
  const { s } = setup();
  const P = 'U_PROSECUTORS_A';
  const before = (s.state.units[P].models as Dict[]).filter((m) => m.alive !== false).map((m) => ({ ...m.position }));
  assert.ok(s.dispatchAll(unitMoveActions(s.state, P, -55, 23, true)).valid);
  const paths = confirmedPaths(s.state, P);
  assert.equal(paths.length, before.length);
  for (const p of paths) assert.ok(Math.abs(p.to.x - p.from.x - -55) < 0.01 && Math.abs(p.to.y - p.from.y - 23) < 0.01, JSON.stringify(p));
  assert.match(confirmedPathsSvg(paths, '#3d7bd9'), new RegExp(`class="move-trails" data-count="${before.length}"`));
  assert.deepEqual(confirmedPaths(s.state, 'U_CUSTODIAN_GUARD_A'), [], 'no move, no trails');
});

test('board-edge warning (MovementController._update_board_edge_warning, T-094): within 1.5" of an edge', () => {
  const { ms, m } = setup();
  const w = Number(ms.state.board.size.width) * PX_PER_INCH;
  const h = Number(ms.state.board.size.height) * PX_PER_INCH;
  assert.equal(nearBoardEdge(ms.state, { x: w / 2, y: h / 2 }), false, 'centre');
  assert.equal(nearBoardEdge(ms.state, { x: 1.4 * PX_PER_INCH, y: h / 2 }), true, 'left 1.4"');
  assert.equal(nearBoardEdge(ms.state, { x: 1.6 * PX_PER_INCH, y: h / 2 }), false, 'left 1.6"');
  assert.equal(nearBoardEdge(ms.state, { x: w / 2, y: h - 1 * PX_PER_INCH }), true, 'bottom 1"');
  assert.equal(nearBoardEdge(ms.state, { x: w - 0.5 * PX_PER_INCH, y: h / 2 }), true, 'right 0.5"');
  const from = { x: Number(m.position.x), y: Number(m.position.y) };
  const far = movePreview({ ...ms, unitId: U, sourceUnitId: U, modelId: String(m.id), from, cursor: from });
  assert.equal(far.nearEdge, nearBoardEdge(ms.state, from));
  const edge = movePreview({ ...ms, unitId: U, sourceUnitId: U, modelId: String(m.id), from, cursor: { x: PX_PER_INCH, y: from.y }, clamp: false });
  assert.equal(edge.nearEdge, true);
  const svg = movePreviewSvg(edge);
  assert.match(svg, /data-near-edge="true"/);
  assert.match(svg, /fill="#ff6633">\[Near Edge!\]<\/text>/);
});
