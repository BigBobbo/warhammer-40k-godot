// Z2 gap sweep rows 60 / 61 (fight-drag.ts): the pile-in drag keeps locked (base-contact) models in place, holds the
// moving models inside the 3" cap while dragging, and snaps a single dragged model into base contact within 0.6".
// Godot saves at the FIGHT start, as engagement.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { modelDistancePxState } from '@w40k/engine/rules/state-geometry';
import * as F from '../src/flows.ts';
import { liveSessionFromRecipe } from '../src/setup.ts';
import { engineTables } from './support/cf-g01.ts';
import { fightMoveAids } from '../src/engagement.ts';
import { PILEIN_SNAP_ZONE_INCHES, fightDragAdjust } from '../src/fight-drag.ts';
import type { Dict } from '../src/flows.ts';

type Live = { ctx: never; state: Dict; dispatch(a: Dict): { success: boolean } };

function fight(save: string): Live {
  const r = loadSave(readFileSync(new URL(`../../../../40k/tests/saves/${save}.w40ksave`, import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  r.state.meta.phase = 10;
  const s = liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'start' } as never) as unknown as Live;
  for (let i = 0; i < 4; i++) { const w = F.pendingWindow(s.state); if (!w) break; assert.ok(s.dispatch(F.declineWindowAction(w)).success); }
  return s;
}

const UNIT = 'U_BEAST_SNAGGA_BOYZ_A';
const enemiesOf = (state: Dict, unitId: string): Array<{ uid: string; m: Dict }> => {
  const owner = Number(state.units[unitId].owner);
  const out: Array<{ uid: string; m: Dict }> = [];
  for (const [uid, u] of Object.entries(state.units as Dict)) if (Number((u as Dict).owner) !== owner) for (const m of ((u as Dict).models ?? []) as Dict[]) if (m.alive !== false && m.position) out.push({ uid, m });
  return out;
};
const nearest = (state: Dict, unitId: string, model: Dict): { uid: string; m: Dict; gap: number } => {
  let best: { uid: string; m: Dict; gap: number } | null = null;
  for (const e of enemiesOf(state, unitId)) {
    const gap = modelDistancePxState(model, e.m) / 40;
    if (!best || gap < best.gap) best = { ...e, gap };
  }
  return best!;
};

test('row 60: a whole-unit drag far past the cap is scaled back so no model moves more than 3"', () => {
  const s = fight('ork11e_o34_hunt');
  const aids = fightMoveAids(s.ctx, s.state, UNIT, 'pile_in')!;
  assert.equal(aids.capInches, 3);
  const r = fightDragAdjust(s.ctx, s.state, UNIT, 'pile_in', null, 400, 0, null);
  assert.equal(r.clamped, true);
  assert.equal(r.only, null);
  assert.ok(Math.abs(Math.hypot(r.dx, r.dy) / 40 - 3) < 0.01, `moved ${Math.hypot(r.dx, r.dy) / 40}"`);
  // within the cap: untouched
  const r2 = fightDragAdjust(s.ctx, s.state, UNIT, 'pile_in', null, 0, 40, null);
  assert.deepEqual([r2.dx, r2.dy, r2.clamped], [0, 40, false]);
});

test('row 60: from a drafted position the cap is measured from where the model started, not the draft', () => {
  const s = fight('ork11e_o34_hunt');
  const m0 = fightMoveAids(s.ctx, s.state, UNIT, 'pile_in')!.models[0];
  const only = new Set([`${m0.unitId}/${m0.modelId}`]);
  const base = { [m0.key]: { x: m0.original.x + 80, y: m0.original.y } };
  const r = fightDragAdjust(s.ctx, s.state, UNIT, 'pile_in', base, 200, 0, only);
  // 2" already drafted: 1" left on that line (unless a snap pulled it, which stays inside the cap too)
  const end = { x: base[m0.key].x + r.dx, y: base[m0.key].y + r.dy };
  assert.ok(Math.hypot(end.x - m0.original.x, end.y - m0.original.y) / 40 <= 3 + 1e-6);
  if (!r.snapped) assert.ok(Math.abs(r.dx - 40) < 0.02 && Math.abs(r.dy) < 0.02, JSON.stringify(r));
});

test('row 60: a single model dropped within 0.6" of an enemy base snaps into base contact (and not from farther)', () => {
  const s = fight('ork11e_o34_hunt');
  const aids = fightMoveAids(s.ctx, s.state, UNIT, 'pile_in')!;
  // the model closest to an enemy that a 3" move can bring 0.4" short of contact
  let pick: { key: string; unitId: string; modelId: string; original: { x: number; y: number }; e: { uid: string; m: Dict; gap: number } } | null = null;
  for (const mv of aids.models) {
    const model = (s.state.units[mv.unitId].models as Dict[]).find((q) => String(q.id) === mv.modelId)!;
    const e = nearest(s.state, UNIT, model);
    if (e.gap > 0.4 && e.gap - 0.4 <= 2.9 && (!pick || e.gap < pick.e.gap)) pick = { ...mv, e };
  }
  assert.ok(pick, 'a model can get within 0.4" of an enemy on a 3" move');
  const p = pick!;
  const ex = Number(p.e.m.position.x);
  const ey = Number(p.e.m.position.y);
  const len = Math.hypot(ex - p.original.x, ey - p.original.y);
  const ux = (ex - p.original.x) / len;
  const uy = (ey - p.original.y) / len;
  const only = new Set([`${p.unitId}/${p.modelId}`]);
  const model = (s.state.units[p.unitId].models as Dict[]).find((q) => String(q.id) === p.modelId)!;
  for (const [short, snaps] of [[0.4, true], [1.2, false]] as const) {
    const step = (p.e.gap - short) * 40;
    const r = fightDragAdjust(s.ctx, s.state, UNIT, 'pile_in', null, ux * step, uy * step, only);
    const end = { x: p.original.x + r.dx, y: p.original.y + r.dy };
    const gap = modelDistancePxState({ ...model, position: end }, p.e.m) / 40;
    if (snaps) {
      assert.equal(r.snapped, p.e.uid, JSON.stringify(r));
      assert.ok(gap >= -0.001 && gap <= 0.1, `in base contact after the snap (${gap.toFixed(3)}")`);
      assert.ok(Math.hypot(r.dx, r.dy) / 40 <= 3 + 1e-6);
    } else {
      assert.equal(r.snapped, '', `${short}" short (> ${PILEIN_SNAP_ZONE_INCHES}") does not snap`);
      assert.ok(Math.abs(gap - short) < 0.05, `left ${gap.toFixed(2)}" short`);
    }
  }
});

test('row 61: a model already in base contact is locked: a whole-unit drag leaves it, picking it alone moves nothing', () => {
  const s = fight('ork11e_o34_hunt');
  // setup: model 0 of the unit put in base contact with its nearest enemy model (edge gap 0.05")
  const model = (s.state.units[UNIT].models as Dict[])[0];
  const e = nearest(s.state, UNIT, model);
  const ex = Number(e.m.position.x);
  const ey = Number(e.m.position.y);
  const vx = Number(model.position.x) - ex;
  const vy = Number(model.position.y) - ey;
  const len = Math.hypot(vx, vy);
  for (let i = 0; i < 4; i++) {
    const gap = modelDistancePxState(model, e.m) - 0.05 * 40;
    const l = Math.hypot(Number(model.position.x) - ex, Number(model.position.y) - ey) || len;
    model.position = { x: Number(model.position.x) - ((Number(model.position.x) - ex) / l) * gap, y: Number(model.position.y) - ((Number(model.position.y) - ey) / l) * gap };
  }
  const aids = fightMoveAids(s.ctx, s.state, UNIT, 'pile_in')!;
  const locked = aids.models.filter((m) => m.locked);
  assert.deepEqual(locked.map((m) => m.key), ['0']);
  const r = fightDragAdjust(s.ctx, s.state, UNIT, 'pile_in', null, 20, 20, null);
  assert.deepEqual(r.locked, ['0']);
  assert.ok(r.only && !r.only.has(`${UNIT}/${String(model.id)}`) && r.only.size === aids.models.length - 1, `the others move (${r.only?.size})`);
  const act = F.fightMoveAction(s.state, 'PILE_IN', UNIT, r.dx, r.dy, r.only);
  assert.ok(!('0' in act.movements) && Object.keys(act.movements).length === aids.models.length - 1);
  const alone = fightDragAdjust(s.ctx, s.state, UNIT, 'pile_in', null, 20, 20, new Set([`${UNIT}/${String(model.id)}`]));
  assert.deepEqual([alone.dx, alone.dy, alone.locked, alone.only?.size], [0, 0, ['0'], 0]);
});
