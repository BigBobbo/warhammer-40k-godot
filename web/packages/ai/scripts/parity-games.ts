// Parity of TS AI games against Godot's (AI1, statistical parity plan: PARITY-PLAN.md §3).
// For each replay bundle (one Godot AI-vs-AI game: initial state, seeds, actions, final
// state), plays the game with the TS AI from Godot's initial state and seeds (as
// scripts/bench-games.ts does) and compares the outcome with Godot's recorded game:
// final state hash, VP per player, winner, rounds, accepted actions by type, stratagem
// window decisions (offered / used). On a hash mismatch it reports the first action where
// the two games' action sequences differ (type + actor), the place to start a root cause.
// Godot leaves phase-completing actions out of a bundle, so action counts by type are
// informational; on a hash mismatch the game is rerun hashing the state after every TS
// action, and the first divergence is located against the bundle's per-action hashes.
//   node scripts/parity-games.ts [--json=OUT] [FILE ...]   (no FILE: the recorded bundles, as bench-games.ts)
import { basename } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloneValue } from '@w40k/engine/core';
import { applyTokenLoadoutStamping, engineContextFor, fromBundle, nodeLoadoutContext, stateHash } from '@w40k/engine/replay';
import { aiDataFrom, configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { setAiSeed } from '../src/rng.ts';
import { AiDriver } from '../src/driver/loop.ts';
import { AiWindowDecider } from '../src/reactive/window-decider.ts';
import { bundlePaths, engineData, loadBundle } from './ai-replay.ts';

const here = dirname(fileURLToPath(import.meta.url));
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- generated JSON
type Any = any;
const readJson = (p: string): Any => JSON.parse(readFileSync(p, 'utf8'));

export interface Outcome {
  vp: [number, number];
  primary: [number, number];
  secondary: [number, number];
  winner: 0 | 1 | 2;
  rounds: number;
  actions: number;
  byType: { [type: string]: number };
  windowsOffered: number;
  windowsUsed: number;
}

export interface GameParity {
  label: string;
  complete: boolean;
  stop: string;
  hashMatch: boolean | null;
  godot: Outcome;
  ts: Outcome | null;
  /** First index where the accepted-action sequences differ (type + actor), when they do. */
  firstDivergence: { index: number; godot: string; ts: string } | null;
  ms: number;
}

const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v ?? 0));

function outcomeOf(state: Any, actions: Any[], windows: Any[]): Outcome {
  const p = (k: string, f: string): number => num(state?.players?.[k]?.[f]);
  const vp: [number, number] = [p('1', 'vp'), p('2', 'vp')];
  const byType: { [type: string]: number } = {};
  for (const a of actions) byType[String(a.type)] = (byType[String(a.type)] ?? 0) + 1;
  return {
    vp,
    primary: [p('1', 'primary_vp'), p('2', 'primary_vp')],
    secondary: [p('1', 'secondary_vp'), p('2', 'secondary_vp')],
    winner: vp[0] > vp[1] ? 1 : vp[1] > vp[0] ? 2 : 0,
    rounds: num(state?.meta?.battle_round),
    actions: actions.length,
    byType,
    windowsOffered: windows.length,
    windowsUsed: windows.filter((w) => w?.decision?.use === true).length,
  };
}

const sig = (a: Any): string => `${String(a?.type)}:${String(a?.actor_unit_id ?? a?.unit_id ?? '')}`;

export function parityGame(file: string, opts: { hashes?: boolean } = {}): GameParity {
  const data = aiDataFrom(readJson(join(here, '..', 'src', 'data', 'generated', 'ai-data.json')));
  const tables = engineData();
  const abilityEffects = (tables.abilityTables as Any).ABILITY_EFFECTS;
  const loadout = nodeLoadoutContext();
  const bundle = loadBundle(file);
  const source = fromBundle(bundle, basename(file));
  const godotActions = (bundle.actions as Any[]).map((r) => r.action);
  const godot = outcomeOf(bundle.final_snapshot, godotActions, bundle.ai_window_decisions ?? []);

  const engine = engineContextFor(source, { data: tables as never });
  const state = cloneValue(source.initialState);
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  setAiSeed(mem, Number(bundle.seed.ai_seed));
  const windows: Any[] = [];
  engine.windowDecider = new AiWindowDecider({ mem, data, abilityEffects, loadout, engine, onDecision: (d: Any) => windows.push(d) } as Any);
  const tsActions: Any[] = [];
  const tsHashes: number[] = [];
  const drv = new AiDriver({ engine, state, mem, data, abilityEffects, loadout,
    beforeSubmit: (s) => void applyTokenLoadoutStamping(s),
    onSubmit: (a, res) => {
      if (!res.success) return;
      tsActions.push(a);
      if (opts.hashes) tsHashes.push(stateHash(state));
    } });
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
  const hashMatch = complete && bundle.final_state_hash !== undefined ? stateHash(state) === Number(bundle.final_state_hash) : null;
  const ts = outcomeOf(state, tsActions, windows);
  let firstDivergence: GameParity['firstDivergence'] = null;
  if (hashMatch !== true && !opts.hashes) return { ...parityGame(file, { hashes: true }), ms };
  if (hashMatch !== true) {
    // Godot's state_hash_after is taken at action_taken (before a phase-completion cascade):
    // walk Godot's recorded actions in order through the TS hash sequence; the divergence is
    // the first of two consecutive Godot hashes that never occur.
    const rec = bundle.actions as Any[];
    let j = 0;
    for (let i = 0; i < rec.length; i++) {
      const h = Number(rec[i].state_hash_after);
      const at = tsHashes.indexOf(h, j);
      if (at >= 0) {
        j = at + 1;
        continue;
      }
      const next = i + 1 < rec.length ? tsHashes.indexOf(Number(rec[i + 1].state_hash_after), j) : -1;
      if (next >= 0) continue;
      const g = rec[i];
      firstDivergence = { index: i, godot: `${sig(g.action)} (round ${g.battle_round}, phase ${g.phase}, player ${g.active_player})`, ts: tsActions[j] === undefined ? '(end)' : sig(tsActions[j]) };
      break;
    }
  }
  return { label: basename(file), complete, stop, hashMatch, godot, ts, firstDivergence, ms };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const jsonOut = args.find((a) => a.startsWith('--json='))?.slice('--json='.length);
  const out: GameParity[] = [];
  for (const f of bundlePaths(args.filter((a) => !a.startsWith('--')))) {
    const g = parityGame(f);
    out.push(g);
    const d = g.firstDivergence === null ? '' : ` first divergence at action ${g.firstDivergence.index}: godot ${g.firstDivergence.godot} vs ts ${g.firstDivergence.ts}`;
    console.log(`${g.label}: ${g.complete ? 'COMPLETE' : `stopped (${g.stop.slice(0, 160)})`} hash ${g.hashMatch === null ? '-' : g.hashMatch ? 'MATCH' : 'DIFFERS'} | VP godot ${g.godot.vp.join('-')} ts ${g.ts?.vp.join('-')} | actions ${g.godot.actions}/${g.ts?.actions} | windows used ${g.godot.windowsUsed}/${g.ts?.windowsUsed}${d} | ${g.ms.toFixed(0)} ms`);
  }
  if (jsonOut !== undefined) writeFileSync(jsonOut, JSON.stringify(out, null, 1) + '\n');
}
