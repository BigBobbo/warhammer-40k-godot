// Full engine-mode replay of a recorded AI-vs-AI game with the AI installed on the context, as
// scripts/replay-with-ai.ts (AI4) runs it: installAi (window decisions stay the recorded ones,
// windowDecider: false; the AI answers the in-action questions: when-drawn secondary cards,
// READIED BRAWLERS set-up), the AI seed from the bundle, and Godot's UI loadout stamping with
// the engine's token stamper (lazy stamping of units off a transport, R1). Used by the
// ork-custodes-full-replay-*.test.ts pins.
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { engineContextFor, nodeLoadoutContext, nodeTokenStamper, replay, toReplaySource } from '@w40k/engine/replay';
import type { ReplayReport } from '@w40k/engine/replay';
import { parseGodotJson } from '@w40k/engine/state';
import { installAi } from '../../src/driver/install.ts';
import { configLayers } from '../../src/data.ts';
import { createAiMemory } from '../../src/memory.ts';
import { loadConfigOverrides } from '../../src/params.ts';
import { setAiSeed } from '../../src/rng.ts';
import { ABILITY_EFFECTS, loadAiData } from './setup-oracle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped bundle / state JSON
type Obj = { [k: string]: any };

export const ENGINE_FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'engine', 'test', 'fixtures');

export function bundlesIn(dir: string, re: RegExp): string[] {
  return readdirSync(join(ENGINE_FIXTURES, dir)).filter((f) => f.endsWith('.json.gz') && re.test(f)).sort();
}

const data = loadAiData();

export function fullReplayWithAi(dir: string, file: string): { report: ReplayReport; bundle: Obj } {
  const bundle = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(join(ENGINE_FIXTURES, dir, file))))) as Obj;
  const source = toReplaySource(bundle, file);
  const ctx = engineContextFor(source);
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  setAiSeed(mem, Number(bundle.seed?.ai_seed ?? 0));
  installAi(ctx, { mem, data, abilityEffects: ABILITY_EFFECTS, loadout: nodeLoadoutContext(), windowDecider: false });
  const stamper = nodeTokenStamper();
  const report = replay(source, {
    mode: 'engine',
    ctx,
    beforeAction: (s) => void stamper.beforeAction(s),
    uiEffectsAtHashPoint: (s, st) => void stamper.atHashPoint(s, st),
  });
  return { report, bundle };
}
