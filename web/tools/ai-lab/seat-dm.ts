// AB-SEAT on the Node runner (--bench-p1-ai / --bench-p2-ai): a seat plays with a decision
// maker VERSION, a copy of web/packages/ai/src taken from a git ref (tools/ai_lab/ai_versions.py
// extract writes it to web/tools/ai-lab/ai_versions/<name>/src; gitignored).
//
// Godot (AIPlayer.set_seat_decision_maker): the copy of AIDecisionMaker.gd has no class_name,
// so it keeps its own static caches, profile and RNG; AIBenchmarkRunner resets its caches and
// seeds it with the game seed. Only the per-player entry points route through it
// (@w40k/ai/driver/decision-maker); rules, phases, dice and the driver are the current build.
//
// Here the copy's modules are loaded with require() (Node type-strips the .ts files), so they
// are separate module instances with their own module-level caches; the seat gets its own
// AiMemory from the copy (createAiMemory, the config layers, setAiSeed(seed)) and its own
// AiContext (the copy's createAiContext) over the same state, engine and ports. The copy's
// bare imports (@w40k/engine/...) resolve to the current engine, as the Godot copy calls the
// current RulesEngine.

import { createRequire } from 'node:module';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { AiData } from '@w40k/ai/data';
import type { SeatDecisionMaker } from '@w40k/ai/driver/decision-maker';

const req = createRequire(import.meta.url);

type Fn = (...args: never[]) => unknown;

/** The copy's src/ directory: DIR/src, or DIR itself when it holds decide.ts. */
export function seatSrcDir(dir: string): string {
  if (existsSync(join(dir, 'src', 'decide.ts'))) return join(dir, 'src');
  if (existsSync(join(dir, 'decide.ts'))) return dir;
  return '';
}

/**
 * Load a seat decision maker from a copy of web/packages/ai (DIR or DIR/src). Returns the
 * reason as a string when the copy cannot be loaded (AIBenchmarkRunner: "AI version for P%d
 * could not be loaded").
 */
export function loadSeatDecisionMaker(dir: string, data: AiData, seed: number): SeatDecisionMaker | string {
  if (dir === '' || !existsSync(dir) || !statSync(dir).isDirectory()) return 'not a directory';
  const src = seatSrcDir(dir);
  if (src === '') return 'no decide.ts in it (or in its src/)';
  const mods: Record<string, Record<string, unknown>> = {};
  const fn = (file: string, name: string): Fn => {
    mods[file] ??= req(join(src, file)) as Record<string, unknown>;
    const f = mods[file][name];
    if (typeof f !== 'function') throw new Error(`${file} has no ${name}()`);
    return f as Fn;
  };
  try {
    const ev = (name: string) => fn('reactive/evaluators.ts', name);
    const createAiMemory = fn('memory.ts', 'createAiMemory') as () => unknown;
    const loadConfigOverrides = fn('params.ts', 'loadConfigOverrides') as (mem: unknown, layers: unknown) => void;
    const configLayers = fn('data.ts', 'configLayers') as (d: AiData) => unknown;
    const setAiSeed = fn('rng.ts', 'setAiSeed') as (mem: unknown, seed: number) => void;
    const createAiContext = fn('context.ts', 'createAiContext') as SeatDecisionMaker['context'];
    // A fresh memory = reset_caches(); the config layers as the current decision maker loads
    // them (bench.ts); set_ai_seed(seed) when the game is seeded (AIBenchmarkRunner._kick_off).
    const mem = createAiMemory();
    loadConfigOverrides(mem, configLayers(data));
    if (seed >= 0) setAiSeed(mem, seed);
    return {
      label: src,
      context: (opts) => createAiContext({ ...opts, mem: mem as never }),
      decide: fn('decide.ts', 'decide') as SeatDecisionMaker['decide'],
      decideWindowStratagem: fn('reactive/window.ts', 'decideWindowStratagem') as SeatDecisionMaker['decideWindowStratagem'],
      evaluateReactiveStratagem: ev('evaluateReactiveStratagem') as SeatDecisionMaker['evaluateReactiveStratagem'],
      evaluateFireOverwatch: ev('evaluateFireOverwatch') as SeatDecisionMaker['evaluateFireOverwatch'],
      evaluateRapidIngress: ev('evaluateRapidIngress') as SeatDecisionMaker['evaluateRapidIngress'],
      evaluateCounterOffensive: ev('evaluateCounterOffensive') as SeatDecisionMaker['evaluateCounterOffensive'],
      evaluateEpicChallenge: ev('evaluateEpicChallenge') as SeatDecisionMaker['evaluateEpicChallenge'],
      evaluateCommandRerollCharge: ev('evaluateCommandRerollCharge') as SeatDecisionMaker['evaluateCommandRerollCharge'],
      evaluateCommandRerollAdvance: ev('evaluateCommandRerollAdvance') as SeatDecisionMaker['evaluateCommandRerollAdvance'],
      evaluateCommandRerollBattleshock: ev('evaluateCommandRerollBattleshock') as SeatDecisionMaker['evaluateCommandRerollBattleshock'],
      clearMovementIntent: fn('eval/turn-plan.ts', 'clearMovementIntent') as SeatDecisionMaker['clearMovementIntent'],
    };
  } catch (e) {
    return (e as Error).message;
  }
}
