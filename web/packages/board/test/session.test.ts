// Live engine session (plan Phase 5.2): continue cf_g01 at its first MOVEMENT
// action with createEngineContext (browser-safe tables), re-dispatch Godot's
// recorded actions (hash-exact), drag-move a unit legally / illegally, undo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeStateHash } from '@w40k/engine/state';
import { actionsForUnit, availableActionsFor, firstActionInPhase, liveSessionFromBundle, stateAtAction, unitMoveActions } from '../src/index.ts';
import { B, engineTables } from './support/cf-g01.ts';

const MOVEMENT = 7;
const K = firstActionInPhase(B, MOVEMENT);

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
const strip = (a: { [k: string]: any }) => {
  const c = { ...a };
  delete c._replay_diffs;
  return c;
};

test('first MOVEMENT action of cf_g01 is #31; the live session reproduces Godot hashes for the recorded actions', () => {
  assert.equal(K, 31);
  const s = liveSessionFromBundle(B, engineTables(), K);
  assert.equal(s.phase, MOVEMENT);
  for (let i = K - 1; i < K + 30; i++) {
    const r = s.dispatch(strip(B.actions[i].action!));
    assert.ok(r.success, `#${i + 1} ${B.actions[i].action!.type}: ${r.error}`);
    assert.equal(s.hash, B.actions[i].state_hash_after, `hash after #${i + 1} ${B.actions[i].action!.type}`);
  }
  // and equals the recorded-diff reconstruction
  assert.equal(s.hash, computeStateHash(stateAtAction(B, K + 30) as never));
});

/** A delta (px) whose whole-unit move the engine accepts, searching small moves around the unit. */
function legalDelta(s: ReturnType<typeof liveSessionFromBundle>, unit: string): [number, number] {
  for (const r of [80, 120, 160, 60, 40])
    for (let a = 0; a < 16; a++) {
      const dx = Math.round(r * Math.cos((a * Math.PI) / 8));
      const dy = Math.round(r * Math.sin((a * Math.PI) / 8));
      if (s.trial(unitMoveActions(s.state, unit, dx, dy, true)).valid) return [dx, dy];
    }
  throw new Error(`no legal move for ${unit}`);
}

test('drag-move: a legal whole-unit move goes through the engine; an illegal one returns the engine reason; undo rebuilds', () => {
  const s = liveSessionFromBundle(B, engineTables(), K);
  const before = s.hash;
  assert.equal(before, s.entryHash);
  const unit = 'U_PROSECUTORS_A';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
  const pos0 = s.state.units[unit].models.map((m: any) => [m.position.x, m.position.y]);

  const far = s.trial(unitMoveActions(s.state, unit, 0, 2000, true));
  assert.equal(far.valid, false);
  assert.match(far.reason, /movement cap/);
  assert.equal(s.hash, before, 'a trial leaves the state alone');

  const [dx, dy] = legalDelta(s, unit);
  const v = s.dispatchAll(unitMoveActions(s.state, unit, dx, dy, true));
  assert.ok(v.valid, v.reason);
  assert.notEqual(s.hash, before);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
  const pos1 = s.state.units[unit].models.map((m: any) => [m.position.x, m.position.y]);
  pos1.forEach((p: number[], i: number) => {
    assert.ok(Math.abs(p[0] - (pos0[i][0] + dx)) < 0.01 && Math.abs(p[1] - (pos0[i][1] + dy)) < 0.01, `model ${i} moved by the drag`);
  });
  assert.equal(s.history.length, 2 + pos0.length);
  assert.equal(s.history.at(-1)!.action.type, 'CONFIRM_UNIT_MOVE');
  assert.equal(s.history.at(-1)!.hash, s.hash);

  // moving it again: already moved
  const again = s.trial(unitMoveActions(s.state, unit, dx, dy, true));
  assert.equal(again.valid, false);
  assert.match(again.reason, /already/);

  s.undo(s.history.length);
  assert.equal(s.hash, before, 'undo back to the entry');
  // deterministic rebuild: redo gives the same hash
  const v2 = s.dispatchAll(unitMoveActions(s.state, unit, dx, dy, true));
  assert.ok(v2.valid);
  s.undo(1);
  assert.equal(s.history.at(-1)!.action.type, 'STAGE_MODEL_MOVE', 'undo 1 drops the confirm');
});

test('available actions: engine lists for CHARGE (per unit); MOVEMENT via the handler when it has one, else not available', () => {
  const kc = firstActionInPhase(B, 9);
  const c = liveSessionFromBundle(B, engineTables(), kc);
  const av = availableActionsFor(c.ctx, c.state);
  assert.equal(av.phaseName, 'CHARGE');
  assert.ok(av.available && av.actions.length > 0, 'charge actions listed');
  const declared = String(B.actions[kc - 1].action!.actor_unit_id ?? B.actions[kc - 1].action!.unit_id ?? '');
  if (declared) assert.ok(actionsForUnit(av.actions, declared).length > 0 || av.actions.some((a) => a.type === 'SKIP_CHARGE' || a.type === 'END_CHARGE'), 'unit or phase actions');

  const m = liveSessionFromBundle(B, engineTables(), K);
  const am = availableActionsFor(m.ctx, m.state);
  assert.equal(am.phaseName, 'MOVEMENT');
  if (am.via === 'handler') assert.ok(Array.isArray(am.actions));
  else assert.deepEqual([am.available, am.via], [false, 'none']);
});

test('LiveSession is a BoardSession (the interface BoardUI drives; networked adapters implement it too)', () => {
  const s: import('../src/index.ts').BoardSession = liveSessionFromBundle(B, engineTables(), K);
  assert.equal(s.canUndo, true);
  assert.equal(s.pending, false);
  assert.equal(s.dispatch({ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'U_PROSECUTORS_A' }).success, true);
});
