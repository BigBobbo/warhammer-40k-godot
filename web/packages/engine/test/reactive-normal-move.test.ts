// The shared reactive_normal_move follow-up executor of the Movement phase
// (src/phases/movement/reactive-normal.ts, session Z4) against Godot's own
// MovementPhase executors (40k/tools/parity/export_reactive_normal_move_goldens.gd)
// on the Godot test boards where Custodes, Orks and Space Marines react in
// the opponent's Movement phase, for every deployed reacting unit and the
// follow-up shapes the codex rows return:
//   ai     _ork11e_begin_reactive_normal_move -> _ork11e_auto_reactive_move
//          (translation search, _ork11e_translation_legal, CONFIRM_UNIT_MOVE + its reactive tail)
//   human  the pause, the active_moves record, _ork11e_followup_gate,
//          RESET_UNIT_MOVE (re-setup), then CONFIRM_UNIT_MOVE of the AI's
//          staged moves -> _finish_window_followup
// Compared: the executor's return, dice log, window answer diffs, the phase
// members the executor owns, active_moves[unit], every unit's flags + model
// alive / position / rotation, and each human step's changes / gate answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { cloneValue } from '../src/core/diff.ts';
import { Tx } from '../src/core/tx.ts';
import { withGameLogSink } from '../src/core/game-log.ts';
import type { LogMessage } from '../src/engine/context.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { BASE_DEFAULT } from '../src/phases/state.generated.ts';
import { windowCtx } from '../src/engine/windows/state.ts';
import { MOVEMENT_WINDOW_SPEC } from '../src/phases/movement/spec.ts';
import { fromWindow } from '../src/phases/movement/context.ts';
import { getMove, movementDefaults, putMove } from '../src/phases/movement/local.ts';
import { processConfirmUnitMove, processResetUnitMove } from '../src/phases/movement/moves.ts';
import { reactiveMoveGate } from '../src/phases/movement/reactive-normal.ts';
import { distanceInches, toV } from '../src/phases/movement/geometry.ts';
import { DATA, makeCtx, readFixture } from './support/stratagem-goldens.ts';
import { movementDeciderView } from './support/movement-decider.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { REPO_40K } from './support/save-roundtrip.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

const GOLDEN = new URL('./fixtures/godot-reactive-normal-move.json.gz', import.meta.url);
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

/** Godot's members dump vs the TS sections (_window_followup_pending lives in the base section). */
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

const moveOf = (s: Obj, uid: string): Obj | null => (Object.hasOwn(s.phase_state.movement.active_moves ?? {}, uid) ? getMove(s, uid) : null);

/** A Godot gate answer ({} = pass) as the TS gate's (null / valid = pass). */
const gateAnswer = (a: { valid: boolean; errors: string[] } | null): Obj => (a === null || a.valid ? {} : { valid: false, errors: a.errors });

