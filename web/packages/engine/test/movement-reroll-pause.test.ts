// The Movement phase during the Advance roll's Command Re-roll pause
// (_awaiting_reroll_decision) against Godot (40k/tools/parity/
// export_movement_reroll_pause_goldens.gd, cus11e_c5_active, P1 Custodes,
// 6 CP, 12 seeds): which actions validate while paused, then a second
// BEGIN_ADVANCE of the paused unit and DECLINE_COMMAND_REROLL.
// GODOT DEFECT Y3-4 (copied, .llm/godot-defects-copied.md): MovementPhase.validate_action
// has no gate on the pause for BEGIN_* / REMAIN_STATIONARY / END_MOVEMENT, so the
// paused unit's BEGIN_ADVANCE is accepted again — it re-rolls the Advance and
// pauses again (AI4's Z4-4 Orks loop; AI4's driver no longer sends it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createContext, dispatch, PhaseRegistry, startPhase } from '../src/core/index.ts';
import type { Action, EngineContext, State } from '../src/core/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { liveStratagemRules } from '../src/stratagems/live-rules.ts';
import { missionCoreHooks } from '../src/missions/index.ts';
import { getPendingStratagemWindow, hasPendingStratagemWindow } from '../src/engine/windows/state.ts';
import { movementPhase } from '../src/phases/movement/index.ts';
import { activeMoves, ml } from '../src/phases/movement/local.ts';
import { Phase } from '../src/state/schema.ts';
import { readFixture } from './support/stratagem-goldens.ts';

type Dict = { [key: string]: any };
const GOLDEN = new URL('./fixtures/godot-movement-reroll-pause.json.gz', import.meta.url);
const golden: Dict | null = existsSync(GOLDEN) ? (readFixture(GOLDEN) as Dict) : null;
const SAVES = new URL('../../../../40k/tests/saves/', import.meta.url);

function makeCtx(seed: number): EngineContext {
  const ctx = createContext({ registry: new PhaseRegistry([movementPhase]), seeds: new SeedSource({ testModeSeed: seed, counter: 0 }), codex: registerCodexModules(), data: nodeEngineData(), hooks: missionCoreHooks() });
  ctx.stratagemRules = liveStratagemRules(ctx);
  return ctx;
}

function drain(ctx: EngineContext, st: State): void {
  for (let i = 0; i < 8 && hasPendingStratagemWindow(st); i++) {
    const p = getPendingStratagemWindow(st) as Dict;
    const d = dispatch(ctx, st, { type: 'DECLINE_WINDOW_STRATAGEM', player: Number(p.player) } as Action);
    assert.ok(d.success, `decline ${String(p.window_id)}: ${d.error}`);
  }
}

function digest(st: State, unit: string): Dict {
  const l = ml(st) as Dict;
  const awaiting = !!l._awaiting_reroll_decision;
  return {
    awaiting,
    pending_unit: String(l._reroll_pending_unit_id ?? ''),
    pending_roll: awaiting ? Math.trunc(Number((l._reroll_pending_data ?? {}).advance_roll ?? 0)) : 0,
    cp: Number((st.players as Dict)['1'].cp),
    dice_log: l.dice_log ?? [],
    active_moves: Object.keys(activeMoves(st)),
    flags: (st.units[unit] as Dict).flags ?? {},
  };
}

test('Movement during the Advance Command Re-roll pause matches Godot (BEGIN_* accepted, re-roll + re-pause: GODOT DEFECT copied)', { skip: golden === null ? 'golden not exported' : false }, () => {
  const g = golden as Dict;
  const unit = String(g.unit);
  let paused = 0;
  for (const c of g.cases as Dict[]) {
    const label = `seed ${c.seed}`;
    const r = loadSave(readFileSync(new URL(`${g.fixture}.w40ksave`, SAVES)), { codec: nodeGzipCodec });
    assert.ok(r.ok, 'load');
    const st = r.state as State;
    st.stratagem_manager = { ...((st.stratagem_manager ?? {}) as Dict), usage_history: { '1': [], '2': [] }, active_effects: [] } as never;
    (st.players as Dict)['1'].cp = 6;
    (st.players as Dict)['2'].cp = 6;
    st.meta.phase = Phase.MOVEMENT;
    const ctx0 = makeCtx(1);
    startPhase(ctx0, st);
    drain(ctx0, st);
    const ctx = makeCtx(Number(c.seed));
    const begin = dispatch(ctx, st, { type: 'BEGIN_ADVANCE', actor_unit_id: unit, player: 1 } as Action);
    drain(ctx, st);
    assert.equal(begin.success, c.begin_success, `${label}: BEGIN_ADVANCE`);
    assert.deepEqual(digest(st, unit), c.after_begin, `${label}: after BEGIN_ADVANCE`);
    if (c.validations === undefined) continue;
    paused += 1;
    for (const v of c.validations as Dict[]) {
      const res = movementPhase.validate(ctx, st, { ...v.action, player: 1 } as Action);
      assert.equal(res.valid, v.valid, `${label}: validate ${JSON.stringify(v.action)} ${JSON.stringify(res)}`);
    }
    const again = dispatch(ctx, st, { type: 'BEGIN_ADVANCE', actor_unit_id: unit, player: 1 } as Action);
    assert.equal(again.success, c.again_success, `${label}: BEGIN_ADVANCE again (GODOT DEFECT: accepted) ${again.error}`);
    assert.deepEqual(digest(st, unit), c.after_again, `${label}: after the second BEGIN_ADVANCE (re-rolled, paused again)`);
    const dec = dispatch(ctx, st, { type: 'DECLINE_COMMAND_REROLL', player: 1 } as Action);
    assert.equal(dec.success, c.decline_success, `${label}: DECLINE_COMMAND_REROLL`);
    assert.deepEqual(digest(st, unit), c.after_decline, `${label}: after DECLINE_COMMAND_REROLL`);
  }
  assert.ok(paused > 0, 'some seed paused for the re-roll');
});
