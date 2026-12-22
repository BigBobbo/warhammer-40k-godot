// preview/movement.ts: MovementController's ruler / clamp / rejection / coherency
// rules as engine queries (Phase 5 movement UX). Unit cases for the drag
// geometry, plus parity with MovementPhase on every recorded STAGE_MODEL_MOVE of
// a codex-free game: a move the phase accepts is one the preview does not reject.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { basename } from 'node:path';
import { vec } from '../src/compat/f32.ts';
import type { V } from '../src/compat/f32.ts';
import { readReplayFile } from '../src/replay/cli.ts';
import { toReplaySource } from '../src/replay/source.ts';
import { replaySegments, segmentContext } from '../src/replay/segments.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { cloneValue } from '../src/core/diff.ts';
import { Phase } from '../src/state/schema.ts';
import type { Action, EngineContext, State } from '../src/core/registry.ts';
import { activeMoves } from '../src/phases/movement/local.ts';
import { checkUnitCoherency } from '../src/phases/setup/placement.ts';
import {
  clampDragToBudget, coherencyPreview, computeDragSegments, dragBudgetForUnit, effectiveMoveCap, moveRejection,
  modelMoveSpent, splitPathByBudget, unitMovePreview,
} from '../src/preview/movement.ts';

type Dict = { [k: string]: any };
const pxIn = (a: V, b: V): number => Math.hypot(a.x - b.x, a.y - b.y) / 40;

test('clampDragToBudget: affordable cursor unchanged; open ground closed form; surcharged ground bisected to an affordable point', () => {
  const from = vec(0, 0);
  assert.deepEqual(clampDragToBudget(from, vec(200, 0), 6, (p) => pxIn(from, p)), vec(200, 0));
  const open = clampDragToBudget(from, vec(400, 0), 6, (p) => pxIn(from, p));
  assert.ok(Math.abs(open.x - 240) < 1e-3 && open.y === 0, JSON.stringify(open));
  // +2" once past x = 100 px (a 2.5" strip of difficult ground)
  const cost = (p: V): number => pxIn(from, p) + (p.x > 100 ? 2 : 0);
  const c = clampDragToBudget(from, vec(400, 0), 6, cost);
  assert.ok(cost(c) <= 6 + 0.02, `clamped point affordable: ${cost(c)}`);
  assert.ok(c.x > 100 && c.x <= 160 + 0.02 * 40 + 1e-3, `stops inside the surcharged strip, at 4" (+ the 0.02" clamp epsilon): ${c.x}`);
});

test('splitPathByBudget: green to M, yellow to M + advance, red beyond; legs and waypoints keep the spend', () => {
  const runs = splitPathByBudget([vec(0, 0), vec(600, 0)], 0, { move: 6, advance: 6, total: 12 }, (a, b) => pxIn(a, b));
  assert.deepEqual(runs.map((r) => r.color_slot), ['CONFIRMED_GREEN', 'MARGINAL_YELLOW', 'INVALID_RED']);
  assert.ok(Math.abs(runs[0].to.x - 240) < 1e-3 && Math.abs(runs[1].to.x - 480) < 1e-3);
  assert.ok(Math.abs(runs[2].distance_inches - 3) < 1e-3);
  // two legs: 4" then 6"; 2" already spent before the drag -> green ends 4" in (on the second leg at 0")
  const legs = splitPathByBudget([vec(0, 0), vec(160, 0), vec(160, 240)], 2, { move: 6, advance: 0, total: 6 }, (a, b) => pxIn(a, b));
  assert.deepEqual(legs.map((r) => r.color_slot), ['CONFIRMED_GREEN', 'INVALID_RED']);
  assert.equal(legs[0].to.x, 160);
});

const DIR = new URL('./fixtures/replay/', import.meta.url);
const FILE = 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';

/** Engine states just before each recorded STAGE_MODEL_MOVE of the game's MOVEMENT segments. */
function stageCases(): Array<{ ctx: EngineContext; state: State; action: Action }> {
  const src = toReplaySource(readReplayFile(fileURLToPath(new URL(FILE, DIR))) as Dict, basename(FILE));
  const out: Array<{ ctx: EngineContext; state: State; action: Action }> = [];
  let ctx: EngineContext | null = null;
  replaySegments(src, Phase.MOVEMENT, {
    beforeAction: (st) => void applyTokenLoadoutStamping(st),
    ctxFor: (s, e) => (ctx = segmentContext(s, e)),
    atHashPoint: (st, step) => {
      const next = src.steps[step.step + 1];
      if (ctx === null || next?.kind !== 'action' || next.action?.type !== 'STAGE_MODEL_MOVE' || Number(st.meta?.phase) !== Phase.MOVEMENT) return;
      out.push({ ctx, state: cloneValue(st), action: cloneValue(next.action) as Action });
    },
  });
  return out;
}

