// The Shooting phase's own window follow-up executors (src/phases/shooting/phase.ts,
// session Y4) against Godot's (40k/tools/parity/export_shooting_followup_goldens.gd):
// ShootingPhase._execute_window_followup on Godot test boards set to the Shooting
// phase, for the reacting player's deployed units, with the follow-up shapes the
// Ork / Custodes / Space Wolves codex rows return:
//   reactive_normal_move / surge_move  _ork11e_start_reactive_move (ReactiveMove11e:
//                                      AI solve + surge roll + riled-up re-roll, human pause)
//   shoot                              _ork11e_forced_shoot (GUN-CRAZY SHOW-OFFS)
//   human steps                        _ork11e_validate_reactive_move_gate and the
//                                      ORK11E_REACTIVE_MOVE_* actions (STAGE / RESET /
//                                      REROLL / AUTO / CONFIRM / SKIP, _finish_window_followup)
// Compared: the executor's return, the test-seed RNG counter, dice_log, window
// answer diffs, _ork11e_followup / _window_followup_pending, the move info, every
// unit's models after, and each human step's gate answer / result / draws.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { cloneValue } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { Tx } from '../src/core/tx.ts';
import { shootingPhase } from '../src/phases/shooting/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { BASE_DEFAULT } from '../src/phases/state.generated.ts';
import { base as winBase, windowCtx } from '../src/engine/windows/state.ts';
import { SHOOTING_WINDOW_SPEC, shootingFor } from '../src/phases/shooting/phase.ts';
import { defaultLocals } from '../src/phases/shooting/locals.ts';
import { DATA, makeCtx, readFixture } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { REPO_40K } from './support/save-roundtrip.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

const GOLDEN = new URL('./fixtures/godot-shooting-followups.json.gz', import.meta.url);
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
    out[uid] = { models: (s.units[uid].models ?? []).map((m: Obj) => ({ alive: m.alive ?? true, position: m.position ?? null, current_wounds: m.current_wounds ?? null })) };
  }
  return out;
}

/** A gate answer as Godot's dictionary ({} = not gated). */
const gateAnswer = (a: { valid: boolean; errors?: string[] } | null): Obj => (a === null ? {} : { valid: a.valid, errors: a.errors });

