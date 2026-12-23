// Z4-4: an AI seat's paused Advance roll (MovementPhase._awaiting_reroll_decision) whose
// command_reroll_opportunity answer was lost (a seat resync drops queued answers) made the AI
// re-send BEGIN_ADVANCE forever (the phase accepts it, re-rolls and pauses again). The driver now
// answers the pending re-roll from the phase state through the same handler as the signal
// (AIPlayer._on_command_reroll_opportunity), never re-sending BEGIN_*.
//   - the answer equals Godot's for every roll 1-6 x CP 0-4 x player x free re-roll source
//     (40k/tools/parity/export_ai_advance_reroll_goldens.gd -> fixtures/godot-ai-advance-reroll.json.gz);
//   - loop guard: evaluated again and again on a state that stays paused, the AI only answers
//     the re-roll; a human seat's pause is left to the human.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { cloneValue, type DispatchResult, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { AiDriver } from '../src/driver/loop.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts

const GOLDEN = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-ai-advance-reroll.json.gz', import.meta.url))).toString('utf8')) as { cases: Dict[] };
const bundle = readBundle('cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz');
const source = fromBundle(bundle, 'cf_g01');
const data = loadAiData();

/** A Movement-phase state where `player`'s unit is paused on its Advance roll's re-roll decision. */
function paused(player: number, cp: number, roll: number, free: string): { state: State & Dict; uid: string } {
  const state = cloneValue(source.initialState) as State & Dict;
  const uid = Object.keys(state.units).find((u) => Number(state.units[u].owner) === player)!;
  state.meta.phase = Phase.MOVEMENT;
  state.meta.active_player = player;
  for (const p of ['1', '2']) state.players[p].cp = cp;
  state.phase_state = { ...(state.phase_state ?? {}), movement: {
    ...((state.phase_state as Dict | undefined)?.movement ?? {}),
    _awaiting_reroll_decision: true,
    _reroll_pending_unit_id: uid,
    _reroll_pending_data: { advance_roll: roll, move_inches: 6, unit_id: uid, unit_name: String(state.units[uid].meta?.name ?? uid), free_ability: free },
  } };
  return { state, uid };
}

function driver(state: State, isAi: (p: number) => boolean): { drv: AiDriver; submitted: Dict[] } {
  const submitted: Dict[] = [];
  const drv = new AiDriver({
    engine: engineContextFor(source), state, mem: seededAiMemory(data, 1), data, abilityEffects: ABILITY_EFFECTS, loadout: nodeLoadoutContext(), isAi,
    // record instead of running (the state stays paused: the worst case, a lost answer every time)
    dispatch: (a) => {
      submitted.push(a as Dict);
      return { success: true, events: [], changes: [] } as unknown as DispatchResult;
    },
  });
  return { drv, submitted };
}

test('the AI answers a pending Advance re-roll as Godot does (120 cases)', () => {
  assert.equal(GOLDEN.cases.length, 120);
  for (const g of GOLDEN.cases) {
    const { state, uid } = paused(g.player, g.cp, g.roll, g.free_ability_name);
    const { drv, submitted } = driver(state, (p) => p === g.player);
    assert.equal(drv.evaluateAndAct(), 'acted');
    drv.drainDeferred();
    const at = `P${g.player} cp ${g.cp} roll ${g.roll} free '${g.free_ability_name}'`;
    assert.equal(submitted.length, 1, at);
    assert.equal(submitted[0].type, g.type, at);
    assert.equal(submitted[0].actor_unit_id, uid, at);
    assert.equal(submitted[0].player, g.player, at);
  }
});

test('loop guard: a paused Advance is only ever answered, never re-BEGUN; a human seat is left alone', () => {
  const { state } = paused(2, 1, 2, '');
  const { drv, submitted } = driver(state, (p) => p === 2);
  for (let i = 0; i < 20; i++) drv.step();
  assert.ok(submitted.length > 0);
  assert.deepEqual([...new Set(submitted.map((a) => String(a.type)))], ['DECLINE_COMMAND_REROLL']);
  assert.ok(!submitted.some((a) => String(a.type).startsWith('BEGIN_')));

  const human = driver(paused(1, 1, 2, '').state, (p) => p === 2);
  for (let i = 0; i < 5; i++) human.drv.step();
  assert.ok(!human.submitted.some((a) => /COMMAND_REROLL|^BEGIN_/.test(String(a.type))), 'P1 (human) answers its own re-roll');
});