test('reactive_normal_move follow-up matches Godot (Custodes / Orks / Space Marines boards, AI + human deciders)', { skip: golden === null ? 'golden not exported' : false }, () => {
  const g = golden as Obj;
  const codex = registerCodexModules();
  const tally: Obj = { ai: 0, human: 0, moved: 0, stayed: 0, paused: 0, confirmed: 0, gate_refusals: 0 };
  for (const b of g.boards as Obj[]) {
    const r = loadSave(readFileSync(new URL(`tests/saves/${b.save}`, REPO_40K)), { codec: nodeGzipCodec }) as Obj;
    assert.ok(r.ok, b.save);
    for (const c of b.cases as Obj[]) {
      const uid = String(c.followup.unit_id);
      const label = `${b.save} ${c.kind} ${uid} ${JSON.stringify(c.followup)}`;
      const fresh = (): { s: Obj; tx: Tx; ctx: ReturnType<typeof makeCtx>; w: ReturnType<typeof windowCtx> } => {
        const s: Obj = cloneValue(r.state);
        s.meta.phase = 7;
        s.mission_manager = { ...(s.mission_manager ?? {}), objective_control_state: cloneValue(c.objective_control_state) };
        s.phase_state = { base: cloneValue(BASE_DEFAULT), movement: movementDefaults() };
        const ctx = makeCtx({ codex, data: { ...DATA, loadout: loadoutCtx() }, seats: { isAi: (p: number) => c.kind === 'ai' && p === c.player, networked: false } });
        const tx = new Tx(s);
        return { s, tx, ctx, w: windowCtx(ctx, s, tx, MOVEMENT_WINDOW_SPEC) };
      };
      const { s, w } = fresh();
      const paused = MOVEMENT_WINDOW_SPEC.executeFollowup!(w, c.player, 'enemy_ended_move', cloneValue(c.followup), {});
      assert.equal(paused, c.paused, `${label}: paused`);
      same(s.phase_state.movement.dice_log, c.dice_log, `${label}: dice log`);
      same(w.run.syncDiffs, c.sync_diffs, `${label}: window answer diffs`);
      same(members(s), c.members, `${label}: phase members`);
      same(moveOf(s, uid), c.move, `${label}: active_moves record`);
      same(movementDeciderView(w.ctx, s, uid), c.decider, `${label}: pending-window decider + cross-turn`);
      same(unitsView(s), c.units, `${label}: units after`);
      tally[c.kind] += 1;
      if (c.paused) tally.paused += 1;
      else if (c.sync_diffs.length > 0) tally.moved += 1;
      else tally.stayed += 1;
      if (c.human === undefined) continue;
      const h = c.human as Obj;
      const m = fromWindow(w);
      for (const p of h.gate as Obj[]) {
        const a = gateAnswer(reactiveMoveGate(s, p.action));
        same(a, p.answer, `${label}: gate ${JSON.stringify(p.action)}`);
        if (Object.keys(p.answer).length > 0) tally.gate_refusals += 1;
      }
      const reset = processResetUnitMove(m, { type: 'RESET_UNIT_MOVE', actor_unit_id: uid });
      same(reset.changes ?? [], h.reset_changes, `${label}: RESET_UNIT_MOVE changes`);
      same(moveOf(s, uid), h.move_after_reset, `${label}: active_moves after reset`);
      same(members(s), h.members_after_reset, `${label}: members after reset`);
      same(movementDeciderView(w.ctx, s, uid), h.decider_after_reset, `${label}: decider after reset`);
      const md = getMove(s, uid);
      for (const st of h.staged as Obj[]) {
        const sm = { ...cloneValue(st), from: norm(st.from), dest: norm(st.dest) } as Obj;
        md.staged_moves.push(sm);
        md.model_distances[`${st.model_source_unit_id}:${st.model_id}`] = distanceInches(toV(sm.from), toV(sm.dest));
      }
      putMove(m.tx, uid, md);
      const conf = processConfirmUnitMove(m, { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: uid, payload: {} });
      assert.equal(conf.success, h.confirm_success, `${label}: confirm success`);
      same(conf.changes ?? [], h.confirm_changes, `${label}: CONFIRM_UNIT_MOVE changes`);
      same(moveOf(s, uid), h.move_after_confirm, `${label}: active_moves after confirm`);
      same(members(s), h.members_after_confirm, `${label}: members after confirm`);
      same(movementDeciderView(w.ctx, s, uid), h.decider_after_confirm, `${label}: decider after confirm`);
      if ((h.staged as Obj[]).length > 0) tally.confirmed += 1;
    }
  }
  console.log(`reactive_normal_move: ${JSON.stringify(tally)}`);
  assert.ok(tally.moved > 0 && tally.stayed > 0 && tally.paused > 0 && tally.confirmed > 0 && tally.gate_refusals > 0, 'every path reached');
});

test('reactive_normal_move: the "made a normal move" Game Log line is a game_log event + the unchanged [7][INFO] logger line', { skip: golden === null ? 'golden not exported' : false }, () => {
  const g = golden as Obj;
  const codex = registerCodexModules();
  let checked = 0;
  for (const b of g.boards as Obj[]) {
    const r = loadSave(readFileSync(new URL(`tests/saves/${b.save}`, REPO_40K)), { codec: nodeGzipCodec }) as Obj;
    for (const c of b.cases as Obj[]) {
      if (c.kind !== 'ai' || c.paused || c.sync_diffs.length === 0) continue;
      const s: Obj = cloneValue(r.state);
      s.meta.phase = 7;
      s.mission_manager = { ...(s.mission_manager ?? {}), objective_control_state: cloneValue(c.objective_control_state) };
      s.phase_state = { base: cloneValue(BASE_DEFAULT), movement: movementDefaults() };
      const lines: string[] = [];
      const push = (m: LogMessage): void => void lines.push(typeof m === 'function' ? m() : m);
      const ctx = makeCtx({ codex, data: { ...DATA, loadout: loadoutCtx() }, seats: { isAi: (p: number) => p === c.player, networked: false }, logger: { debug: push, info: push, warn: push, error: push } });
      const tx = new Tx(s);
      const w = windowCtx(ctx, s, tx, MOVEMENT_WINDOW_SPEC);
      withGameLogSink(tx, () => MOVEMENT_WINDOW_SPEC.executeFollowup!(w, c.player, 'enemy_ended_move', cloneValue(c.followup), {}));
      const logs = tx.events.filter((e) => e.type === 'game_log') as Obj[];
      assert.equal(logs.length, 1, `${b.save} ${c.followup.unit_id}: one game_log event`);
      assert.equal(logs[0].player, c.player);
      assert.match(String(logs[0].text), / made a normal move of \d+\.\d"$/);
      const line = `[7][INFO] [GameEventLog P${c.player}] ${logs[0].text}`;
      assert.equal(lines.filter((l) => l === line).length, 1, `${b.save} ${c.followup.unit_id}: logger line unchanged`);
      checked += 1;
    }
  }
  assert.ok(checked > 0, 'some AI reactive move moved');
});
