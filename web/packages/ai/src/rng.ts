// M2 seeded AI-layer RNG (AIDecisionMaker.gd:2295-2345) over the bit-exact
// engine PCG32 (`GodotRng`). The AI noise is its OWN stream (plan §2.3 rule 3),
// held in AiMemory.rng, separate from the per-action dice streams.
//
// How Godot seeds it today (after the oracle fixes, §10 decision 2):
//  - AIBenchmarkRunner (:406, :437) and PlanSimulator (:246) call
//    set_ai_seed(game_seed): a fresh RandomNumberGenerator with `seed = game_seed`
//    (same seed as RulesEngine.set_test_seed and the secondary deck).
//  - Unseeded play calls randomize() (OS clock). There is no clock here: an
//    unseeded generator needs an injected `entropy` source, and throws without one
//    (sims and tests must seed).
//  - AIPlayer no longer draws from it to name a UI node (§10 decision 2a), so
//    the only consumers are the deployment / reinforcement scatter helpers.
//  - suggest_action (:3502-3521) previews from a COPY of the live generator when
//    seeded (same seed and state, never advanced), else from
//    hash("%d|%d|%s" % [phase, player, JSON.stringify(units)]); the live
//    generator is restored afterwards (withSuggestRng).

import { GodotRng, hashString } from '@w40k/engine/rng';
import type { AiMemory } from './memory.ts';

/** Supplies a 64-bit seed where Godot would call randomize(). */
export type Entropy = () => bigint;

function randomized(entropy: Entropy | undefined): GodotRng {
  if (!entropy) throw new Error('AI RNG is unseeded and no entropy source was injected (Godot would call randomize())');
  return new GodotRng(entropy());
}

/** AIDecisionMaker._rng(): the live generator, created randomized on first use. */
export function aiRng(m: AiMemory, entropy?: Entropy): GodotRng {
  if (m.rng.gen === null) m.rng.gen = randomized(entropy);
  return m.rng.gen;
}

/** set_ai_seed(seed): seed >= 0 -> seeded; -1 -> unseeded (randomized). */
export function setAiSeed(m: AiMemory, seed: number | bigint, entropy?: Entropy): void {
  if (seed >= 0) {
    m.rng.gen = new GodotRng(seed);
    m.rng.seeded = true;
  } else {
    m.rng.gen = randomized(entropy);
    m.rng.seeded = false;
  }
}

export function isAiSeeded(m: AiMemory): boolean {
  return m.rng.seeded;
}

/** ai_randf(): float32 in [0, 1] widened to double, like Godot's randf(). */
export function aiRandf(m: AiMemory, entropy?: Entropy): number {
  return aiRng(m, entropy).randf();
}

/** ai_randi(): uint32. */
export function aiRandi(m: AiMemory, entropy?: Entropy): number {
  return aiRng(m, entropy).randi();
}

/** ai_shuffle(arr): Godot's in-place Fisher-Yates with randi_range (not Array.shuffle). */
export function aiShuffle<T>(m: AiMemory, arr: T[], entropy?: Entropy): void {
  const r = aiRng(m, entropy);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = r.randiRange(0, i);
    if (i !== j) {
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
  }
}

/** The board seed of an unseeded suggestion: hash("%d|%d|%s" % [phase, player, unitsJson]). */
export function suggestBoardSeed(phase: number, player: number, unitsGodotJson: string): number {
  return hashString(`${phase}|${player}|${unitsGodotJson}`);
}

/**
 * Run `fn` with the suggestion preview generator installed (suggest_action
 * :3502-3521), then restore the live one. `unitsGodotJson` is Godot's
 * JSON.stringify(snapshot.units) — only read when the live AI is unseeded.
 */
/**
 * The board seed of an unseeded suggestion. Injectable: a TS state cannot tell Godot's float 275.0
 * (every number of a parsed save) from an int 275, so stringifyGodotJson(units) — and the seed —
 * differ from Godot's once the units carry numbers loaded from JSON (see suggestAction). The
 * Godot goldens inject Godot's seed; a seeded AI (the web game's) copies the live generator.
 */
export type BoardSeedFn = (phase: number, player: number, unitsGodotJson: () => string) => number;

export function withSuggestRng<T>(m: AiMemory, phase: number, player: number, unitsGodotJson: () => string, fn: () => T, entropy?: Entropy, boardSeed?: BoardSeedFn): T {
  const liveSeeded = m.rng.seeded;
  // Godot's _rng() creates a randomize()d live generator here when there is none; an unseeded
  // preview never reads it (board seed below), so with no entropy source the live one stays
  // uncreated (null) and is restored as such: no observable difference.
  const live = liveSeeded || entropy !== undefined ? aiRng(m, entropy) : m.rng.gen;
  const preview = new GodotRng(0);
  if (liveSeeded && live !== null) {
    preview.seed = live.seed;
    preview.state = live.state;
  } else {
    preview.seed = boardSeed !== undefined ? boardSeed(phase, player, unitsGodotJson) : suggestBoardSeed(phase, player, unitsGodotJson());
  }
  m.rng.gen = preview;
  try {
    return fn();
  } finally {
    m.rng.gen = live;
    m.rng.seeded = liveSeeded;
  }
}
