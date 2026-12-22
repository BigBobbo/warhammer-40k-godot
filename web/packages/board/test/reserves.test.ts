// Reserves arrival on the board (Phase 5, matrix §4 "Reserves arrival / Deep Strike placement"):
// the formation the board places, judged by Y3's reinforcementPlacementPreview (MovementPhase's own
// PLACE_REINFORCEMENT validator and errors) and dispatched as the action it builds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reinforcementExclusionBubbles, reinforcementPlacementPreview } from '@w40k/engine/preview/movement';
import { liveSessionFromBundle, resolveAnchor } from '../src/index.ts';
import { arrivalPositions } from '../src/setup.ts';
import { availableActionsFor } from '../src/actions.ts';
import { B, engineTables } from './support/cf-g01.ts';

type Dict = { [k: string]: any };
const U = 'U_DEFFKOPTAS_B';

test('reserves anchor: R2 P2 MOVEMENT, the Strategic Reserves units are offered PLACE_REINFORCEMENT', () => {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'reserves'), { seats: 'human' });
  assert.equal(s.phase, 7);
  const offered = availableActionsFor(s.ctx, s.state).actions.filter((a) => a.type === 'PLACE_REINFORCEMENT').map((a) => String(a.unit_id));
  assert.ok(offered.includes(U), offered.join());
  assert.equal(Number(s.state.units[U].status), 7);
});

test('a placement next to an enemy is refused with the phase\'s reason; a legal one arrives', () => {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'reserves'), { seats: 'human' });
  const bubbles = reinforcementExclusionBubbles(s.state as never, U);
  assert.ok(bubbles.length > 0 && bubbles.every((b) => b.kind === 'enemy' || b.kind === 'omni_scramblers'));
  const enemy = bubbles[0].center;
  const near = reinforcementPlacementPreview(s.ctx, s.state as never, U, arrivalPositions(s.state, U, enemy.x + 60, enemy.y), {});
  assert.equal(near.valid, false);
  assert.ok(near.errors.length > 0, 'Godot errors');
  let ok: ReturnType<typeof reinforcementPlacementPreview> | null = null;
  for (let y = 60; y < 2400 && !ok; y += 80) for (let x = 60; x < 1760 && !ok; x += 80) {
    const p = reinforcementPlacementPreview(s.ctx, s.state as never, U, arrivalPositions(s.state, U, x, y), {});
    if (p.valid) ok = p;
  }
  assert.ok(ok, 'a legal arrival exists');
  assert.equal(ok!.action.type, 'PLACE_REINFORCEMENT');
  const v = s.dispatchAll([ok!.action as Dict]);
  assert.ok(v.valid, v.reason);
  assert.notEqual(Number(s.state.units[U].status), 7, 'on the board');
});
