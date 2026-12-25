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

import type { Dict } from '../src/flows.ts';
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

test('Rapid Ingress: END_MOVEMENT -> P2 picks a unit (USE_RAPID_INGRESS per eligible unit) -> set up with PLACE_RAPID_INGRESS_REINFORCEMENT', async () => {
  const F = await import('../src/flows.ts');
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'rapid-ingress'), { seats: 'human' });
  assert.equal(s.phase, 7);
  const end = availableActionsFor(s.ctx, s.state).actions.find((a) => a.type === 'END_MOVEMENT')!;
  const { description: _d, ...clean } = end;
  assert.ok(s.dispatch(clean).success);
  const d = F.decisionsFrom(s.lastEvents).find((x) => x.kind === 'rapid_ingress');
  assert.ok(d, 'the Rapid Ingress decision for P2');
  const ans = F.decisionAnswers((a) => s.validate(a), [], d!, s.state);
  assert.deepEqual(ans.map((a) => a.type), ['USE_RAPID_INGRESS', 'USE_RAPID_INGRESS', 'DECLINE_RAPID_INGRESS']);
  const use = ans.find((a) => a.unit_id === 'U_WARBIKERS_C')!;
  const { description: _u, ...useClean } = use;
  assert.ok(s.dispatch(useClean).success);
  const ri = F.rapidIngressPending(s.state);
  assert.deepEqual(ri, { unitId: 'U_WARBIKERS_C', player: 2 });
  let ok: ReturnType<typeof reinforcementPlacementPreview> | null = null;
  for (let y = 40; y < 2400 && !ok; y += 40) for (const x of [40, 1720]) {
    const p = reinforcementPlacementPreview(s.ctx, s.state as never, ri!.unitId, arrivalPositions(s.state, ri!.unitId, x, y), {});
    if (p.valid) { ok = p; break; }
  }
  assert.ok(ok, 'a legal Rapid Ingress set-up');
  assert.equal(ok!.action.type, 'PLACE_RAPID_INGRESS_REINFORCEMENT');
  assert.equal(ok!.action.player, 2);
  const v = s.dispatchAll([ok!.action as Dict]);
  assert.ok(v.valid, v.reason);
  assert.equal(F.rapidIngressPending(s.state), null);
  assert.notEqual(Number(s.state.units[ri!.unitId].status), 7);
});
