// GODOT DEFECT AI4-REROLL-DOUBLE (.llm/godot-defects-copied.md): the movement retry re-begins an Advance and declines
// its re-roll at once; the same re-begin's command_reroll_opportunity had already queued the reactive handler's answer
// (call_deferred), which runs later and is refused ("Not awaiting a Command Re-roll decision"). AI2's AI-vs-AI refusal
// sweep (fixed profile, orks-vs-custodes, seat order swapped) caught 4 DECLINE + 1 USE of these.
//   - faithful (Godot): the stale answer is sent and refused, as Godot does;
//   - fixed (godotDefectsWithout('AI4-REROLL-DOUBLE'), new games): the stale answer is dropped, nothing is sent;
//   - fixed, the re-roll still pending: the answer is sent as before (the fix only drops a stale one).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, type DispatchResult, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { FIXED_DEFECT_IDS, godotDefectsWithout } from '@w40k/engine/engine';
import { Phase } from '@w40k/engine/state';
import { AiDriver } from '../src/driver/loop.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts

const bundle = readBundle('cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz');
const source = fromBundle(bundle, 'cf_g01');
const data = loadAiData();

/** A Movement-phase state for P1; `pending`: P1's first unit paused on its Advance re-roll decision. */
function movement(pending: boolean): { state: State & Dict; uid: string } {
  const state = cloneValue(source.initialState) as State & Dict;
  const uid = Object.keys(state.units).find((u) => Number(state.units[u].owner) === 1)!;
  state.meta.phase = Phase.MOVEMENT;
  state.meta.active_player = 1;
  const mv = { ...((state.phase_state as Dict | undefined)?.movement ?? {}) } as Dict;
  delete mv._awaiting_reroll_decision;
  if (pending) Object.assign(mv, { _awaiting_reroll_decision: true, _reroll_pending_unit_id: uid, _reroll_pending_data: { advance_roll: 2, move_inches: 6, unit_id: uid, unit_name: uid, free_ability: '' } });
  state.phase_state = { ...(state.phase_state ?? {}), movement: mv };
  return { state, uid };
}

function driver(state: State, fixed: boolean): { drv: AiDriver; submitted: Dict[]; logs: string[] } {
  const submitted: Dict[] = [];
  const logs: string[] = [];
  const engine = engineContextFor(source, fixed ? { settings: { godotDefects: godotDefectsWithout('AI4-REROLL-DOUBLE') } } : {});
  const drv = new AiDriver({
    engine, state, mem: seededAiMemory(data, 1), data, abilityEffects: ABILITY_EFFECTS, loadout: nodeLoadoutContext(), isAi: (p) => p === 1,
    log: (l: string) => void logs.push(l),
    dispatch: (a) => {
      submitted.push(a as Dict);
      return { success: false, error: 'recorded', events: [], changes: [] } as unknown as DispatchResult;
    },
  });
  return { drv, submitted, logs };
}

for (const type of ['DECLINE_COMMAND_REROLL', 'USE_COMMAND_REROLL']) {
  test(`${type} queued after the re-roll was answered: faithful sends it (Godot), fixed drops it`, () => {
    const { state, uid } = movement(false);
    const action = { type, actor_unit_id: uid, player: 1, _ai_description: `AI ${type === 'USE_COMMAND_REROLL' ? 'uses' : 'declines'} Command Re-roll on advance_roll` };

    const faithful = driver(cloneValue(state), false);
    faithful.drv.submitReactive(1, action);
    faithful.drv.drainDeferred();
    assert.deepEqual(faithful.submitted.map((a) => a.type), [type], 'faithful: the stale answer is sent (the engine refuses it)');

    const fixed = driver(cloneValue(state), true);
    fixed.drv.submitReactive(1, action);
    fixed.drv.drainDeferred();
    assert.deepEqual(fixed.submitted, [], 'fixed: nothing is sent');
    assert.ok(fixed.logs.some((l) => l.includes(`Reactive ${type} for ${uid} dropped`) && l.includes('AI4-REROLL-DOUBLE fixed')), fixed.logs.join('\n'));
  });
}

test('fixed, the re-roll still pending: the queued answer is sent as before', () => {
  const { state, uid } = movement(true);
  const fixed = driver(state, true);
  fixed.drv.submitReactive(1, { type: 'DECLINE_COMMAND_REROLL', actor_unit_id: uid, player: 1, _ai_description: 'AI declines Command Re-roll on advance_roll' });
  fixed.drv.drainDeferred();
  assert.deepEqual(fixed.submitted.map((a) => a.type), ['DECLINE_COMMAND_REROLL']);
});

test('new games play it fixed: FIXED_DEFECT_IDS has AI4-REROLL-DOUBLE', () => {
  assert.ok(FIXED_DEFECT_IDS.includes('AI4-REROLL-DOUBLE'));
});
