// AI-vs-AI benchmark runner (AI4, plan §4 Phase 4.1 target: >= 1 full game per
// second per core). Plays each bundle's game with the TS AI driver from Godot's
// initial state (the same set-up as scripts/ai-replay.ts, no oracle checks),
// N times per bundle, single-threaded (= one core), and reports wall time,
// actions/s and games/s. A game that stops early (an unported phase or rule)
// is reported with where it stopped; games/s counts COMPLETE games only.
// Exactness without per-action hashing: after the timed region each game's
// final state hash is compared with the bundle's (Godot's) final_state_hash.
//   node scripts/bench-games.ts [--repeat=N] [--snapshot=view|clone|check] [--json] [FILE ...]
import { performance } from 'node:perf_hooks';
import { basename } from 'node:path';
import { cloneValue } from '@w40k/engine/core';
import { applyTokenLoadoutStamping, engineContextFor, fromBundle, nodeLoadoutContext, stateHash } from '@w40k/engine/replay';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { aiDataFrom, configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { setAiSeed } from '../src/rng.ts';
import { AiDriver } from '../src/driver/loop.ts';
import type { SnapshotMode } from '../src/driver/snapshot.ts';
import { AiWindowDecider } from '../src/reactive/window-decider.ts';
import { bundlePaths, engineData, loadBundle } from './ai-replay.ts';

const here = dirname(fileURLToPath(import.meta.url));
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- generated JSON
const readJson = (p: string): any => JSON.parse(readFileSync(p, 'utf8'));

interface Run { label: string; ms: number; actions: number; complete: boolean; stop: string; round: number; finalHashMatch: boolean | null }

const args = process.argv.slice(2);
const repeat = Number((args.find((a) => a.startsWith('--repeat=')) ?? '--repeat=1').split('=')[1]);
const json = args.includes('--json');
const snapArg = args.find((a) => a.startsWith('--snapshot='));
const snapshotMode = snapArg === undefined ? undefined : (snapArg.slice('--snapshot='.length) as SnapshotMode);
const files = bundlePaths(args.filter((a) => !a.startsWith('--')));
const data = aiDataFrom(readJson(join(here, '..', 'src', 'data', 'generated', 'ai-data.json')));
const tables = engineData();
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- generated JSON
const abilityEffects = (tables.abilityTables as any).ABILITY_EFFECTS;
const loadout = nodeLoadoutContext();

const runs: Run[] = [];
for (const f of files) {
  const bundle = loadBundle(f);
  const source = fromBundle(bundle, basename(f));
  for (let i = 0; i < repeat; i++) {
    const engine = engineContextFor(source, { data: tables as never });
    const state = cloneValue(source.initialState);
    const mem = createAiMemory();
    loadConfigOverrides(mem, configLayers(data));
    setAiSeed(mem, Number(bundle.seed.ai_seed));
    engine.windowDecider = new AiWindowDecider({ mem, data, abilityEffects, loadout, engine });
    const drv = new AiDriver({ engine, state, mem, data, abilityEffects, loadout, snapshotMode, beforeSubmit: (s) => void applyTokenLoadoutStamping(s) });
    const t0 = performance.now();
    let stop = '';
    let complete = false;
    try {
      drv.start();
      const r = drv.runGame();
      complete = r.stopped === 'game_over';
      stop = r.stopped;
    } catch (e) {
      stop = `${(e as Error).name}: ${(e as Error).message}`;
    }
    const ms = performance.now() - t0;
    const finalHashMatch = complete && bundle.final_state_hash !== undefined ? stateHash(state) === Number(bundle.final_state_hash) : null;
    runs.push({ label: basename(f), ms, actions: drv.accepted, complete, stop, round: Number(state.meta?.battle_round ?? 0), finalHashMatch });
  }
}

const total = runs.reduce((s, r) => s + r.ms, 0);
const done = runs.filter((r) => r.complete);
const doneMs = done.reduce((s, r) => s + r.ms, 0);
const actions = runs.reduce((s, r) => s + r.actions, 0);
const summary = {
  games: runs.length,
  complete: done.length,
  total_ms: Math.round(total),
  actions_per_s: Math.round((actions / total) * 1000),
  full_games_per_s_per_core: done.length > 0 ? +(done.length / (doneMs / 1000)).toFixed(3) : null,
  final_hash_match: runs.filter((r) => r.finalHashMatch === true).length,
  target: '>= 1 full game/s/core',
};
if (json) console.log(JSON.stringify({ summary, runs }, null, 2));
else {
  for (const r of runs) console.log(`${r.label}: ${r.ms.toFixed(0)} ms, ${r.actions} actions, round ${r.round}, ${r.complete ? `COMPLETE${r.finalHashMatch === null ? '' : r.finalHashMatch ? ', final hash MATCH' : ', final hash DIFFERS'}` : `stopped: ${r.stop.slice(0, 200)}`}`);
  console.log(JSON.stringify(summary));
}
