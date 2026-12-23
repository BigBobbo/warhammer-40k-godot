// AiDriver `aiSeats` (per-seat drivers, e.g. networked AI-vs-AI): the roll-off gate
// (AIPlayer: suppressed while any seat of the game is human) asks which seats of the
// GAME are AI, not only the seats this driver plays.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { AiDriver } from '../src/driver/loop.ts';
import { createAiMemory } from '../src/memory.ts';
import { configLayers } from '../src/data.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { setAiSeed } from '../src/rng.ts';
import { AiWindowDecider } from '../src/reactive/window-decider.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';

const ROLL_OFFS = new Set<number>([Phase.ROLL_OFF, Phase.FIRST_TURN_ROLLOFF]);

test('aiSeats: a per-seat driver acts at a roll-off when every seat of the game is AI; with a human seat only the dialog step stamped with its seat', () => {
  const bundle = readBundle('cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz');
  const source = fromBundle(bundle, 'cf_g01');
  const data = loadAiData();
  const loadout = nodeLoadoutContext();
  const mk = (state: State, opts: { isAi?: (p: number) => boolean; aiSeats?: (p: number) => boolean } = {}) => {
    const engine = engineContextFor(source);
    const mem = createAiMemory();
    loadConfigOverrides(mem, configLayers(data));
    setAiSeed(mem, Number(bundle.seed.ai_seed));
    engine.windowDecider = new AiWindowDecider({ mem, data, abilityEffects: ABILITY_EFFECTS, loadout, engine });
    return new AiDriver({ engine, state, mem, data, abilityEffects: ABILITY_EFFECTS, loadout, ...opts });
  };
  // Both seats AI: play until the first roll-off phase.
  const state = cloneValue(source.initialState) as State;
  const full = mk(state);
  full.start();
  for (let i = 0; i < 400 && !ROLL_OFFS.has(Number(state.meta?.phase)); i++) full.step();
  assert.ok(ROLL_OFFS.has(Number(state.meta?.phase)), `no roll-off reached (phase ${state.meta?.phase})`);
  const active = Number(state.meta?.active_player ?? 1);
  const own = (p: number): boolean => p === active;
  // Own seat only, game seats unknown: the gate treats the other seat as human, so the AI stays out
  // of the roll-off (AIPlayer._ai_suppressed_for_roll_off) and only sends the step Godot's human
  // dialog sends for it: the roll, when its seat is the active one (stamped with that seat).
  const solo = cloneValue(state) as State;
  const soloDriver = mk(solo, { isAi: own });
  assert.ok(soloDriver.available().some((a) => String(a.type).startsWith('ROLL_OFF_')), 'the roll is pending');
  assert.equal(soloDriver.evaluateAndAct(), 'acted');
  assert.ok(!soloDriver.available().some((a) => String(a.type).startsWith('ROLL_OFF_')), 'the AI seat rolled');
  // The human seat active: the roll is theirs -> idle.
  assert.equal(mk(cloneValue(state) as State, { isAi: (p) => p !== active }).evaluateAndAct(), 'idle');
  // Own seat + aiSeats = every seat: the driver presses its roll-off.
  assert.notEqual(mk(cloneValue(state) as State, { isAi: own, aiSeats: () => true }).evaluateAndAct(), 'idle');
});

test('aiSeats: during another AI seat\'s consolidation a per-seat driver idles (never acts for the active seat)', async () => {
  const { fightSelectingPlayer } = await import('../src/driver/gates.ts');
  const bundle = readBundle('cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz');
  const source = fromBundle(bundle, 'cf_g01');
  const data = loadAiData();
  const loadout = nodeLoadoutContext();
  const state = cloneValue(source.initialState) as State;
  // FIGHT, P2 active, P1's 11e consolidation step (no sequencer: no forced fights pending).
  state.meta.phase = Phase.FIGHT;
  state.meta.active_player = 2;
  state.phase_state = { ...(state.phase_state ?? {}), fight: { consolidation_step_11e: 1, consolidating_player_11e: 1 } } as never;
  const mk = (own: number, aiSeats?: (p: number) => boolean) => {
    const engine = engineContextFor(source);
    const mem = createAiMemory();
    loadConfigOverrides(mem, configLayers(data));
    return { engine, drv: new AiDriver({ engine, state: cloneValue(state) as State, mem, data, abilityEffects: ABILITY_EFFECTS, loadout, isAi: (p) => p === own, aiSeats }) };
  };
  const p2 = mk(2, () => true);
  assert.equal(fightSelectingPlayer(p2.engine, state), 1);
  assert.equal(p2.drv.evaluateAndAct(), 'idle');
  assert.equal(p2.drv.submitted, 0);
});
