// _decide_command (src/phases/command.ts) on a real recorded state (cf_g01
// final snapshot) with action lists shaped like CommandPhase.get_available_actions
// (CommandPhase.gd:460-560). Hand-checked against AIDecisionMaker.gd:6351-6744.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, type State } from '@w40k/engine/core';
import { withGodotDefectsFixed } from '@w40k/engine/engine';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { createAiContext, type AiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { enginePorts } from '../src/ports/engine.ts';
import { decideCommand, evaluateInsaneBravery, selectCombatDoctrine } from '../src/phases/command.ts';
import { decide } from '../src/decide.ts';
import { chargeSuccessProbability, p2d6Fail } from '../src/eval/stratagems.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';
import { engineDataTables } from './support/engine-data.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = { [k: string]: any };
const FILE = 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';
const BUNDLE = readBundle(FILE);
const SOURCE = fromBundle(BUNDLE, FILE);
const DATA = loadAiData();

function fixture(edit: (s: Obj) => void = () => {}): { c: AiContext; state: State } {
  const engine = engineContextFor(SOURCE, { data: engineDataTables() as never });
  const state = cloneValue(BUNDLE.final_snapshot) as State;
  edit(state as Obj);
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  const c = createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine, state, ports: enginePorts(engine, state, nodeLoadoutContext()) });
  return { c, state };
}

const unitsOf = (s: Obj, p: number): string[] => Object.keys(s.units).filter((u) => s.units[u].owner === p && s.units[u].models.some((m: Obj) => m.alive !== false));

test('2D6 probabilities (_charge_success_probability / _p_2d6_fail)', () => {
  assert.equal(chargeSuccessProbability(2), 1.0);
  assert.equal(chargeSuccessProbability(7), 21 / 36);
  assert.equal(chargeSuccessProbability(12.5), 0.0);
  assert.equal(p2d6Fail(7), 1.0 - 21 / 36);
});

test('re-roll offers are declined first (command-phase fallback)', () => {
  const { c, state } = fixture();
  const d = decideCommand(c, cloneValue(state), [{ type: 'USE_COMMAND_REROLL', unit_id: 'U1' }, { type: 'DECLINE_COMMAND_REROLL', unit_id: 'U1' }, { type: 'BATTLE_SHOCK_TEST', unit_id: 'U2' }], 1);
  assert.deepEqual(d, { type: 'DECLINE_COMMAND_REROLL', actor_unit_id: 'U1', _ai_description: 'Decline Command Re-roll (command phase fallback)' });
});

test('a pending battle-shock test is taken before ending the phase', () => {
  const { c, state } = fixture();
  const u = unitsOf(state, 1)[0];
  const d = decideCommand(c, cloneValue(state), [{ type: 'BATTLE_SHOCK_TEST', unit_id: u }, { type: 'END_COMMAND' }], 1);
  assert.equal(d.type, 'BATTLE_SHOCK_TEST');
  assert.equal(d.unit_id, u);
});

test('INSANE BRAVERY: score = P(fail) x value, used only at >= 1.2', () => {
  const { c, state } = fixture((s) => {
    for (const id of Object.keys(s.units)) s.units[id].meta.stats.leadership = 9;
  });
  const u = unitsOf(state, 1)[0];
  const pts = Number(state.units[u].meta.points ?? 0);
  const d = evaluateInsaneBravery(c, cloneValue(state), [{ type: 'USE_STRATAGEM', stratagem_id: 'insane_bravery', target_unit_id: u }], 1);
  // Ld 9: P(2D6 < 9) = 26/36; value = 3 (on objective) or 0, + pts/100, +1 at round >= 3 (round 5 here).
  const steps = c.mem.caches.thinkingSteps.join('\n');
  assert.match(steps, /fail chance 72% \(Ld 9\)/);
  const m = /value ([\d.]+) → score ([\d.]+)/.exec(steps)!;
  const value = Number(m[1]);
  assert.ok(Math.abs(value - (pts / 100 + 1 + (value >= 3 + pts / 100 ? 3 : 0))) < 0.06, `value ${value}`);
  assert.equal(d.type === 'USE_STRATAGEM', (26 / 36) * value >= 1.2);
});

