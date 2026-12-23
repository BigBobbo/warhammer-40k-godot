// AiDriverOptions.onStepBoundary (SIM lever 1, the what-if fork): runGame stops at a clean
// step boundary on request, with the state and the AI memory untouched; [state, mem] copied
// together and resumed with a fresh driver play the same game as an unbroken run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, nodeLoadoutContext, stateHash } from '@w40k/engine/replay';
import { AiDriver, type DriverOptions } from '../src/driver/loop.ts';
import { AiWindowDecider } from '../src/reactive/window-decider.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import type { AiMemory } from '../src/memory.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';

const bundle = readBundle('cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz');
const source = fromBundle(bundle, 'cf_g01');
const data = loadAiData();
const loadout = nodeLoadoutContext();
const SEED = Number(bundle.seed.ai_seed);
const MAX = 700;

/** A driver over `state` / `mem` on `engine` (window decider + in-action decider over that memory). */
function driver(engine: ReturnType<typeof engineContextFor>, state: State, mem: AiMemory, extra: Pick<DriverOptions, 'onStepBoundary' | 'maxSteps'> = {}): AiDriver {
  engine.windowDecider = new AiWindowDecider({ mem, data, abilityEffects: ABILITY_EFFECTS, loadout, engine });
  engine.decider = null as never;
  delete (engine.services as { AIDecisionMaker?: unknown }).AIDecisionMaker;
  return new AiDriver({ engine, state, mem, data, abilityEffects: ABILITY_EFFECTS, loadout, ...extra });
}

test('onStepBoundary: stop at a clean boundary, copy [state, mem] together, resume = the unbroken game', () => {
  // unbroken
  const eA = engineContextFor(source);
  const sA = cloneValue(source.initialState) as State;
  const dA = driver(eA, sA, seededAiMemory(data, SEED), { maxSteps: MAX });
  dA.start();
  const rA = dA.runGame();

  // stopped at step 150, forked, resumed
  const eB = engineContextFor(source);
  const sB = cloneValue(source.initialState) as State;
  const calls: number[] = [];
  const dB = driver(eB, sB, seededAiMemory(data, SEED), {
    maxSteps: MAX,
    onStepBoundary: ({ steps }) => {
      calls.push(steps);
      return steps >= 150 ? 'stop' : undefined;
    },
  });
  dB.start();
  const rB = dB.runGame();
  assert.equal(rB.stopped, 'boundary');
  assert.ok(rB.steps >= 150 && rB.steps === calls[calls.length - 1], 'stopped at the first clean boundary from step 150');
  assert.equal(dB.deferred.length, 0, 'a clean boundary');
  // called before steps, in order; skipped while call_deferred work is pending
  assert.ok(calls.every((s, i) => i === 0 || s > calls[i - 1]), 'in order');
  assert.ok(calls.length > 100 && calls.length <= rB.steps + 1);
  const [sF, mF] = cloneValue([sB, dB.mem]) as [State, AiMemory];
  const before = stateHash(sB);
  const dF = driver(eB, sF, mF, { maxSteps: MAX - rB.steps });
  const rF = dF.runGame();
  assert.equal(stateHash(sB), before, 'the forked run does not touch the original');
  assert.equal(stateHash(sF), stateHash(sA), 'the resumed game ends where the unbroken one does');
  assert.equal(rB.steps + rF.steps, rA.steps);
  assert.equal(rB.submitted + rF.submitted, rA.submitted);
  assert.equal(rB.accepted + rF.accepted, rA.accepted);
});

test('onStepBoundary absent or never stopping: runGame unchanged', () => {
  const run = (hook: boolean) => {
    const e = engineContextFor(source);
    const s = cloneValue(source.initialState) as State;
    const d = driver(e, s, seededAiMemory(data, SEED), { maxSteps: 200, ...(hook ? { onStepBoundary: () => undefined } : {}) });
    d.start();
    const r = d.runGame();
    return { r, h: stateHash(s) };
  };
  assert.deepEqual(run(true), run(false));
});
