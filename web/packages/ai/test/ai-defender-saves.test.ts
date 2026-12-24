// Y1 (g70 seq 34): a human's staged shooting at an AI unit leaves the save batch for the AI
// defender (ShootingPhase.pending_save_data, room decision `saves`); nobody rolled it. In Godot the
// save overlay rolls it in its auto mode for an AI defender (AllocationGroupOverlay._compute_auto_mode),
// which the engine's ALLOCATE_SAVES ports. The driver now answers it for its AI seat, never on that
// seat's own turn (an AI attacker's saves are rolled inside its action).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, type DispatchResult, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { AiDriver } from '../src/driver/loop.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts

const bundle = readBundle('cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz');
const source = fromBundle(bundle, 'cf_g01');
const data = loadAiData();

/** Shooting phase, `active` shooting; a save batch pending against a unit of `defender`. */
function pendingSaves(active: number, defender: number, melee = false): State & Dict {
  const state = cloneValue(source.initialState) as State & Dict;
  const target = Object.keys(state.units).find((u) => Number(state.units[u].owner) === defender)!;
  state.meta.phase = melee ? Phase.FIGHT : Phase.SHOOTING;
  state.meta.active_player = active;
  const batch = [{ target_unit_id: target, wounds_to_save: 2, weapon_name: 'test' }];
  state.phase_state = { ...(state.phase_state ?? {}), ...(melee
    ? { fight: { ...((state.phase_state as Dict | undefined)?.fight ?? {}), awaiting_melee_saves: true, pending_melee_save_data: batch } }
    : { shooting: { ...((state.phase_state as Dict | undefined)?.shooting ?? {}), pending_save_data: batch } }) };
  return state;
}

function driver(state: State, isAi: (p: number) => boolean, uiRollsDefenderSaves?: boolean): { drv: AiDriver; submitted: Dict[] } {
  const submitted: Dict[] = [];
  const drv = new AiDriver({
    engine: engineContextFor(source), state, mem: seededAiMemory(data, 1), data, abilityEffects: ABILITY_EFFECTS, loadout: nodeLoadoutContext(), isAi, uiRollsDefenderSaves,
    dispatch: (a) => {
      submitted.push(a as Dict);
      return { success: true, events: [], changes: [] } as unknown as DispatchResult;
    },
  });
  return { drv, submitted };
}

for (const melee of [false, true]) {
  test(`the AI seat rolls the saves of a human's ${melee ? 'melee' : 'shooting'} attack (ALLOCATE_SAVES, computer allocation)`, () => {
    const { drv, submitted } = driver(pendingSaves(2, 1, melee), (p) => p === 1);
    assert.equal(drv.step(), 'acted');
    drv.drainDeferred();
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0].type, 'ALLOCATE_SAVES');
    assert.equal(submitted[0].player, 1);
    assert.deepEqual(submitted[0].payload, {}, 'default order + auto picks (the overlay auto mode)');
  });
}

test('a human defender rolls their own saves; the AI does not answer on its own turn', () => {
  const human = driver(pendingSaves(2, 1), (p) => p === 2);
  human.drv.step();
  assert.ok(!human.submitted.some((a) => a.type === 'ALLOCATE_SAVES'), 'P1 (human) owns its saves');
  const own = driver(pendingSaves(1, 1), (p) => p === 1);
  own.drv.step();
  assert.ok(!own.submitted.some((a) => a.type === 'ALLOCATE_SAVES'), 'never on the AI seat\'s own turn');
});

test('uiRollsDefenderSaves: a host that emulates the save overlay (the scenario harness) rolls them, not the driver', () => {
  for (const melee of [false, true]) {
    const { drv, submitted } = driver(pendingSaves(2, 1, melee), (p) => p === 1, true);
    drv.step();
    drv.drainDeferred();
    assert.ok(!submitted.some((a) => a.type === 'ALLOCATE_SAVES'), `${melee ? 'melee' : 'shooting'}: left to the host's overlay`);
  }
});

test("the Fight phase: the opponent's fighter attacks in the AI's own turn, so the AI (the active player) rolls its melee saves", () => {
  const state = pendingSaves(1, 1, true); // P1 active and defending: P2's unit is the active fighter
  const fighter = Object.keys(state.units).find((u) => Number(state.units[u].owner) === 2)!;
  (state.phase_state as Dict).fight.active_fighter_id = fighter;
  const { drv, submitted } = driver(state, (p) => p === 1);
  drv.step();
  drv.drainDeferred();
  assert.ok(submitted.some((a) => a.type === 'ALLOCATE_SAVES' && a.player === 1), JSON.stringify(submitted.map((a) => a.type)));
  // and still never for the attacker's own seat: P1's fighter attacking a P2 unit in P1's turn
  const own = pendingSaves(1, 2, true);
  (own.phase_state as Dict).fight.active_fighter_id = Object.keys(own.units).find((u) => Number(own.units[u].owner) === 1)!;
  const o = driver(own, (p) => p === 1);
  o.drv.step();
  assert.ok(!o.submitted.some((a) => a.type === 'ALLOCATE_SAVES'), 'P2 (human) owns its saves');
});
