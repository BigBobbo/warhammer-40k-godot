// AI formations, Supreme Commander (GODOT DEFECT AI4-SUPREME, fixed behind the rules switch): with the fix,
// an army with a "Supreme Commander" (Ghazghkull Thraka, Trajann Valoris: "This model must be your Warlord")
// gets it designated, whatever the wound / attachment scores and even when another character is already
// Warlord — else FormationsPhase refuses CONFIRM_FORMATIONS and the AI can never confirm. Godot-faithful
// (the default) keeps Godot's _choose_warlord, which ignores the rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue } from '@w40k/engine/core';
import { engineContextFor, fromBundle } from '@w40k/engine/replay';
import { withGodotDefectsFixed } from '@w40k/engine/engine';
import { findSupremeCommanderUnit } from '@w40k/engine/phases/setup';
import { createAiContext } from '../src/context.ts';
import { createAiMemory } from '../src/memory.ts';
import { chooseWarlord } from '../src/phases/formations.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

/** fixed: the context plays AI4-SUPREME fixed (default); false = Godot-faithful. */
function setup(fixed = true) {
  const source = fromBundle(readBundle('cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz'), 'cf_g01');
  const state = cloneValue(source.initialState) as Dict;
  const engine = engineContextFor(source);
  if (fixed) withGodotDefectsFixed(engine, 'AI4-SUPREME');
  const c = createAiContext({ mem: createAiMemory(), data: loadAiData(), abilityEffects: ABILITY_EFFECTS, engine, state: state as never });
  // the player with the most CHARACTER units
  const chars = (p: number): string[] => Object.keys(state.units).filter((id) => state.units[id].owner === p && (state.units[id].meta?.keywords ?? []).includes('CHARACTER'));
  const player = chars(1).length >= chars(2).length ? 1 : 2;
  const ids = chars(player).sort((a, b) => Number(state.units[a].meta?.stats?.wounds ?? 0) - Number(state.units[b].meta?.stats?.wounds ?? 0));
  for (const id of ids) state.units[id].meta.is_warlord = false;
  return { c, state, player, ids };
}

test('fixed: the AI designates its Supreme Commander, not the higher-scored character', () => {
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

test('fixed: another character already Warlord, the AI still designates the Supreme Commander', () => {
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

// Z4's vs-AI game: 40k/armies/orks.json as listed (Ghazghkull Thraka's datasheet prints "SUPREME
// COMMANDER"; the list presets U_WARBOSS_B as Warlord). Godot's AI loops here: FormationsPhase finds
// the Supreme Commander (case-insensitive) and refuses CONFIRM_FORMATIONS, while _choose_warlord
// (AIDecisionMaker.gd:4313-4317) returns {} because a warlord is already set — AI4-SUPREME.
test('fixed: the Orks list with Ghazghkull (orks.json, Warboss preset as Warlord), the AI designates Ghazghkull', async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const army = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../40k/armies/orks.json', import.meta.url)), 'utf8')) as Dict;
  const { c, state } = setup();
  for (const id of Object.keys(state.units)) if (state.units[id].owner === 2) delete state.units[id];
  for (const [id, u] of Object.entries(army.units as Dict)) state.units[id] = { ...cloneValue(u), owner: 2 };
  assert.equal(state.units.U_WARBOSS_B.meta.is_warlord, true, 'the list presets the Warboss');
  assert.equal(findSupremeCommanderUnit(state as never, 2), 'U_GHAZGHKULL_THRAKA_A');
  const characters = Object.keys(state.units).filter((id) => state.units[id].owner === 2 && (state.units[id].meta?.keywords ?? []).includes('CHARACTER'));
  const actions = characters.map((id) => ({ type: 'DESIGNATE_WARLORD', unit_id: id, player: 2 }));
  assert.ok(actions.some((a) => a.unit_id === 'U_GHAZGHKULL_THRAKA_A'));
  assert.equal(chooseWarlord(c, state, actions, 2).unit_id, 'U_GHAZGHKULL_THRAKA_A');
});

// Godot-faithful (the default context): _choose_warlord as Godot has it (AIDecisionMaker.gd:4306) — the rule is ignored.
test('faithful (Godot): the Supreme Commander is ignored; the scores pick, and a preset Warlord stops the AI', async () => {
  const { c, state, player, ids } = setup(false);
  const weakest = ids[0];
  state.units[weakest].meta.abilities = [...(state.units[weakest].meta.abilities ?? []), { name: 'Supreme Commander' }];
  assert.equal(findSupremeCommanderUnit(state as never, player), weakest);
  const actions = ids.map((id) => ({ type: 'DESIGNATE_WARLORD', unit_id: id, player }));
  const r = chooseWarlord(c, state, actions, player);
  assert.notEqual(r.unit_id, weakest);
  assert.ok(!/Supreme Commander/.test(String(r._ai_description ?? '')));
  // the Orks list: the Warboss is preset, so Godot's AI designates no one (and CONFIRM_FORMATIONS is refused: R1-7)
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const army = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../40k/armies/orks.json', import.meta.url)), 'utf8')) as Dict;
  const f = setup(false);
  for (const id of Object.keys(f.state.units)) if (f.state.units[id].owner === 2) delete f.state.units[id];
  for (const [id, u] of Object.entries(army.units as Dict)) f.state.units[id] = { ...cloneValue(u), owner: 2 };
  const characters = Object.keys(f.state.units).filter((id) => f.state.units[id].owner === 2 && (f.state.units[id].meta?.keywords ?? []).includes('CHARACTER'));
  assert.deepEqual(chooseWarlord(f.c, f.state, characters.map((id) => ({ type: 'DESIGNATE_WARLORD', unit_id: id, player: 2 })), 2), {});
});