test('Combat Doctrines: assault early, tactical round 3, devastator late, first as fallback', () => {
  const { c } = fixture();
  const acts = [{ type: 'SELECT_COMBAT_DOCTRINE', doctrine_key: 'devastator' }, { type: 'SELECT_COMBAT_DOCTRINE', doctrine_key: 'tactical' }, { type: 'SELECT_COMBAT_DOCTRINE', doctrine_key: 'assault' }];
  assert.equal(selectCombatDoctrine(c, acts, 1).doctrine_key, 'assault');
  assert.equal(selectCombatDoctrine(c, acts, 3).doctrine_key, 'tactical');
  assert.equal(selectCombatDoctrine(c, acts, 4).doctrine_key, 'devastator');
  assert.equal(selectCombatDoctrine(c, [{ type: 'SELECT_COMBAT_DOCTRINE', doctrine_key: 'x' }], 1).doctrine_key, 'x');
});

test('END_COMMAND when nothing is owed; secondary + primary awareness built and cached for the round', () => {
  const { c, state } = fixture();
  const d = decide(c, 6, cloneValue(state), [{ type: 'END_COMMAND' }], 2);
  assert.equal(d.type, 'END_COMMAND');
  assert.ok(Object.hasOwn(c.mem.caches.secondaryAwarenessP2, 'active_mission_ids'));
  assert.equal(c.mem.caches.secondaryAwarenessRoundP2, state.meta.battle_round);
  assert.equal(c.mem.caches.primaryAwarenessRoundP2, state.meta.battle_round);
});

test('REPLACE_SECONDARY_MISSION: a draw with achievability <= 0.25 is replaced when CP >= 1', () => {
  const { c, state } = fixture((s) => {
    s.players['2'].cp = 2;
  });
  const active = state.secondary_missions.player_state['2'].active as Obj[];
  const acts = active.map((_m, i) => ({ type: 'REPLACE_SECONDARY_MISSION', mission_index: i }));
  const d = decideCommand(c, cloneValue(state), [...acts, { type: 'END_COMMAND' }], 2);
  const recs = c.mem.caches.decisionRecords.filter((r) => r.decision_type === 'replace_secondary');
  assert.equal(recs.length, 1);
  if (d.type === 'REPLACE_SECONDARY_MISSION') assert.match(String(d._ai_description), /achievability 0\.[0-2]/);
  else assert.equal(d.type, 'END_COMMAND');
});

test('SECONDARY-SWAP fixed: a stratagem comes before the swap, and after the swap only END_COMMAND', () => {
  for (const swapped of [false, true]) {
    const { c, state } = fixture((s) => {
      Object.assign(s.players['2'], { cp: 2 });
      Object.assign(s.meta, { active_player: 2 });
      if (swapped) s.secondary_missions.player_state['2'].swapped_in_round = s.meta.battle_round;
    });
    withGodotDefectsFixed(c.engine, 'SECONDARY-SWAP');
    let asked = 0;
    c.stratagems = new Proxy(c.stratagems, { get: (t, k, r) => { if (k === 'getImplementedFactionStratagemsForPlayer') asked++; return Reflect.get(t, k, r); } });
    const active = state.secondary_missions.player_state['2'].active as Obj[];
    const acts = swapped ? [] : active.map((_m, i) => ({ type: 'REPLACE_SECONDARY_MISSION', mission_index: i }));
    const d = decideCommand(c, cloneValue(state), [...acts, { type: 'END_COMMAND' }], 2);
    assert.equal(asked, swapped ? 0 : 1, swapped ? 'no stratagem is looked at after the swap' : 'the stratagems are looked at once, before the swap');
    if (swapped) assert.equal(d.type, 'END_COMMAND');
  }
});
