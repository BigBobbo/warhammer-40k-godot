// AI-vs-AI sweep core (AI2): full play-outs of a calc live-table root with the AI4 driver on both seats, counting
// every engine refusal of an AI action, every accepted AI decision whose type the engine did not list in that state
// (legalActions; the human-game runner's "ai-illegal-move" check, limited to types the phase does list), and every game that does not reach game end. Used by
// scripts/ai-refusal-sweep.ts (the full 50-seed table) and test/ai-refusal-sweep.test.ts (the regression net).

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
import { createScenario, legalActions } from './exit/scenario.ts';

type Dict = { [key: string]: unknown };
const here = fileURLToPath(new URL('.', import.meta.url));

export interface SweepOptions {
  root: string;
  seeds: number[];
  profile: 'fixed' | 'faithful';
  swap: boolean;
  /** Directory for state dumps (none written when omitted). */
  out?: string;
  dumpsPerKind?: number;
  /** Per-game progress line. */
  log?: (line: string) => void;
}
/** `kind` 'refused': the engine refused the action; 'off-list': it was accepted but its type was not listed. */
export interface Finding { kind: 'refused' | 'off-list'; seed: number; round: number; phase: string; player: number; type: string; unit: string; error: string; dump?: string }
export interface SweepGame { seed: number; stop: string; at: string; actions: number; error?: string }
export interface SweepResult { root: string; profile: string; swap: boolean; seeds: number[]; games: SweepGame[]; refusals: Finding[]; offList: Finding[] }

/** Grouping key: phase | type | error with numbers blanked. */
export const kindOf = (r: Finding): string => `${r.phase} | ${r.type} | ${r.error.replace(/[-\d.]+/g, '#').slice(0, 140)}`;

export async function runAiSweep(o: SweepOptions): Promise<SweepResult> {
  const { root, profile, swap, out } = o;
  const perKind = o.dumpsPerKind ?? 3;
  if (out !== undefined) mkdirSync(out, { recursive: true });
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

  const refusals: Finding[] = [];
  const offList: Finding[] = [];
  const dumped = new Map<string, number>();
  // Per phase, every action type the engine has listed so far: an AI action is off-list only when its type is one
  // the phase does list (a decision such as SKIP_CHARGE, SELECT_FIGHTER) but not in this state. Sub-actions the
  // phase never lists (STAGE_MODEL_MOVE, SHOOT, ASSIGN_ATTACKS — Godot's list does not either) are not judged.
  const vocab = new Map<string, Set<string>>();
  let seedNow = 0;
  const tag = `${root}-${profile}${swap ? '-swap' : ''}`;

  const scenario: Scenario = {
    ...base,
    drive(env) {
      const dispatch = env.dispatch.bind(env);
      return base.drive!({
        ...env,
        dispatch(action: Action): DispatchResult {
          const st = env.state as Dict;
          const m = (st.meta ?? {}) as Dict;
          let listed: Set<string> | null = null;
          try {
            listed = new Set(legalActions(env.ctx, env.state).map((a) => String(a.type)));
          } catch {
            listed = null; // a phase with no available-actions source: not judged
          }
          const at = { seed: seedNow, round: Number(m.battle_round ?? 0), phase: phaseName(Number(m.phase)) ?? String(m.phase), player: Number(action.player ?? m.active_player ?? 0), type: String(action.type ?? ''), unit: String(action.unit_id ?? action.actor_unit_id ?? '') };
          if (listed !== null) {
            const v = vocab.get(at.phase) ?? new Set<string>();
            for (const t of listed) v.add(t);
            vocab.set(at.phase, v);
          }
          const before = env.state;
          const r = dispatch(action);
          let f: Finding | null = null;
          if (!r.success) {
            const rd = r as unknown as Dict;
            f = { kind: 'refused', ...at, error: String(rd.error ?? rd.failure ?? (rd.errors as unknown[] | undefined)?.join(' | ') ?? 'refused') };
            refusals.push(f);
          } else if (listed !== null && !listed.has(at.type) && vocab.get(at.phase)?.has(at.type) === true) {
            f = { kind: 'off-list', ...at, error: `not listed (listed: ${[...listed].sort().join(',').slice(0, 300)})` };
            offList.push(f);
          }
          if (f !== null && out !== undefined) {
            const k = `${f.kind} ${kindOf(f)}`;
            const n = dumped.get(k) ?? 0;
            if (n < perKind) {
              dumped.set(k, n + 1);
              f.dump = join(out, `${tag}-s${seedNow}-r${f.round}-${f.phase}-${f.type}-${f.kind}-${refusals.length + offList.length}.json.gz`);
              writeFileSync(f.dump, gzipSync(JSON.stringify({ root, profile, swap, seed: seedNow, aiSeed: env.aiSeed(f.player), round: f.round, phase: f.phase, kind: f.kind, aiAction: action, error: f.error, before: { state: f.kind === 'refused' ? env.state : before } })));
            }
          }
          return r;
        },
      });
    },
  };

  const games: SweepGame[] = [];
  for (const seed of o.seeds) {
    seedNow = seed;
    const r = runPlayout(scenario, state as State, null, seed, 0, undefined, { startPhase: true });
    const g: SweepGame = { seed, stop: r.stop, at: `R${r.round} ${phaseName(r.phase) ?? r.phase}`, actions: r.actions, error: r.error?.split('\n')[0].slice(0, 200) };
    games.push(g);
    const nr = refusals.filter((x) => x.seed === seed).length;
    const no = offList.filter((x) => x.seed === seed).length;
    o.log?.(`seed ${seed}: ${g.stop} at ${g.at}, ${g.actions} actions, ${nr} refusal(s), ${no} off-list${g.error ? ` — ${g.error}` : ''}`);
  }
  return { root, profile, swap, seeds: o.seeds, games, refusals, offList };
}

/** Counts per kind (kindOf), for the regression ceilings. */
export function countKinds(fs: Finding[]): Record<string, number> {
  const c: Record<string, number> = {};
  for (const f of fs) c[kindOf(f)] = (c[kindOf(f)] ?? 0) + 1;
  return Object.fromEntries(Object.entries(c).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
}
