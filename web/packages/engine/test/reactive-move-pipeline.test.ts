// A HUMAN reactive normal move (the shared reactive_normal_move follow-up,
// src/phases/movement/reactive-normal.ts) driven through the engine's action
// pipeline (core/pipeline.ts dispatch: the Movement phase's validate incl. the
// _ork11e_followup_gate port, process, the changes applied, the action
// recorded) against Godot's BasePhase.execute_action
// (40k/tools/parity/export_reactive_move_pipeline_goldens.gd) on the
// Custodes / Orks / Space Marines reactive boards:
//   begin (human decider, the window flow held: _window_followup_pending),
//   gate refusals (another unit, the opponent, END_MOVEMENT), a stage past the
//   cap, every model staged, RESET_UNIT_MOVE (the move stays available),
//   staged again, CONFIRM_UNIT_MOVE (the reactive tail -> _finish_window_followup).
// Compared per step: success, error text, changes; at the end the phase
// members, active_moves[unit] and every unit's flags + model positions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { cloneValue } from '../src/core/diff.ts';
import { Tx } from '../src/core/tx.ts';
import { dispatch } from '../src/core/pipeline.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { BASE_DEFAULT } from '../src/phases/state.generated.ts';
import { windowCtx } from '../src/engine/windows/state.ts';
import { MOVEMENT_WINDOW_SPEC } from '../src/phases/movement/spec.ts';
import { getMove, movementDefaults } from '../src/phases/movement/local.ts';
import { engineRegistry } from '../src/replay/registry.ts';
import { DATA, makeCtx, readFixture } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { REPO_40K } from './support/save-roundtrip.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

const GOLDEN = new URL('./fixtures/godot-reactive-move-pipeline.json.gz', import.meta.url);
const golden: Obj | null = existsSync(GOLDEN) ? readFixture(GOLDEN) : null;

function norm(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(norm);
  if (v !== null && typeof v === 'object') {
    const o = v as Obj;
    if (o._type === 'Vector2') return norm({ x: Math.fround(Number(o.x)), y: Math.fround(Number(o.y)) });
    const out: Obj = {};
    for (const k of Object.keys(o).sort()) out[k] = norm(o[k]);
    return out;
  }
  if (typeof v === 'number' && Number.isFinite(v) && !Number.isInteger(v)) return Number(v.toPrecision(12));
  return v;
}
const same = (a: unknown, b: unknown, msg: string): void => assert.deepEqual(norm(a), norm(b), msg);

function unitsView(s: Obj): Obj {
  const out: Obj = {};
  for (const uid of Object.keys(s.units)) {
    const u = s.units[uid];
    out[uid] = { flags: cloneValue(u.flags ?? {}), models: (u.models ?? []).map((m: Obj) => ({ alive: m.alive ?? true, position: m.position ?? null, rotation: m.rotation ?? 0.0 })) };
  }
  return out;
}

function members(s: Obj): Obj {
  const l = s.phase_state.movement;
  return {
    _ork11e_reactive_move: l._ork11e_reactive_move,
    _reactive_move_owner: l._reactive_move_owner,
    _ork11e_auto_moving: l._ork11e_auto_moving,
    _window_followup_pending: s.phase_state.base._window_followup_pending,
    _normal_moves_this_phase: l._normal_moves_this_phase,
  };
}

test('human reactive normal move through the action pipeline matches Godot execute_action (Custodes / Orks / SM boards)', { skip: golden === null ? 'golden not exported' : false }, () => {
  const g = golden as Obj;
  const codex = registerCodexModules();
  const registry = engineRegistry();
  const tally: Obj = { cases: 0, steps: 0, refused: 0, confirmed: 0, confirm_refused: 0 };
  for (const b of g.boards as Obj[]) {
    const r = loadSave(readFileSync(new URL(`tests/saves/${b.save}`, REPO_40K)), { codec: nodeGzipCodec }) as Obj;
    assert.ok(r.ok, b.save);
    for (const c of b.cases as Obj[]) {
      const uid = String(c.unit_id);
      const s: Obj = cloneValue(r.state);
      s.meta.phase = 7;
      s.phase_state = { base: cloneValue(BASE_DEFAULT), movement: movementDefaults() };
      const ctx = makeCtx({ registry, codex, data: { ...DATA, loadout: loadoutCtx() } });
      const tx = new Tx(s);
      const w = windowCtx(ctx, s, tx, MOVEMENT_WINDOW_SPEC);
      const paused = MOVEMENT_WINDOW_SPEC.executeFollowup!(w, c.player, 'enemy_ended_move', cloneValue(c.followup), {});
      assert.equal(paused, c.paused, `${b.save} ${uid}: paused`);
      // BasePhase._apply_window_use: a paused follow-up holds the window flow.
      tx.apply('window', [{ op: 'set', path: 'phase_state.base._window_followup_pending', value: paused }]);
      for (const [i, st] of (c.steps as Obj[]).entries()) {
        const label = `${b.save} ${uid} step ${i} ${st.action.type}${st.action.actor_unit_id === uid ? '' : ` (${st.action.actor_unit_id ?? '-'})`}`;
        const res = dispatch(ctx, s, cloneValue(st.action));
        assert.equal(res.success, st.success, `${label}: success (${res.error ?? ''} vs ${st.error})`);
        if (!st.success) assert.equal(res.error ?? '', st.error, `${label}: error`);
        else same(res.batches.filter((x) => x.source === 'result').flatMap((x) => x.changes), st.changes, `${label}: changes`);
        tally.steps += 1;
        if (!st.success) tally.refused += 1;
      }
      same(members(s), c.members, `${b.save} ${uid}: phase members`);
      same(Object.hasOwn(s.phase_state.movement.active_moves ?? {}, uid) ? getMove(s, uid) : null, c.move, `${b.save} ${uid}: active_moves`);
      same(unitsView(s), c.units, `${b.save} ${uid}: units`);
      tally.cases += 1;
      if ((c.steps as Obj[]).at(-1)!.success) tally.confirmed += 1;
      else tally.confirm_refused += 1;
    }
  }
  console.log(`reactive move pipeline: ${JSON.stringify(tally)}`);
  assert.ok(tally.confirmed > 0 && tally.refused > 0, 'every path reached');
});
