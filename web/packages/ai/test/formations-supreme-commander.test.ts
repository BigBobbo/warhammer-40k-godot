// AI formations, Supreme Commander (AI4-SUPREME, a deliberate departure from Godot's
// _choose_warlord): an army with a "Supreme Commander" (Ghazghkull Thraka, Trajann
// Valoris: "This model must be your Warlord") gets it designated, whatever the
// wound / attachment scores and even when another character is already Warlord —
// else FormationsPhase refuses CONFIRM_FORMATIONS and the AI can never confirm.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue } from '@w40k/engine/core';
import { engineContextFor, fromBundle } from '@w40k/engine/replay';
import { findSupremeCommanderUnit } from '@w40k/engine/phases/setup';
import { createAiContext } from '../src/context.ts';
import { createAiMemory } from '../src/memory.ts';
import { chooseWarlord } from '../src/phases/formations.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

function setup() {
  const source = fromBundle(readBundle('cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz'), 'cf_g01');
  const state = cloneValue(source.initialState) as Dict;
  const engine = engineContextFor(source);
  const c = createAiContext({ mem: createAiMemory(), data: loadAiData(), abilityEffects: ABILITY_EFFECTS, engine, state: state as never });
  // the player with the most CHARACTER units
  const chars = (p: number): string[] => Object.keys(state.units).filter((id) => state.units[id].owner === p && (state.units[id].meta?.keywords ?? []).includes('CHARACTER'));
  const player = chars(1).length >= chars(2).length ? 1 : 2;
  const ids = chars(player).sort((a, b) => Number(state.units[a].meta?.stats?.wounds ?? 0) - Number(state.units[b].meta?.stats?.wounds ?? 0));
  for (const id of ids) state.units[id].meta.is_warlord = false;
  return { c, state, player, ids };
}

test('the AI designates its Supreme Commander, not the higher-scored character', () => {
  const { c, state, player, ids } = setup();
  assert.ok(ids.length >= 2, `${ids.length} characters`);
  const weakest = ids[0];
  state.units[weakest].meta.abilities = [...(state.units[weakest].meta.abilities ?? []), { name: 'Supreme Commander', type: 'Datasheet' }];
  assert.equal(findSupremeCommanderUnit(state as never, player), weakest);
  const actions = ids.map((id) => ({ type: 'DESIGNATE_WARLORD', unit_id: id, player }));
  // without the rule the scores pick someone else (Godot's _choose_warlord)
  delete state.units[weakest].meta.abilities.at(-1).name;
  const plain = chooseWarlord(c, state, actions, player);
  assert.notEqual(plain.unit_id, weakest);
  state.units[weakest].meta.abilities.at(-1).name = 'SUPREME COMMANDER'; // printed upper-case on Trajann (case-insensitive)
  const r = chooseWarlord(c, state, actions, player);
  assert.equal(r.unit_id, weakest);
  assert.match(String(r._ai_description), /Supreme Commander/);
});

test('another character already Warlord: the AI still designates the Supreme Commander', () => {
  const { c, state, player, ids } = setup();
  const [sc, other] = [ids[0], ids[ids.length - 1]];
  state.units[sc].meta.abilities = [...(state.units[sc].meta.abilities ?? []), { name: 'Supreme Commander' }];
  state.units[other].meta.is_warlord = true;
  const actions = ids.filter((id) => id !== other).map((id) => ({ type: 'DESIGNATE_WARLORD', unit_id: id, player }));
  assert.equal(chooseWarlord(c, state, actions, player).unit_id, sc);
  // the Supreme Commander already the Warlord: nothing to do (Godot)
  state.units[other].meta.is_warlord = false;
  state.units[sc].meta.is_warlord = true;
  assert.deepEqual(chooseWarlord(c, state, actions.filter((a) => a.unit_id !== sc), player), {});
});
