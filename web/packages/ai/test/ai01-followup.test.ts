// AI-01 (AIPlayer._answer_ai_owned_pending_window, AIPlayer.gd:1868-1990): a seat the AI took over
// (Main._on_disconnect_continue_single_player) still owes what was pending when it changed hands. Case 1
// (a BasePhase window) was ported first; these are cases 2 and 3, the shooting reactive window and the
// follow-ups of a used stratagem (Z5's scenario ork11e_ai_takeover_pending_followup).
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

/** `phase`, P`active`'s turn, with the given phase locals merged in. */
function stateWith(phase: number, active: number, section: string, locals: Dict): State & Dict {
  const state = cloneValue(source.initialState) as State & Dict;
  state.meta.phase = phase;
  state.meta.active_player = active;
  const ps = (state.phase_state ?? {}) as Dict;
  state.phase_state = { ...ps, [section]: { ...(ps[section] ?? {}), ...locals } };
  return state;
}
const unitOf = (state: Dict, owner: number): string => Object.keys(state.units).find((u) => Number(state.units[u].owner) === owner)!;

/** A driver for the AI seat `ai`; `refuse` makes the dispatcher refuse those action types. */
function driver(state: State, ai: number, refuse: string[] = []): { drv: AiDriver; submitted: Dict[] } {
  const submitted: Dict[] = [];
  const drv = new AiDriver({
    engine: engineContextFor(source), state, mem: seededAiMemory(data, 1), data, abilityEffects: ABILITY_EFFECTS, loadout: nodeLoadoutContext(), isAi: (p) => p === ai,
    dispatch: (a) => {
      submitted.push(a as Dict);
      const ok = !refuse.includes(String((a as Dict).type));
      return { success: ok, error: ok ? undefined : 'refused (test)', events: [], changes: [] } as unknown as DispatchResult;
    },
  });
  return { drv, submitted };
}
const run = (drv: AiDriver): void => {
  drv.step();
  drv.drainDeferred();
};

test('AI-01 case 3: the Movement reactive normal move of a seat now AI ends where the unit stands (CONFIRM_UNIT_MOVE)', () => {
  const st0 = cloneValue(source.initialState) as Dict;
  const uid = unitOf(st0, 2);
  const state = stateWith(Phase.MOVEMENT, 1, 'movement', { _ork11e_reactive_move: { player: 2, unit_id: uid, max_inches: 6, source: 'SCARPER!' } });
  const { drv, submitted } = driver(state, 2);
  run(drv);
  assert.equal(submitted.length, 1);
  assert.deepEqual({ ...submitted[0], _ai_description: undefined, _ai01: undefined }, { type: 'CONFIRM_UNIT_MOVE', player: 2, actor_unit_id: uid, payload: {}, _ai_description: undefined, _ai01: undefined });
  assert.match(String(submitted[0]._ai_description), /took over Player 2\) ends the SCARPER! move/);
});

test('AI-01 case 3: READIED BRAWLERS — the AI keeps the first remaining unit embarked (SKIP_ASSAULT_DISEMBARK)', () => {
  const state = stateWith(Phase.MOVEMENT, 1, 'movement', { _ork11e_assault_disembark: { player: 2, transport_id: 'U_T', remaining: ['U_A', 'U_B'] } });
  const { drv, submitted } = driver(state, 2);
  run(drv);
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].type, 'SKIP_ASSAULT_DISEMBARK');
  assert.equal(submitted[0].actor_unit_id, 'U_A');
  assert.equal(submitted[0].player, 2);
});

test('AI-01 case 3: the Shooting reactive move goes AUTO, then CONFIRM, then SKIP (AIPlayer.gd:1955-1975)', () => {
  const st0 = cloneValue(source.initialState) as Dict;
  const uid = unitOf(st0, 2);
  const state = stateWith(Phase.SHOOTING, 1, 'shooting', { _ork11e_followup: { player: 2, unit_id: uid, source: 'SURGE' } });
  // happy path: AUTO accepted (the follow-up still pending in this fixed state: the next step is CONFIRM)
  const ok = driver(state, 2);
  run(ok.drv);
  ok.drv.observe({ success: true, events: [{ type: 'action_taken' }], changes: [] } as unknown as DispatchResult); // progress: a fresh answer
  run(ok.drv);
  assert.deepEqual(ok.submitted.map((a) => a.type), ['ORK11E_REACTIVE_MOVE_AUTO', 'ORK11E_REACTIVE_MOVE_CONFIRM']);
  // refused steps: Godot's code (not its comment) moves the step map on before the answer runs, so a refused
  // AUTO is followed by CONFIRM (a new signature = a fresh item), a refused CONFIRM by SKIP, and a refused SKIP by nothing (same signature, attempt 1: give up)
  const bad = driver(state, 2, ['ORK11E_REACTIVE_MOVE_AUTO', 'ORK11E_REACTIVE_MOVE_CONFIRM', 'ORK11E_REACTIVE_MOVE_SKIP']);
  for (let i = 0; i < 5; i++) run(bad.drv);
  assert.deepEqual(bad.submitted.filter((a) => /^ORK11E_REACTIVE_MOVE_/.test(String(a.type))).map((a) => a.type), ['ORK11E_REACTIVE_MOVE_AUTO', 'ORK11E_REACTIVE_MOVE_CONFIRM', 'ORK11E_REACTIVE_MOVE_SKIP']);
});

test('AI-01: nothing owed by a human seat, and a pending follow-up is never answered with a window decline', () => {
  const human = stateWith(Phase.MOVEMENT, 1, 'movement', { _ork11e_assault_disembark: { player: 2, transport_id: 'U_T', remaining: ['U_A'] } });
  const h = driver(human, 1); // the AI is P1; the follow-up is P2's (human)
  run(h.drv);
  assert.ok(!h.submitted.some((a) => /ASSAULT_DISEMBARK|WINDOW_STRATAGEM/.test(String(a.type))), JSON.stringify(h.submitted.map((a) => a.type)));
  const ai = driver(stateWith(Phase.MOVEMENT, 1, 'movement', { _ork11e_assault_disembark: { player: 2, transport_id: 'U_T', remaining: ['U_A'] } }), 2);
  run(ai.drv);
  assert.ok(!ai.submitted.some((a) => a.type === 'DECLINE_WINDOW_STRATAGEM'), 'case 3 is not a window');
});

test('AI-01 case 2: the Shooting reactive window of a seat now AI is answered (DECLINE_REACTIVE_STRATAGEM when nothing is worth it)', () => {
  const state = stateWith(Phase.SHOOTING, 1, 'shooting', { awaiting_reactive_stratagem: true, active_shooter_id: unitOf(cloneValue(source.initialState) as Dict, 1), confirmed_assignments: [] });
  const { drv, submitted } = driver(state, 2);
  run(drv);
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].player, 2);
  assert.match(String(submitted[0].type), /^(DECLINE|USE)_REACTIVE_STRATAGEM$/);
});
