// Engine-mode full replay of recorded games with the AI installed (AI4), for games whose
// Godot run had AI seats: the engine CLI (engine/src/replay/cli.ts) has no AI, so a
// when-drawn card the AI answered (AIPlayer._on_secondary_requires_interaction: Beacon,
// A Tempting Target, Marked for Death) stops it as an unported rule naming AI4. Here
// ctx.decider is the AiDecider (installAi; window decisions stay the recorded ones, as in
// the segment oracle), so the replay goes on with the AI's answer and the hash points check it.
//   node scripts/replay-with-ai.ts [--json] [--max-actions=N] FILE...
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { gunzipSync } from 'node:zlib';
import * as R from '@w40k/engine/replay';
import { applyTokenLoadoutStamping, engineContextFor, formatReport, nodeLoadoutContext, replay, toReplaySource } from '@w40k/engine/replay';
import { parseGodotJson } from '@w40k/engine/state';
import { installAi } from '../src/driver/install.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { setAiSeed } from '../src/rng.ts';
import { ABILITY_EFFECTS, loadAiData } from '../test/support/setup-oracle.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- bundles are untyped JSON

const args = process.argv.slice(2);
const json = args.includes('--json');
const maxArg = args.find((a) => a.startsWith('--max-actions='));
const maxActions = maxArg === undefined ? undefined : Number(maxArg.slice('--max-actions='.length));
const files = args.filter((a) => !a.startsWith('--'));
const data = loadAiData();
const loadout = nodeLoadoutContext();
const reports: Dict[] = [];
for (const f of files) {
  const raw = readFileSync(f);
  const bundle = parseGodotJson(new TextDecoder().decode(f.endsWith('.gz') ? gunzipSync(raw) : raw)) as Dict;
  const source = toReplaySource(bundle, basename(f));
  const ctx = engineContextFor(source);
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  setAiSeed(mem, Number(bundle.seed?.ai_seed ?? 0));
  installAi(ctx, { mem, data, abilityEffects: ABILITY_EFFECTS, loadout, windowDecider: false });
  // Godot's UI writes into hashed state, as the engine CLI: R1's nodeTokenStamper (lazy stamping of
  // units off a transport) where the engine has it, else the per-action loadout stamping.
  const make = (R as Dict).nodeTokenStamper as (() => { beforeAction(s: Dict): unknown; atHashPoint(s: Dict, st: unknown): unknown }) | undefined;
  const stamper = make?.();
  const opts: Dict = { mode: 'engine', ctx, maxActions, beforeAction: (s: Dict) => void (stamper ? stamper.beforeAction(s) : applyTokenLoadoutStamping(s as never)) };
  if (stamper) opts.uiEffectsAtHashPoint = (s: Dict, st: unknown) => void stamper.atHashPoint(s, st);
  const r = replay(source, opts as never);
  reports.push(r as unknown as Dict);
  if (!json) console.log(formatReport(r));
}
if (json) console.log(JSON.stringify(reports, null, 1));
