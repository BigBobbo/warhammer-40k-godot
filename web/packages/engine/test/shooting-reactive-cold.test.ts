// The defender's reactive stratagem window on an AI atomic SHOOT (ShootingPhase._process_shoot:
// a HUMAN defender pauses with awaiting_reactive_stratagem) must persist in phase_state.shooting
// even when the state entered SHOOTING elsewhere — Godot's recorded state (no phase_state.shooting),
// a save loaded mid-phase — so the defender's USE / DECLINE_REACTIVE_STRATAGEM can be dispatched next.
// cf_g01: P1's Custodian Guard Alpha SHOOTs Wazdakka Gutsmek (SMOKE), P2 (1 CP) made human.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readReplayFile } from '../src/replay/cli.ts';
import { engineContextFor, fromBundle } from '../src/replay/index.ts';
import type { ReplaySource } from '../src/replay/index.ts';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import { dispatch } from '../src/core/pipeline.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import type { Action, EngineContext, State } from '../src/core/registry.ts';

type Obj = { [key: string]: any };
const FILE = 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';
const TARGET = 'U_WAZDAKKA_GUTSMEK_A';

function coldPause(): { ctx: EngineContext; state: State; action: Obj } {
  const src: ReplaySource = fromBundle(readReplayFile(fileURLToPath(new URL(`./fixtures/replay/${FILE}`, import.meta.url))) as Obj, FILE);
  const step = src.steps.find((x) => x.kind === 'action' && x.action?.type === 'SHOOT' && JSON.stringify(x.action).includes(`"target_unit_id":"${TARGET}"`) && x.action.actor_unit_id === 'U_CUSTODIAN_GUARD_A')!;
  assert.ok(step, 'the recorded SHOOT at Wazdakka');
  const state = cloneValue(src.initialState) as State;
  for (let i = 0; i < step.step; i++) for (const b of src.steps[i].batches ?? []) applyChanges(state, b.changes);
  assert.equal(state.phase_state?.shooting, undefined, 'a recorded state carries no Shooting members');
  const base = engineContextFor(src, { seeds: new SeedSource({ testModeSeed: src.rng!.testModeSeed, counter: src.steps[step.step - 1].rngCounterAfter ?? 0 }) });
  const ctx: EngineContext = { ...base, seats: { ...base.seats, isAi: (p: number) => p !== 2 } };
  return { ctx, state, action: cloneValue(step.action) as Obj };
}

test('a human defender\'s reactive window on an AI SHOOT persists from a cold state; USE and DECLINE dispatch next', () => {
  const { ctx, state, action } = coldPause();
  const r = dispatch(ctx, state, action as Action);
  assert.equal(r.success, true, String(r.error ?? ''));
  assert.equal(r.result?.reactive_stratagem_opportunity, true);
  const offered = (r.result?.available_stratagems ?? []) as Obj[];
  assert.ok(offered.some((o) => o.stratagem?.id === 'smokescreen_11e' && (o.eligible_units ?? []).includes(TARGET)), JSON.stringify(offered));
  assert.equal(state.phase_state?.shooting?.awaiting_reactive_stratagem, true, 'the pause is in phase_state.shooting');
  assert.equal(state.phase_state?.shooting?.resolution_state?.phase, 'awaiting_reactive_stratagem');

  const use = cloneValue(state);
  const cp = Number(use.players['2'].cp);
  const ru = dispatch(ctx, use, { type: 'USE_REACTIVE_STRATAGEM', player: 2, stratagem_id: 'smokescreen_11e', target_unit_id: TARGET } as Action);
  assert.equal(ru.success, true, String(ru.error ?? ''));
  assert.equal(Number(use.players['2'].cp), cp - 1, 'Smokescreen spends 1 CP');
  assert.equal(use.units[TARGET].flags.stratagem_cover, true, 'Smokescreen gives cover');
  assert.notEqual(use.phase_state?.shooting?.awaiting_reactive_stratagem, true, 'the window is closed');

  const decline = cloneValue(state);
  const rd = dispatch(ctx, decline, { type: 'DECLINE_REACTIVE_STRATAGEM', player: 2 } as Action);
  assert.equal(rd.success, true, String(rd.error ?? ''));
  assert.notEqual(decline.phase_state?.shooting?.awaiting_reactive_stratagem, true, 'the window is closed');
  assert.equal(Number(decline.players['2'].cp), cp, 'declining spends nothing');
  // The AI's attack resolves against the human defender: it waits on that player's saves.
  assert.equal(decline.phase_state?.shooting?.resolution_state?.phase, 'awaiting_saves');
});
