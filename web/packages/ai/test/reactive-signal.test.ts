// ShootingPhase.reactive_stratagem_opportunity as a phase signal (AIPlayer.gd:1145 connects
// _on_reactive_stratagem_opportunity): the engine raises it for a defender its seats call human,
// which is the case in a room where the AI plays a seat of its own (a human shoots an AI unit).
// The driver answers it for its own AI seats only, once per action.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, type DispatchResult, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { AiDriver } from '../src/driver/loop.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts

const bundle = readBundle('cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz');
const source = fromBundle(bundle, 'cf_g01');
const data = loadAiData();

function driver(): { drv: AiDriver; submitted: Dict[] } {
  const state = cloneValue(source.initialState) as State;
  const engine = engineContextFor(source);
  const submitted: Dict[] = [];
  const drv = new AiDriver({
    engine, state, mem: seededAiMemory(data, 1), data, abilityEffects: ABILITY_EFFECTS, loadout: nodeLoadoutContext(),
    isAi: (p) => p === 2,
    // record the answer instead of running it (there is no real window in this state)
    dispatch: (a) => {
      submitted.push(a as Dict);
      return { success: true, events: [], changes: [] } as unknown as DispatchResult;
    },
  });
  return { drv, submitted };
}

const signal = (defender: number): Dict => ({
  type: 'phase_signal', name: 'reactive_stratagem_opportunity',
  data: { defending_player: defender, available_stratagems: [], target_unit_ids: [] },
});

test('reactive_stratagem_opportunity: the AI defender answers (deferred), a human defender is left alone', () => {
  const { drv, submitted } = driver();
  drv.observe({ success: true, events: [signal(2)], changes: [] } as unknown as DispatchResult);
  assert.equal(drv.deferred.length, 1, 'the AI seat queued its answer');
  drv.drainDeferred();
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].type, 'DECLINE_REACTIVE_STRATAGEM', 'nothing on offer: declines');
  assert.equal(submitted[0].player, 2);

  drv.observe({ success: true, events: [signal(1)], changes: [] } as unknown as DispatchResult);
  assert.equal(drv.deferred.length, 0, 'a human defender answers through the UI');
});

test('reactive_stratagem_opportunity raised as a decision_required too is answered once', () => {
  const { drv, submitted } = driver();
  const s = signal(2);
  drv.observe({ success: true, events: [s, { type: 'decision_required', kind: 'reactive_stratagem', player: 2, data: s.data }], changes: [] } as unknown as DispatchResult);
  drv.drainDeferred();
  assert.equal(submitted.length, 1);
});