test('Shooting window follow-ups match Godot (reactive normal / surge moves, forced shooting, human move actions)', { skip: golden === null ? 'golden not exported' : false }, () => {
  const g = golden as Obj;
  const seed = Number(g.header.test_seed);
  const codex = registerCodexModules();
  const tally: Obj = { outOfTurn: 0, cases: 0, moved: 0, stayed: 0, paused: 0, shots: 0, steps: 0, refused: 0, confirmed: 0, skipped: 0, rerolled: 0 };
  for (const b of g.boards as Obj[]) {
    const r = loadSave(readFileSync(new URL(`tests/saves/${b.save}`, REPO_40K)), { codec: nodeGzipCodec }) as Obj;
    assert.ok(r.ok, b.save);
    for (const c of b.cases as Obj[]) {
      const label = `${b.save} ${c.kind} ${JSON.stringify(c.followup)}`;
      const s: Obj = cloneValue(r.state);
      s.meta.phase = 8;
      s.phase_state = { base: cloneValue(BASE_DEFAULT), shooting: defaultLocals() };
      const seeds = new SeedSource({ testModeSeed: seed, counter: 0 });
      const ctx = makeCtx({ codex, seeds, data: { ...DATA, loadout: loadoutCtx() }, seats: { isAi: (p: number) => c.kind === 'ai' && p === c.player, networked: false } });
      const tx = new Tx(s);
      const w = windowCtx(ctx, s, tx, SHOOTING_WINDOW_SPEC);
      const paused = SHOOTING_WINDOW_SPEC.executeFollowup!(w, c.player, 'enemy_has_shot', cloneValue(c.followup), {});
      w.state.phase_state.base._window_followup_pending = paused;
      const sp = shootingFor(ctx, s, tx);
      const members = (): Obj => ({ _ork11e_followup: sp.L._ork11e_followup, _window_followup_pending: winBase(s)._window_followup_pending });
      assert.equal(paused, c.paused, `${label}: paused`);
      assert.equal(seeds.counter, c.rng_counter, `${label}: RNG counter`);
      same(sp.L.dice_log, c.dice_log, `${label}: dice log`);
      same(w.run.syncDiffs, c.sync_diffs, `${label}: window answer diffs`);
      same(members(), c.members, `${label}: phase members`);
      // the PhaseHandler hooks (ShootingPhase.get_pending_stratagem_window_decider :5492, BasePhase.allows_cross_turn_action)
      // (between dispatches: the members written back to phase_state.shooting, as the pipeline does at a dispatch's end)
      const decider = (): Obj => (sp.flush(), { decider: shootingPhase.pendingStratagemWindowDecider(ctx, s as never), cross_turn: [1, 2].map((p) => shootingPhase.allowsCrossTurnAction(ctx, s as never, { type: 'ORK11E_REACTIVE_MOVE_CONFIRM', player: p } as never)) });
      same(decider(), c.decider, `${label}: pending-window decider`);
      if (c.decider.decider > 0 && c.decider.decider !== Number(s.meta.active_player)) tally.outOfTurn += 1;
      same(sp.ork11eReactiveMoveInfo(), c.info, `${label}: move info`);
      same(unitsView(s), c.units, `${label}: units after`);
      tally.cases += 1;
      if (c.paused) tally.paused += 1;
      else if (c.sync_diffs.length > 0) tally[c.followup.type === 'shoot' ? 'shots' : 'moved'] += 1;
      else tally.stayed += 1;
      for (const st of (c.human ?? []) as Obj[]) {
        if (st.units_after !== undefined) {
          same(unitsView(s), st.units_after, `${label}: units after the human steps`);
          continue;
        }
        const a = cloneValue(st.action);
        const what = `${label}: ${JSON.stringify(st.action)}`;
        const gate = sp.ork11eValidateReactiveMoveGate(a);
        same(gateAnswer(gate), st.gate, `${what}: gate`);
        tally.steps += 1;
        if (!st.gate.valid) {
          tally.refused += 1;
          continue;
        }
        const before = seeds.counter;
        const res = sp.ork11eProcessReactiveMoveAction(a) as Obj;
        assert.equal(res.success, st.success, `${what}: success`);
        assert.equal(String(res.error ?? ''), st.error, `${what}: error`);
        same(res.changes ?? [], st.changes, `${what}: changes`);
        assert.equal(seeds.counter - before, st.draws, `${what}: RNG draws`);
        if (res.success) tx.apply('result', (res.changes ?? []) as Change[]);
        same(res.ork11e_reactive_move_ended ?? {}, st.ended, `${what}: ended`);
        same(res.ork11e_reactive_move ?? {}, st.info, `${what}: info`);
        same(members(), st.members, `${what}: members`);
        same(decider(), st.decider, `${what}: pending-window decider`);
        if (res.success && a.type === 'ORK11E_REACTIVE_MOVE_CONFIRM') tally.confirmed += 1;
        if (res.success && a.type === 'ORK11E_REACTIVE_MOVE_SKIP') tally.skipped += 1;
        if (res.success && a.type === 'ORK11E_REACTIVE_MOVE_REROLL') tally.rerolled += 1;
      }
    }
  }
  console.log(`shooting follow-ups: ${JSON.stringify(tally)}`);
  assert.ok(tally.moved > 0 && tally.stayed > 0 && tally.paused > 0 && tally.shots > 0 && tally.confirmed > 0 && tally.skipped > 0 && tally.rerolled > 0 && tally.refused > 0 && tally.outOfTurn > 0, 'every path reached (a reactive move decided out of turn included)');
});
