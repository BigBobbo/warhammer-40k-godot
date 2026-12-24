// AI-vs-AI refusal / stall sweep (the what-if simulator depends on the AI never stalling): full play-outs of a calc
// live-table root with the AI4 driver on both seats, counting every engine refusal of an AI action and every game
// that does not reach game end (stuck / max actions / error). Each refusal is dumped with the state it was refused
// on (a failed dispatch applies nothing) and the action, like Y1's human-game runner.
//
//   node scripts/ai-refusal-sweep.ts [--root orks-vs-custodes] [--seeds 1-50] [--profile fixed|faithful]
//                                    [--swap] [--out DIR] [--dumps-per-kind 3]
// --profile fixed stamps meta.rules_profile with this build's FIXED_DEFECT_IDS (a new game's profile,
// rulesProfileChange); faithful leaves the root without a profile (every copied Godot defect reproduced).
// --swap flips the seat order: the table's side A plays as P2 and side B as P1 (side A still moves first).
// Output: one line per game, then the refusals grouped by (phase, action type, first error), with dump paths.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { DeploymentZones, TerrainLayouts } from '@w40k/engine/data';
import { FIXED_DEFECT_IDS } from '@w40k/engine/engine';
import { phaseName } from '@w40k/engine/state';
import type { Action, DispatchResult, State } from '@w40k/engine/core';
import { runPlayout } from '@w40k/sim';
import type { Scenario } from '@w40k/sim';
import { engineGeneratedDir } from '@w40k/sim/game-node';
import { calcTableToState } from '../src/calc-table.ts';
import { createScenario } from './exit/scenario.ts';

type Dict = { [key: string]: unknown };
const here = fileURLToPath(new URL('.', import.meta.url));
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const flag = (name: string): boolean => process.argv.includes(`--${name}`);
const root = arg('root', 'orks-vs-custodes');
const seedArg = arg('seeds', '1-50');
const seeds = seedArg.includes('-') ? ((a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i))(...(seedArg.split('-').map(Number) as [number, number])) : seedArg.split(',').map(Number);
const profile = arg('profile', 'fixed') as 'fixed' | 'faithful';
const swap = flag('swap');
const out = arg('out', '/tmp/ai-refusal-sweep');
const perKind = Number(arg('dumps-per-kind', '3'));
mkdirSync(out, { recursive: true });

const gen = (f: string) => JSON.parse(readFileSync(engineGeneratedDir() + f, 'utf8'));
const deps = { zones: new DeploymentZones(gen('zones-deployment.json')), layouts: new TerrainLayouts(gen('terrain-layouts.json')) };
const table = JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(join(here, '..', 'test', 'fixtures', `calc-live-${root}.json.gz`)))));
if (swap) {
  const a = table.sides.A.player;
  table.sides.A.player = table.sides.B.player;
  table.sides.B.player = a;
}
const { state } = calcTableToState(table, deps);
const meta = state.meta as Dict;
if (profile === 'fixed') meta.rules_profile = { fixed: [...FIXED_DEFECT_IDS] };
else delete meta.rules_profile;

const base = await createScenario({ policy: 'ai' });
if (!base.drive) throw new Error('the ai scenario has no driver');

interface Refusal { seed: number; round: number; phase: string; player: number; type: string; unit: string; error: string; dump?: string }
const refusals: Refusal[] = [];
const dumped = new Map<string, number>();
let seedNow = 0;
const kindOf = (r: Refusal): string => `${r.phase} | ${r.type} | ${r.error.replace(/[-\d.]+/g, '#').slice(0, 140)}`;

const scenario: Scenario = {
  ...base,
  drive(env) {
    const dispatch = env.dispatch.bind(env);
    return base.drive!({
      ...env,
      dispatch(action: Action): DispatchResult {
        const r = dispatch(action);
        if (!r.success) {
          const st = env.state as Dict;
          const m = (st.meta ?? {}) as Dict;
          const rd = r as unknown as Dict;
          const err = String(rd.error ?? rd.failure ?? (rd.errors as unknown[] | undefined)?.join(' | ') ?? 'refused');
          const ref: Refusal = { seed: seedNow, round: Number(m.battle_round ?? 0), phase: phaseName(Number(m.phase)) ?? String(m.phase), player: Number(action.player ?? m.active_player ?? 0), type: String(action.type ?? ''), unit: String(action.unit_id ?? action.actor_unit_id ?? ''), error: err };
          const k = kindOf(ref);
          const n = dumped.get(k) ?? 0;
          if (n < perKind) {
            dumped.set(k, n + 1);
            ref.dump = join(out, `${root}-${profile}${swap ? '-swap' : ''}-s${seedNow}-r${ref.round}-${ref.phase}-${ref.type}-${refusals.length}.json.gz`);
            writeFileSync(ref.dump, gzipSync(JSON.stringify({ root, profile, swap, seed: seedNow, aiSeed: env.aiSeed(ref.player), round: ref.round, phase: ref.phase, aiAction: action, error: err, before: { state: env.state } })));
          }
          refusals.push(ref);
        }
        return r;
      },
    });
  },
};

const games: Array<{ seed: number; stop: string; at: string; actions: number; error?: string }> = [];
for (const seed of seeds) {
  seedNow = seed;
  const r = runPlayout(scenario, state as State, null, seed, 0, undefined, { startPhase: true });
  const g = { seed, stop: r.stop, at: `R${r.round} ${phaseName(r.phase) ?? r.phase}`, actions: r.actions, error: r.error?.split('\n')[0].slice(0, 200) };
  games.push(g);
  const mine = refusals.filter((x) => x.seed === seed).length;
  process.stdout.write(`seed ${seed}: ${g.stop} at ${g.at}, ${g.actions} actions, ${mine} refusal(s)${g.error ? ` — ${g.error}` : ''}\n`);
}

const stalls = games.filter((g) => g.stop !== 'game_end');
const kinds = new Map<string, Refusal[]>();
for (const r of refusals) kinds.set(kindOf(r), [...(kinds.get(kindOf(r)) ?? []), r]);
process.stdout.write(`\n${root} profile=${profile}${swap ? ' swap' : ''}: ${games.length} games, ${games.length - stalls.length} to game end, ${stalls.length} stall(s), ${refusals.length} refusal(s) in ${new Set(refusals.map((r) => r.seed)).size} game(s)\n`);
for (const s of stalls) process.stdout.write(`  STALL seed ${s.seed}: ${s.stop} at ${s.at} — ${s.error ?? ''}\n`);
for (const [k, rs] of [...kinds].sort((a, b) => b[1].length - a[1].length)) {
  process.stdout.write(`  ${rs.length}× ${k}\n     seeds ${[...new Set(rs.map((r) => r.seed))].join(',')}; e.g. ${rs[0].unit} P${rs[0].player} R${rs[0].round}: ${rs[0].error.slice(0, 200)}\n     dumps: ${rs.filter((r) => r.dump).map((r) => r.dump).join(' ')}\n`);
}
writeFileSync(join(out, `${root}-${profile}${swap ? '-swap' : ''}-summary.json`), JSON.stringify({ root, profile, swap, seeds, games, refusals }, null, 1));
