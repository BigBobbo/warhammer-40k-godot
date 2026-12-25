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

// Z4 (g70 seq 238, human Custodes seat taken over by the AI policy): FIRE OVERWATCH by P1 during P2's Movement phase
// leaves its snap-shot saves on P2's (the ACTIVE player's) unit (MovementPhase.pending_save_data, room decision
// `saves` for P2). The defender is the active player, so "the attacker is the active player" skipped it and the
// decision maker answered END_MOVEMENT (refused: "Waiting for Player 2 to allocate the FIRE OVERWATCH wounds").
// The attacker is now the batch's shooter (shooter_unit_id's owner).
test('Fire Overwatch snap saves on the active player\'s unit: the AI defender (active) rolls them', () => {
  const state = cloneValue(source.initialState) as State & Dict;
  const target = Object.keys(state.units).find((u) => Number(state.units[u].owner) === 2)!;
  const shooter = Object.keys(state.units).find((u) => Number(state.units[u].owner) === 1)!;
  state.meta.phase = Phase.MOVEMENT;
  state.meta.active_player = 2;
  state.phase_state = { ...(state.phase_state ?? {}), movement: { ...((state.phase_state as Dict | undefined)?.movement ?? {}), pending_save_data: [{ target_unit_id: target, shooter_unit_id: shooter, wounds_to_save: 2, weapon_name: 'snap' }] } };
  const { drv, submitted } = driver(state, (p) => p === 2);
  assert.equal(drv.step(), 'acted');
  drv.drainDeferred();
  assert.deepEqual(submitted.map((a) => [a.type, a.player]), [['ALLOCATE_SAVES', 2]]);
});

test('Z4 g70 seq 238 (the real dump): the engine accepts the AI defender\'s ALLOCATE_SAVES and the Movement phase goes on', async () => {
  const { readFileSync } = await import('node:fs');
  const { gunzipSync } = await import('node:zlib');
  const { createEngineContext } = await import('@w40k/engine/engine-context');
  const { nodeEngineData } = await import('@w40k/engine/replay/node-data');
  const { SeedSource } = await import('@w40k/engine/rng');
  const { dispatch } = await import('@w40k/engine/core');
  const d = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/z4-snap-saves-g70-seq238.json.gz', import.meta.url))).toString()) as Dict;
  const s = cloneValue(d.before.state) as State & Dict;
  // the room's context: P2 is a human seat (the engine pauses for its saves)
  const ctx = createEngineContext(nodeEngineData(), { initialState: s }, { seeds: new SeedSource({ testModeSeed: BigInt(d.rng0.testModeSeed), counter: d.rng0.counter }), seats: { isAi: (p: number) => p !== 2, networked: false } });
  const sent: Array<[string, boolean, string]> = [];
  const drv = new AiDriver({
    engine: ctx, state: s, mem: seededAiMemory(data, 1), data, abilityEffects: ABILITY_EFFECTS, loadout: nodeLoadoutContext(), isAi: (p) => p === 2, aiSeats: () => true, installDecider: false,
    dispatch: (a) => {
      const r = dispatch(ctx, s, a as never) as DispatchResult & Dict;
      sent.push([String((a as Dict).type), !!r.success, String(r.error ?? '')]);
      return r;
    },
  });
  assert.equal(drv.evaluateAndAct(), 'acted');
  drv.drainDeferred();
  assert.deepEqual(sent[0], ['ALLOCATE_SAVES', true, ''], JSON.stringify(sent));
  assert.ok(!sent.some(([t]) => t === 'END_MOVEMENT' || t === 'DECLINE_WINDOW_STRATAGEM'), JSON.stringify(sent));
  assert.ok(!Array.isArray(s.phase_state?.movement?.pending_save_data) || s.phase_state.movement.pending_save_data.length === 0, 'the batch is resolved');
});

// Merge of AI2 x AI4 (fc60e68c2): the GODOT DEFECT AI2-F3 guard (both seats AI, the engine seats human) must only
// leave to _decide_fight's empty APPLY_MELEE_SAVES the case AI2-F3 is about: the ACTIVE player defending against the
// non-active player's fighter. The active AI's own fighter attacking the other AI seat's unit is the ordinary case
// both parents answered with the defender's ALLOCATE_SAVES (AI2: d !== active; AI4: d !== attacker).
test('both seats AI (AI2-F3 faithful): the active fighter\'s attack on the other AI seat — the defender rolls its melee saves', () => {
  const state = pendingSaves(1, 2, true); // P1 active and fighting; P2 defends
  (state.phase_state as Dict).fight.active_fighter_id = Object.keys(state.units).find((u) => Number(state.units[u].owner) === 1)!;
  const { drv, submitted } = driver(state, () => true);
  assert.equal(drv.step(), 'acted');
  drv.drainDeferred();
  assert.deepEqual(submitted.map((a) => [a.type, a.player]), [['ALLOCATE_SAVES', 2]], JSON.stringify(submitted));
  assert.deepEqual(submitted[0].payload, {});
});

test('both seats AI (AI2-F3 faithful): the non-active fighter\'s attack on the active player — left to _decide_fight (no driver ALLOCATE_SAVES)', () => {
  const state = pendingSaves(1, 1, true); // P1 active and defending: P2's unit is the active fighter
  (state.phase_state as Dict).fight.active_fighter_id = Object.keys(state.units).find((u) => Number(state.units[u].owner) === 2)!;
  const { drv, submitted } = driver(state, () => true);
  drv.step();
  drv.drainDeferred();
  assert.ok(!submitted.some((a) => a.type === 'ALLOCATE_SAVES'), JSON.stringify(submitted));
});
