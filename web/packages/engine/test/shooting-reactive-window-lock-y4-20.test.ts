// GODOT DEFECT Y4-20 (copied; fixed behind the switch). While the defender's reactive stratagem window is open
// (awaiting_reactive_stratagem), ShootingPhase accepts the attacker's other shooting actions: a networked game resolved
// the attack (RESOLVE_SHOOTING) before the AI defender answered, and the flag stayed set for the rest of the phase
// (human-game --active g70 --profile fixed, seq 223-226: Battlewagon A's CONFIRM_TARGETS opened P2's VIGIL UNENDING
// window; the human's RESOLVE_SHOOTING, SELECT_SHOOTER and a GRENADE went through). Godot has no gate either (its AI
// answers inside the signal). Fixed: those actions wait for USE / DECLINE_REACTIVE_STRATAGEM, and are not offered.
// State: the recorded bundle cf_g01 at P1's Custodian Guard Alpha SHOOT at Wazdakka Gutsmek, P2 (the defender) human:
// the window opens (Smokescreen), as in shooting-reactive-cold.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readReplayFile } from '../src/replay/cli.ts';
import { engineContextFor, fromBundle } from '../src/replay/index.ts';
import type { ReplaySource } from '../src/replay/index.ts';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import { dispatch } from '../src/core/pipeline.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { withGodotDefectsFixed } from '../src/engine/defects.ts';
import { availableActions } from '../src/phases/shooting/queries.ts';
import { REACTIVE_LOCKED_ACTIONS, SHOOTING_ACTIONS, shootingFor } from '../src/phases/shooting/phase.ts';
import type { Action, EngineContext, State } from '../src/core/registry.ts';

type Obj = { [key: string]: any };
const FILE = 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';
const TARGET = 'U_WAZDAKKA_GUTSMEK_A';

function windowOpen(fixed: boolean): { ctx: EngineContext; state: State } {
  const src: ReplaySource = fromBundle(readReplayFile(fileURLToPath(new URL(`./fixtures/replay/${FILE}`, import.meta.url))) as Obj, FILE);
  const step = src.steps.find((x) => x.kind === 'action' && x.action?.type === 'SHOOT' && JSON.stringify(x.action).includes(`"target_unit_id":"${TARGET}"`) && x.action.actor_unit_id === 'U_CUSTODIAN_GUARD_A')!;
  const state = cloneValue(src.initialState) as State;
  for (let i = 0; i < step.step; i++) for (const b of src.steps[i].batches ?? []) applyChanges(state, b.changes);
  const base = engineContextFor(src, { seeds: new SeedSource({ testModeSeed: src.rng!.testModeSeed, counter: src.steps[step.step - 1].rngCounterAfter ?? 0 }) });
  const ctx: EngineContext = { ...base, seats: { ...base.seats, isAi: (p: number) => p !== 2 } };
  if (fixed) withGodotDefectsFixed(ctx, 'Y4-20');
  const r = dispatch(ctx, state, cloneValue(step.action) as Action);
  assert.equal(r.success, true, String(r.error ?? ''));
  assert.equal(state.phase_state?.shooting?.awaiting_reactive_stratagem, true, 'the defender\'s window is open');
  return { ctx, state };
}

/** Another P1 unit the engine offers to shoot (SELECT_SHOOTER), from the faithful offers at the open window. */
function otherShooter(): string {
  const { ctx, state } = windowOpen(false);
  const a = availableActions(shootingFor(ctx, state as never, null)).find((x: Obj) => x.type === 'SELECT_SHOOTER' && x.actor_unit_id !== 'U_CUSTODIAN_GUARD_A');
  assert.ok(a, 'another shooter is offered (faithful)');
  return String(a.actor_unit_id);
}

test('GODOT DEFECT Y4-20 (faithful): with the defender\'s window open, the attacker may select another shooter', () => {
  const { ctx, state } = windowOpen(false);
  const v = ctx.registry.get(Number((state as Obj).meta.phase))!.validate(ctx, state, { type: 'SELECT_SHOOTER', actor_unit_id: otherShooter(), player: 1 } as Action);
  assert.equal(v.valid, true, JSON.stringify(v));
});

test('Y4-20 fixed: the attacker\'s shooting actions wait for the defender (refused, not offered); DECLINE then lets the attack resolve', () => {
  const { ctx, state } = windowOpen(true);
  const h = ctx.registry.get(Number((state as Obj).meta.phase))!;
  for (const a of [{ type: 'SELECT_SHOOTER', actor_unit_id: otherShooter(), player: 1 }, { type: 'END_SHOOTING', player: 1 }]) {
    const v = h.validate(ctx, state, a as Action) as Obj;
    assert.equal(v.valid, false, a.type);
    assert.match(String((v.errors ?? []).join(' ')), /Waiting for the defender's stratagem decision/);
  }
  // Allow-list (REACTIVE_RESPONSES): every other shooting-phase action waits, the attack's own resolution included.
  for (const a of [{ type: 'RESOLVE_SHOOTING', player: 1 }, { type: 'USE_STRATAGEM', player: 1, payload: {} }, { type: 'CLEAR_ALL_ASSIGNMENTS', player: 1 }, { type: 'SKIP_UNIT', actor_unit_id: 'U_CUSTODIAN_GUARD_A', player: 1 }]) {
    const v = h.validate(ctx, state, a as Action) as Obj;
    assert.equal(v.valid, false, a.type);
    assert.match(String((v.errors ?? []).join(' ')), /Waiting for the defender's stratagem decision/, a.type);
  }
  assert.deepEqual([...REACTIVE_LOCKED_ACTIONS].filter((t) => !SHOOTING_ACTIONS.includes(t)), []);
  assert.deepEqual(SHOOTING_ACTIONS.filter((t) => !REACTIVE_LOCKED_ACTIONS.includes(t)).sort(), ['DECLINE_REACTIVE_STRATAGEM', 'USE_REACTIVE_STRATAGEM']);
  const offered = availableActions(shootingFor(ctx, state as never, null)).map((a: Obj) => String(a.type));
  assert.ok(offered.every((t) => !REACTIVE_LOCKED_ACTIONS.includes(t)), JSON.stringify(offered));
  assert.ok(!offered.some((t) => ['SELECT_SHOOTER', 'RESOLVE_SHOOTING', 'END_SHOOTING', 'SHOOT', 'SKIP_UNIT'].includes(t)), JSON.stringify(offered));
  const d = dispatch(ctx, state, { type: 'DECLINE_REACTIVE_STRATAGEM', player: 2 } as Action);
  assert.equal(d.success, true, String(d.error ?? ''));
  assert.notEqual(state.phase_state?.shooting?.awaiting_reactive_stratagem, true, 'the window closed');
});
