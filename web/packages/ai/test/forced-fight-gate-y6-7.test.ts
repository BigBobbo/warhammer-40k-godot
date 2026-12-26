// GODOT DEFECT Y6-7, the AI's gate (AIPlayer._get_fight_phase_selecting_player reads FightPhase._forced_fights_pending_11e,
// copied in driver/gates.ts). cf_g01 --human 2 --active desktop, fixed profile, seq 581: P2 (human) consolidating, its
// Stormboyz B consolidated into Custodian Guard D; P1 (AI) selected Custodian Guard D (the forced fight, 12.08). The
// engine (fixed) then offers that activation (its Overrun PILE_IN, ASSIGN_ATTACKS_UI) and waits for it, but the gate's
// copy still named the consolidating player (P2): the AI idled and the game stalled. Fixed with the engine: the
// running activation's owner acts. Faithful keeps Godot (the gate names the consolidating player).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { cloneValue, type State } from '@w40k/engine/core';
import { engineContextFor, nodeLoadoutContext } from '@w40k/engine/replay';
import { AiDriver } from '../src/driver/loop.ts';
import { fightSelectingPlayer } from '../src/driver/gates.ts';
import { createAiMemory } from '../src/memory.ts';
import { configLayers } from '../src/data.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { setAiSeed } from '../src/rng.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type O = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- dump JSON
const DATA = loadAiData();
const d = JSON.parse(gunzipSync(readFileSync(new URL('fixtures/human-game/cf_g01-w12b-forced-fight-seq581.json.gz', import.meta.url))).toString()) as O;

function seat(y67fixed: boolean): { gate: number; outcome: string; sent: O[] } {
  const state = cloneValue(d.state) as O;
  const fixed = (state.meta.rules_profile.fixed as string[]).filter((x) => x !== 'Y6-7');
  state.meta.rules_profile = { fixed: y67fixed ? [...fixed, 'Y6-7'] : fixed };
  const engine = engineContextFor({ initialState: state as State });
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  setAiSeed(mem, 4002);
  const sent: O[] = [];
  const drv = new AiDriver({ engine, state: state as State, mem, data: DATA, abilityEffects: ABILITY_EFFECTS, loadout: nodeLoadoutContext(), isAi: (p: number) => p === 1, aiSeats: (p: number) => p === 1, onSubmit: (a: O) => void sent.push(a) } as never);
  return { gate: fightSelectingPlayer(engine, state as State), outcome: String(drv.evaluateAndAct()), sent };
}

test('Y6-7 fixed: the forced fighter\'s owner (the AI, P1) acts on its running activation', () => {
  const r = seat(true);
  assert.equal(r.gate, 1);
  assert.equal(r.outcome, 'acted');
  assert.ok(['PILE_IN', 'ASSIGN_ATTACKS', 'BATCH_FIGHT_ACTIONS', 'CONFIRM_AND_RESOLVE_ATTACKS'].includes(String(r.sent[0]?.type)), JSON.stringify(r.sent[0]).slice(0, 200));
  assert.equal(String(r.sent[0]?.unit_id ?? r.sent[0]?.actor_unit_id ?? 'U_CUSTODIAN_GUARD_D'), 'U_CUSTODIAN_GUARD_D');
});

test('Y6-7 faithful: the gate names the consolidating player (P2), as Godot\'s AIPlayer does', () => {
  assert.equal(seat(false).gate, 2);
});