test('moveRejection agrees with MovementPhase: every recorded STAGE_MODEL_MOVE it validates is not rejected; the preview numbers are the phase\'s', () => {
  const cases = stageCases();
  assert.ok(cases.length > 100, `${cases.length} recorded stage moves`);
  let checked = 0;
  for (const { ctx, state, action } of cases) {
    const unitId = String(action.actor_unit_id);
    const p = (action.payload ?? {}) as Dict;
    const modelId = String(p.model_id);
    const src = String(p.model_source_unit_id ?? '');
    const owner = src !== '' ? src : unitId;
    const md = activeMoves(state)[unitId] as Dict;
    assert.ok(md, `${unitId} is moving`);
    const v = ctx.registry.get(Phase.MOVEMENT)!.validate(ctx, state, action);
    if (!v.valid) continue;
    const staged = ((md.staged_moves ?? []) as Dict[]).filter((s) => String(s.model_id) === modelId && String(s.model_source_unit_id ?? unitId) === owner);
    const model = ((state.units[owner].models ?? []) as Dict[]).find((m) => String(m.id) === modelId) as Dict;
    const at = staged.length > 0 ? staged[staged.length - 1].dest : model.position;
    const pickup = vec(Number(at.x), Number(at.y));
    const dest = vec(Number(p.dest[0]), Number(p.dest[1]));
    const why = moveRejection(ctx, state, unitId, modelId, { pickup }, dest, src);
    assert.equal(why, '', `${unitId}/${modelId} -> ${JSON.stringify(p.dest)}: the phase accepts it, the preview says: ${why}`);
    const cap = effectiveMoveCap(state, unitId);
    assert.equal(cap, Number(md.move_cap_inches) - (md.pivot_cost_applied ? Number(md.pivot_value ?? 0) : 0));
    const view = unitMovePreview(ctx, state, unitId)!;
    const row = view.models.find((r) => r.model_id === modelId && r.source_unit_id === owner)!;
    assert.equal(row.spent_inches, modelMoveSpent(state, unitId, modelId, src));
    assert.equal(row.remaining_inches, cap! - row.spent_inches);
    checked++;
  }
  assert.ok(checked > 100, `${checked} accepted moves checked`);
});

test('coherencyPreview: the verdict is the edition coherency check with the ghost dropped there; single models get none', () => {
  const { ctx, state } = stageCases()[0];
  void ctx;
  const unitId = Object.keys(activeMoves(state))[0];
  const unit = state.units[unitId] as Dict;
  const alive = (unit.models as Dict[]).filter((m) => m.alive !== false);
  const m0 = alive[0];
  const here = vec(Number(m0.position.x), Number(m0.position.y));
  const p = coherencyPreview(state, unitId, String(m0.id), here)!;
  if (alive.length <= 1) {
    assert.equal(p, null);
    return;
  }
  assert.equal(p.lines.length, alive.length - 1);
  const far = coherencyPreview(state, unitId, String(m0.id), vec(here.x + 2000, here.y))!;
  assert.equal(far.coherent, false);
  assert.equal(far.status, 'Out of coherency');
  assert.ok(far.lines.every((l) => !l.in_coherency));
  const ref = checkUnitCoherency(alive.map((m) => (String(m.id) === String(m0.id) ? { ...m, position: { x: here.x + 2000, y: here.y } } : m)));
  assert.equal(ref.offenders.includes(String(m0.id)), true);
});

test('dragBudgetForUnit / computeDragSegments: a unit not moving is costed as a NORMAL move at its Move (+ 6" advance band)', () => {
  const { ctx, state } = stageCases()[0];
  const idle = Object.keys(state.units).find((id) => activeMoves(state)[id] === undefined && Number((state.units[id] as Dict).owner) === Number(state.meta.active_player))!;
  const b = dragBudgetForUnit(ctx, state, idle)!;
  assert.equal(b.advance, 6);
  assert.equal(b.total, b.move + 6);
  const runs = computeDragSegments(ctx, state, idle, vec(100, 100), vec(100 + 40 * (b.total + 2), 100));
  assert.deepEqual(runs.map((r) => r.color_slot), ['CONFIRMED_GREEN', 'MARGINAL_YELLOW', 'INVALID_RED']);
  assert.ok(Math.abs(runs[0].distance_inches - b.move) < 1e-3);
  assert.equal(dragBudgetForUnit(ctx, state, 'NO_SUCH_UNIT'), null);
});

test('dragRuler: the live-drag ruler counts what the model spent, and labels yellow as Advance / red as out of reach', async () => {
  const { dragRuler, formatDragRulerLabel } = await import('../src/preview/movement.ts');
  assert.equal(formatDragRulerLabel(4.04, 'CONFIRMED_GREEN', false), '4.0"');
  assert.equal(formatDragRulerLabel(7.25, 'MARGINAL_YELLOW', false), '7.3" Advance');
  assert.equal(formatDragRulerLabel(13, 'INVALID_RED', false), '13.0" out of reach');
  assert.equal(formatDragRulerLabel(13, 'INVALID_RED', true), '');
  const { ctx, state, action } = stageCases()[0];
  const unitId = String(action.actor_unit_id);
  const modelId = String((action.payload as Dict).model_id);
  const model = ((state.units[unitId].models ?? []) as Dict[]).find((m) => String(m.id) === modelId) as Dict;
  const pickup = vec(Number(model.position.x), Number(model.position.y));
  const r = dragRuler(ctx, state, unitId, modelId, { pickup }, vec(pickup.x + 40 * 40, pickup.y));
  assert.equal(r.slot, 'INVALID_RED', '40" is out of reach');
  assert.ok(r.label.endsWith('out of reach'));
  assert.ok(r.inches >= 40 + modelMoveSpent(state, unitId, modelId) - 1e-6);
});
