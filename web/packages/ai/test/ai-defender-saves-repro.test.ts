// Y1's room repro (fixtures/y1-g70-ai-defender-saves-stall-seq34.json.gz, from .llm/repros on
// claude/w40k-y1-missions-scoring): g70, Custodes human P2 vs Orks AI P1, R1 shooting. P2's staged
// shot (#32 RESOLVE_WEAPON_SEQUENCE, #33 CONTINUE_TO_WOUNDS, #34 CONTINUE_TO_SAVES) leaves a save
// batch for P1's Big Mek Beta; the room's open decision is `saves` for P1. The AI seat's driver
// used to idle there forever. It now rolls the saves (ALLOCATE_SAVES, computer allocation, as
// Godot's save overlay in its auto mode for an AI defender) and the attack resolves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { cloneValue, dispatch, type Action, type State } from '@w40k/engine/core';
import { engineContextFor, nodeLoadoutContext, type ReplaySource } from '@w40k/engine/replay';
import { AiDriver } from '../src/driver/loop.ts';
import { lockstepContext, seededAiMemory, syncHash, type SeatEnv } from '../src/seat/index.ts';
import type { RngShare } from '../src/seat/protocol.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts

const REPRO = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/y1-g70-ai-defender-saves-stall-seq34.json.gz', import.meta.url))).toString('utf8')) as Dict;
const data = loadAiData();
const loadout = nodeLoadoutContext();

const env: SeatEnv = {
  ctxFor: (state: State, rng: RngShare | null) =>
    engineContextFor({ initialState: state, rng: rng === null || rng.testModeSeed === null ? undefined : { testModeSeed: BigInt(rng.testModeSeed), counter: rng.counter } } as unknown as ReplaySource),
  aiData: data,
  abilityEffects: ABILITY_EFFECTS,
  loadout,
};

test('g70 seq 34: the AI defender rolls the saves of the human\'s staged shot and the attack resolves', () => {
  const human = Number(REPRO.human);
  const ai = human === 1 ? 2 : 1;
  const state = cloneValue(REPRO.before.state) as State & Dict;
  // the room's sync hashes (seat syncHash: the loadout memo fields left out)
  assert.equal(syncHash(state), `${String(REPRO.before.hashes.state)}:${String(REPRO.before.hashes.extended)}`, 'the room state after #31');
  // the room's context (Y1: lockstepContext(..., humanSeats [human]), in-action seed REPRO.inActionSeed)
  const ctx = lockstepContext(env, state, REPRO.before.rng as RngShare, (p) => p !== human, Number(REPRO.inActionSeed));
  for (const r of REPRO.results as Dict[]) {
    const res = dispatch(ctx, state, cloneValue(r.action) as Action);
    assert.ok(res.success, `#${String(r.seq)} ${String(r.action.type)}: ${String(res.error ?? '')}`);
  }
  const pending = (): number => ((state.phase_state as Dict).shooting?.pending_save_data ?? []).length;
  assert.ok(pending() > 0, 'after #34 a save batch waits for the AI defender');
  assert.equal(Number(state.meta.active_player), human);

  const submitted: Array<{ type: string; success: boolean; error?: string }> = [];
  const drv = new AiDriver({ engine: ctx, state, mem: seededAiMemory(data, Number(REPRO.aiSeed)), data, abilityEffects: ABILITY_EFFECTS, loadout,
    isAi: (p) => p === ai, aiSeats: (p) => p !== human, installDecider: false,
    onSubmit: (a, r) => submitted.push({ type: String(a.type), success: r.success, error: r.error }) });
  for (let i = 0; i < 10 && pending() > 0; i++) drv.step();
  assert.equal(pending(), 0, `the saves were rolled (${JSON.stringify(submitted)})`);
  assert.deepEqual(submitted.map((s) => [s.type, s.success]), [['ALLOCATE_SAVES', true]]);
  // the human's turn goes on: nothing else for the AI to do in it
  for (let i = 0; i < 5; i++) drv.step();
  assert.equal(submitted.length, 1);
});
