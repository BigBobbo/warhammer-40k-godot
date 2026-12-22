// The AI seat environment in a browser (main thread and worker alike): the
// engine's generated tables and the AI data fetched as JSON, the browser-safe
// engine context (C1's @w40k/engine/engine-context), token loadout stamping as
// the peer-local effect.
import { ENGINE_DATA_FILES, createEngineContext, engineDataFromJson, stampTokenLoadouts } from '@w40k/engine/engine-context';
import type { State } from '@w40k/engine/core';
import { aiDataFrom } from '../../src/data.ts';
import type { RngShare, SeatEnv } from '../../src/seat/index.ts';

export async function browserSeatEnv(): Promise<SeatEnv> {
  const files = await Promise.all(ENGINE_DATA_FILES.map(async (f) => [f, await (await fetch(new URL(`../../../engine/src/data/generated/${f}`, import.meta.url))).json()] as const));
  const tables = engineDataFromJson(Object.fromEntries(files) as never);
  const aiData = aiDataFrom(await (await fetch(new URL('../../src/data/generated/ai-data.json', import.meta.url))).json());
  return {
    ctxFor: (state: State, rng: RngShare | null) =>
      createEngineContext(tables, { initialState: state, rng: rng === null || rng.testModeSeed === null ? undefined : { testModeSeed: BigInt(rng.testModeSeed), counter: rng.counter } } as never),
    aiData,
    abilityEffects: (tables.abilityTables as unknown as { ABILITY_EFFECTS: never }).ABILITY_EFFECTS,
    loadout: tables.loadout,
    beforeAction: (s) => void stampTokenLoadouts(s as never, tables.loadout),
  };
}
