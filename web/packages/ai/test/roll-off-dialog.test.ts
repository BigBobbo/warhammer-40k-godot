// A roll-off in a game with a human seat (AIPlayer._ai_suppressed_for_roll_off: the AI stays out of
// it). Godot's human RollOffDialog then dispatches the steps stamped with the AI seat (the roll when
// the AI is active, the AI winner's "deploy second" choice, Main.gd:10703-10708); a web room takes a
// seat's actions only from that seat, so the AI seat's driver sends exactly those. Steps stamped with
// the human stay the human's (the driver idles). Z4's vs-AI deadlock (Orks P2 winning the roll-off).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { AiDriver } from '../src/driver/loop.ts';
import { availableActions } from '../src/driver/available.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state dicts

const source = fromBundle(readBundle('cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz'), 'cf_g01');
const data = loadAiData();

function driverAt(phase: number, active: number, seed: number): { drv: AiDriver; state: Dict; engine: ReturnType<typeof engineContextFor> } {
  const state = cloneValue(source.initialState) as Dict;
  state.meta.phase = phase;
  state.meta.active_player = active;
  state.phase_state = {};
  const engine = engineContextFor({ initialState: state as State, rng: { testModeSeed: seed, counter: 0 } });
  const human = (p: number): boolean => p === 2; // P1 human, P2 the AI seat
  const drv = new AiDriver({ engine, state: state as State, mem: seededAiMemory(data, seed), data, abilityEffects: ABILITY_EFFECTS, loadout: nodeLoadoutContext(), isAi: human, aiSeats: human });
  drv.start();
  return { drv, state, engine };
}

test('deployment roll-off with a human seat: the AI seat rolls when active and, when it wins, deploys second; otherwise idles', () => {
  const seen = { aiWon: 0, humanWon: 0 };
  for (let seed = 1; seed <= 12 && (seen.aiWon === 0 || seen.humanWon === 0); seed++) {
    const { drv, state, engine } = driverAt(Phase.ROLL_OFF, 2, seed);
    assert.equal(drv.evaluateAndAct(), 'acted', 'the AI (active) rolls');
    const winner = Number(state.meta.roll_off_winner ?? state.phase_state?.roll_off?._roll_off_winner ?? 0);
    if (Number(state.meta.phase) !== Phase.ROLL_OFF) continue; // a tie re-rolls or the phase moved on
    if (winner === 2) {
      assert.equal(drv.evaluateAndAct(), 'acted', 'the AI winner chooses');
      assert.equal(state.meta.roll_off_choice, 'second', 'the AI winner deploys second (Attacker), as Godot\'s dialog does');
      assert.equal(Number(state.meta.attacker), 2);
      assert.equal(Number(state.meta.defender), 1, 'P1 (Defender) deploys first');
      seen.aiWon += 1;
    } else if (winner === 1) {
      assert.equal(drv.evaluateAndAct(), 'idle', 'the human winner chooses in their UI');
      assert.ok(availableActions(engine, state as State).every((a) => Number(a.player) === 1), "the choice is the human's");
      seen.humanWon += 1;
    }
  }
  assert.ok(seen.aiWon > 0 && seen.humanWon > 0, JSON.stringify(seen));
});

test('deployment roll-off with the human active: the AI seat does not roll for them', () => {
  const { drv, state } = driverAt(Phase.ROLL_OFF, 1, 1);
  assert.equal(drv.evaluateAndAct(), 'idle');
  assert.equal(Number(state.meta.phase), Phase.ROLL_OFF);
});
