// GODOT DEFECT R1-6 (copied; fixed behind the switch). ShootingPhase._process_shoot (the atomic SHOOT: the AI's,
// and the board's "Shoot All Remaining") opens the defender's reactive stratagem window ("when an enemy unit
// targets a friendly unit", e.g. Smokescreen in this bundle's data) only for a HUMAN defender, so an AI defender
// never gets it. Fixed: any defender gets the window; an AI defender answers through its driver
// (awaiting_reactive_stratagem, ai/src/driver), and DECLINE resolves the attack as before.
// State: the recorded bundle cf_g01 (test/fixtures/replay), at P1's Custodian Guard Alpha SHOOT at Wazdakka
// Gutsmek; both seats AI (shooting-reactive-cold.test.ts makes P2 human).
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
import type { Action, EngineContext, State } from '../src/core/registry.ts';

type Obj = { [key: string]: any };
const FILE = 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';
const TARGET = 'U_WAZDAKKA_GUTSMEK_A';

function atShoot(fixed: boolean): { ctx: EngineContext; state: State; action: Obj } {
  const src: ReplaySource = fromBundle(readReplayFile(fileURLToPath(new URL(`./fixtures/replay/${FILE}`, import.meta.url))) as Obj, FILE);
  const step = src.steps.find((x) => x.kind === 'action' && x.action?.type === 'SHOOT' && JSON.stringify(x.action).includes(`"target_unit_id":"${TARGET}"`) && x.action.actor_unit_id === 'U_CUSTODIAN_GUARD_A')!;
  assert.ok(step, 'the recorded SHOOT at Wazdakka');
  const state = cloneValue(src.initialState) as State;
  for (let i = 0; i < step.step; i++) for (const b of src.steps[i].batches ?? []) applyChanges(state, b.changes);
  const base = engineContextFor(src, { seeds: new SeedSource({ testModeSeed: src.rng!.testModeSeed, counter: src.steps[step.step - 1].rngCounterAfter ?? 0 }) });
  const ctx: EngineContext = { ...base, seats: { ...base.seats, isAi: () => true } };
  if (fixed) withGodotDefectsFixed(ctx, 'R1-6');
  return { ctx, state, action: cloneValue(step.action) as Obj };
}

const aliveHp = (s: State): unknown => ((s as Obj).units[TARGET].models as Obj[]).map((m) => [m.alive !== false, m.current_wounds]);

test('GODOT DEFECT R1-6 (faithful): an AI defender gets no reactive window on the atomic SHOOT; the attack resolves at once', () => {
  const { ctx, state, action } = atShoot(false);
  const r = dispatch(ctx, state, action as Action);
  assert.equal(r.success, true, String(r.error ?? ''));
  assert.notEqual(r.result?.reactive_stratagem_opportunity, true);
  assert.notEqual(state.phase_state?.shooting?.awaiting_reactive_stratagem, true);
});

test('R1-6 fixed: the AI defender gets the window (Smokescreen offered); DECLINE resolves the attack as the faithful SHOOT did', () => {
  const faithful = atShoot(false);
  assert.equal(dispatch(faithful.ctx, faithful.state, faithful.action as Action).success, true);

  const { ctx, state, action } = atShoot(true);
  const r = dispatch(ctx, state, action as Action);
  assert.equal(r.success, true, String(r.error ?? ''));
  assert.equal(r.result?.reactive_stratagem_opportunity, true);
  assert.equal(r.result?.defending_player, 2);
  const offered = (r.result?.available_stratagems ?? []) as Obj[];
  assert.ok(offered.some((o) => o.stratagem?.id === 'smokescreen_11e' && (o.eligible_units ?? []).includes(TARGET)), JSON.stringify(offered));
  assert.equal(state.phase_state?.shooting?.awaiting_reactive_stratagem, true);
  assert.equal(state.phase_state?.shooting?.resolution_state?.ai_atomic, true);

  const rd = dispatch(ctx, state, { type: 'DECLINE_REACTIVE_STRATAGEM', player: 2 } as Action);
  assert.equal(rd.success, true, String(rd.error ?? ''));
  assert.notEqual(state.phase_state?.shooting?.awaiting_reactive_stratagem, true, 'the window is closed');
  assert.deepEqual(aliveHp(state), aliveHp(faithful.state), 'the declined attack lands as the faithful one did');
  assert.deepEqual((state as Obj).units.U_CUSTODIAN_GUARD_A.flags.has_shot, true);
});
