// Z2 gap row 59 (fight-drag.ts pivots): FightController's pile-in / consolidate pivot. A turned non-round base pays the
// pivot cost (2") out of the 3" cap (_effective_pile_in_cap_inches), the drag clamp holds the turned model inside its
// reduced cap (fightDragAdjust pivotCost), _enforce_effective_cap_after_pivot pulls an already-moved model back, and the
// engine takes the action's `rotations` (FightPhase._fight_effective_move_cap / moveChanges). sm11e_m3a_active at the
// FIGHT start: Outrider Squad A (three oval bikes) piles in. The real right-drag / Q / E are in scripts/e2e.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import * as F from '../src/flows.ts';
import { liveSessionFromRecipe } from '../src/setup.ts';
import { engineTables } from './support/cf-g01.ts';
import { fightMoveAids } from '../src/engagement.ts';
import { clampAfterPivot, fightDraftKeyOf, fightDraftModel, fightDragAdjust, fightPivotCosts } from '../src/fight-drag.ts';
import type { Dict } from '../src/flows.ts';

type Live = { ctx: never; state: Dict; dispatch(a: Dict): { success: boolean }; validate(a: Dict): { valid: boolean; reason: string } };
const UNIT = 'U_OUTRIDER_SQUAD_A';

function fight(): Live {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/sm11e_m3a_active.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  r.state.meta.phase = 10;
  const s = liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'start' } as never) as unknown as Live;
  for (let i = 0; i < 4; i++) { const w = F.pendingWindow(s.state); if (!w) break; assert.ok(s.dispatch(F.declineWindowAction(w)).success); }
  return s;
}

/** The first unlocked bike, its draft key, and the unit vector to its aim point (closest enemy). */
function bike(s: Live): { key: string; m: Dict; ux: number; uy: number } {
  const aids = fightMoveAids(s.ctx, s.state, UNIT, 'pile_in', null)!;
  const fm = aids.models.find((x) => !x.locked && x.aim)!;
  assert.ok(fm, 'an unlocked bike with an aim point');
  const m = fightDraftModel(s.state, UNIT, fm.key)!.model;
  const len = Math.hypot(fm.aim!.x - fm.original.x, fm.aim!.y - fm.original.y);
  return { key: fm.key, m, ux: (fm.aim!.x - fm.original.x) / len, uy: (fm.aim!.y - fm.original.y) / len };
}

test('row 59: a turned oval bike costs 2" of its 3" cap; an unturned (or round) one costs nothing', () => {
  const s = fight();
  const b = bike(s);
  assert.equal(String(b.m.base_type), 'oval');
  assert.equal(fightDraftKeyOf(s.state, UNIT, UNIT, String(b.m.id)), b.key);
  assert.deepEqual(fightPivotCosts(s.ctx, s.state, UNIT, { [b.key]: Number(b.m.rotation ?? 0) + Math.PI / 12 }), { [b.key]: 2 });
  assert.deepEqual(fightPivotCosts(s.ctx, s.state, UNIT, { [b.key]: Number(b.m.rotation ?? 0) }), {}, 'the same facing is no pivot');
});

test('row 59: the drag clamp holds a turned bike to 1" (3" - 2" pivot) and an unturned one to 3"', () => {
  const s = fight();
  const b = bike(s);
  const only = new Set([`${UNIT}/${String(b.m.id)}`]);
  const far = 5 * 40;
  const plain = fightDragAdjust(s.ctx, s.state, UNIT, 'pile_in', null, b.ux * far, b.uy * far, only);
  const turned = fightDragAdjust(s.ctx, s.state, UNIT, 'pile_in', null, b.ux * far, b.uy * far, only, { [b.key]: 2 });
  const inch = (a: { dx: number; dy: number }) => Math.hypot(a.dx, a.dy) / 40;
  assert.ok(turned.clamped && inch(turned) <= 1 + 0.02, `turned: ${inch(turned).toFixed(2)}"`);
  if (!plain.snapped) assert.ok(inch(plain) > 2.9 && inch(plain) <= 3 + 0.02, `unturned: ${inch(plain).toFixed(2)}"`);
});

test('row 59: _enforce_effective_cap_after_pivot pulls a 2.5" drafted bike back to 1" along its move line; 0.8" stays', () => {
  const s = fight();
  const b = bike(s);
  const o = { x: Number(b.m.position.x), y: Number(b.m.position.y) };
  const rot = { [b.key]: Number(b.m.rotation ?? 0) + Math.PI / 6 };
  const at = (inches: number) => ({ x: o.x + b.ux * inches * 40, y: o.y + b.uy * inches * 40 });
  const pulled = clampAfterPivot(s.ctx, s.state, UNIT, 'pile_in', { [b.key]: at(2.5) }, rot, b.key);
  const d = Math.hypot(pulled[b.key].x - o.x, pulled[b.key].y - o.y) / 40;
  assert.ok(Math.abs(d - 1) < 0.01, `pulled back to ${d.toFixed(3)}"`);
  assert.ok(Math.abs((pulled[b.key].x - o.x) * b.uy - (pulled[b.key].y - o.y) * b.ux) < 0.5, 'along the move line');
  const near = { [b.key]: at(0.8) };
  assert.equal(clampAfterPivot(s.ctx, s.state, UNIT, 'pile_in', near, rot, b.key), near);
});

test('row 59: the engine takes PILE_IN rotations — a 0.8" turned pile-in writes the facing; 2.5" turned is over the cap', () => {
  const s = fight();
  const b = bike(s);
  const o = { x: Number(b.m.position.x), y: Number(b.m.position.y) };
  const rot = Number(b.m.rotation ?? 0) + Math.PI / 6;
  const act = (inches: number): Dict => ({ type: 'PILE_IN', actor_unit_id: UNIT, unit_id: UNIT, movements: { [b.key]: { x: o.x + b.ux * inches * 40, y: o.y + b.uy * inches * 40 } }, rotations: { [b.key]: rot } });
  const over = s.validate(act(2.5));
  assert.ok(!over.valid && /pivot cost/.test(over.reason), over.reason);
  const ok = s.validate(act(0.8));
  assert.ok(ok.valid, ok.reason);
  assert.ok(s.dispatch(act(0.8)).success);
  assert.ok(Math.abs(Number(fightDraftModel(s.state, UNIT, b.key)!.model.rotation) - rot) < 1e-9);
});
