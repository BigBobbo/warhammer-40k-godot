// Seeds and random streams for play-outs (plan §2.3 rule 3, §4 Phase 4.2).
//
// One play-out = one seed. Everything random inside a play-out derives from
// that seed through godotHash, keyed by WHERE in the game the draw happens,
// never by how many draws came before:
//
//   dice     hash([seed, STREAM_DICE, round, player, phase, ordinal, draw])
//            ordinal = the n-th dispatch at (round, active player, phase),
//            ENTRY_ORDINAL for draws made while a phase is being entered;
//            draw = the n-th generator made during that dispatch.
//   policy   hash([seed, STREAM_POLICY, round, player, phase, ordinal])
//            (one generator per decision, for stateless policies)
//   ai       hash([seed, STREAM_AI, player]) (a seat's long-lived AI noise
//            stream: AiMemory.rng via set_ai_seed)
//
// COMMON RANDOM NUMBERS. `branch()` runs every option with the SAME seed set.
// Because dice are keyed by game position, option A and option B draw the
// same dice wherever they reach the same position (round 3, player 2's
// shooting, 2nd action, 1st generator), even when the choice made one of
// them roll more dice earlier. A global draw counter (Godot's test-mode
// scheme, rng/seeds.ts) would shift every later roll as soon as one option
// rolled one die more, and the options would then differ by luck as well as
// by the choice. What the options still do NOT share: positions that only
// one of them reaches, and a policy's own sequential stream (AI noise).
//
// An action that carries payload.rng_seed >= 0 keeps that seed (pinned dice:
// "what if the charge roll is a 9").

import { GodotRng, SeedSource, godotHash } from '@w40k/engine/rng';

export const STREAM_DICE = 1;
export const STREAM_POLICY = 2;
export const STREAM_AI = 3;
export const STREAM_SEEDSET = 4;

/** Ordinal used for draws made while a phase is entered (before any action in it). */
export const ENTRY_ORDINAL = -1;

/** Seeds are non-negative 31-bit ints: JSON-safe, valid GodotRng seeds, and what Godot records as rng_seed. */
export function toSeed(h: number): number {
  return h & 0x7fffffff;
}

/** The n seeds of a seed set: seed_i = hash([base, STREAM_SEEDSET, i]). Same base -> same seeds. */
export function seedSet(base: number, n: number): number[] {
  if (!Number.isInteger(base)) throw new Error(`seedSet: base must be an integer, got ${base}`);
  if (!Number.isInteger(n) || n < 0) throw new Error(`seedSet: n must be a non-negative integer, got ${n}`);
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) out[i] = toSeed(godotHash([base, STREAM_SEEDSET, i]));
  return out;
}

/** Explicit seeds, or a base to derive `n` from. */
export type SeedSpec = readonly number[] | { base: number; n?: number };

/** Resolve a SeedSpec (+ the call's n) to the play-out seed list. */
export function resolveSeeds(spec: SeedSpec | undefined, n: number | undefined): number[] {
  if (spec === undefined) {
    if (n === undefined) throw new Error('seeds or n is required');
    return seedSet(0, n);
  }
  if (Array.isArray(spec)) {
    const list = spec as readonly number[];
    for (const s of list) if (!Number.isInteger(s) || s < 0) throw new Error(`seed ${s} is not a non-negative integer`);
    if (n !== undefined && n !== list.length) {
      if (n > list.length) throw new Error(`n=${n} but only ${list.length} seeds were given`);
      return list.slice(0, n);
    }
    return list.slice();
  }
  const s = spec as { base: number; n?: number };
  const count = n ?? s.n;
  if (count === undefined) throw new Error('seeds.base needs n');
  return seedSet(s.base, count);
}

export type StreamKey = readonly number[];

/**
 * The engine's SeedSource (ctx.seeds) for one play-out: every generator the
 * engine asks for is keyed by the cursor the runner sets before each dispatch
 * (and on each phase transition). Behaves as Godot's test mode otherwise
 * (testMode true: forAction never writes payload.rng_seed).
 */
export class KeyedSeedSource extends SeedSource {
  #base: number;
  #key: number[] = [0, 0, 0, ENTRY_ORDINAL];
  #draw = 0;

  constructor(base: number) {
    super({ testModeSeed: base });
    this.#base = base;
  }

  /** The seed the dice streams derive from. */
  get base(): number {
    return this.#base;
  }

  /**
   * Switch the dice seed (keys unchanged). The runner uses it for an option
   * whose own actions replay a recorded game's dice (Choice.diceSeed), then
   * switches back to the play-out seed.
   */
  setBase(base: number): void {
    this.#base = base;
  }

  /** Position for the next draws: [round, player, phase, ordinal]. Resets the per-position draw count. */
  setCursor(key: StreamKey): void {
    this.#key = key.slice();
    this.#draw = 0;
  }

  get cursor(): StreamKey {
    return this.#key;
  }

  /** Seed the next generator would get, without consuming it. */
  override peekTestSeed(): number {
    if (this.#godot !== null) return godotHash([this.#godot, BigInt(this.counter + 1)]);
    return toSeed(godotHash([this.#base, STREAM_DICE, ...this.#key, this.#draw + 1]));
  }

  #godot: bigint | null = null;

  /**
   * Godot's test-seed scheme (rng/seeds.ts SeedSource test mode: generator
   * seed = hash([testModeSeed, ++counter]), one shared counter) until
   * useKeyed(). With a recorded game's seed and its counter at a point, the
   * next generators are exactly the ones Godot drew there (a Godot recording's
   * "its dice"). `counter` then tracks Godot's counter.
   */
  useGodotScheme(testModeSeed: number | bigint, counter: number): void {
    this.#godot = BigInt(testModeSeed);
    this.counter = counter;
  }

  /** Back to position-keyed dice (the default). */
  useKeyed(): void {
    this.#godot = null;
  }

  get godotScheme(): boolean {
    return this.#godot !== null;
  }

  #nextSeed(): number | bigint {
    this.counter += 1;
    if (this.#godot !== null) return godotHash([this.#godot, BigInt(this.counter)]);
    this.#draw += 1;
    return toSeed(godotHash([this.#base, STREAM_DICE, ...this.#key, this.#draw]));
  }

  override newRng(seed: number | bigint = -1): GodotRng {
    if (BigInt(seed) >= 0n) return new GodotRng(seed);
    return new GodotRng(this.#nextSeed());
  }

  override forAction(action: { payload?: unknown; [k: string]: unknown }): GodotRng {
    const payload = action.payload;
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      const s = (payload as Record<string, unknown>).rng_seed;
      if (s !== undefined && s !== null && Number(s) >= 0) return new GodotRng(BigInt(Math.trunc(Number(s))));
    }
    return this.newRng();
  }

  override make(): GodotRng {
    return this.newRng();
  }
}

/** A stateless policy's generator for one decision at `key`. */
export function policyRng(seed: number, key: StreamKey): GodotRng {
  return new GodotRng(toSeed(godotHash([seed, STREAM_POLICY, ...key])));
}

/** A seat's long-lived AI noise seed for one play-out (feed to @w40k/ai setAiSeed). */
export function aiSeed(seed: number, player: number): number {
  return toSeed(godotHash([seed, STREAM_AI, player]));
}
