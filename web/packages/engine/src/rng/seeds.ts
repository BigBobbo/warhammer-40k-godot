// Where dice seeds come from — a port of Godot's two RNG factories
// (RulesEngine.rng_for_action / RulesEngine.make_rng, 40k/autoloads/RulesEngine.gd ~550-635).
//
// Decision (2026-12-21, .llm/web-migration-plan.md §2.3 rule 3): until Phase 2
// turns phase-transition rolls into actions, the web engine copies Godot's
// scheme EXACTLY so recorded Godot games replay with the same dice:
//   * an action with payload.rng_seed >= 0 uses that seed;
//   * in "test mode" (Godot's set_test_seed, used by every AI benchmark game)
//     every generator — action or not — gets seed hash([testModeSeed, ++counter])
//     from ONE shared counter, and no seed is written into the payload;
//   * otherwise a fresh seed is drawn, and for actions it is recorded into
//     payload.rng_seed so the log can reproduce the rolls.
// The counter is game state: save it with the game (snapshot()) or replays drift.
// Phase 2 moves both engines to per-action seeds only.

import { GodotRng } from './pcg32.ts';
import { godotHash } from './godot-hash.ts';
import type { DiceRng } from '../rules/dice.ts';

export type SeedSourceOptions = {
  /** Godot RulesEngine.set_test_seed(seed); null/undefined/negative = off. */
  testModeSeed?: number | bigint | null;
  /** RNGService._test_seed_counter (how many test-mode generators were made so far). */
  counter?: number;
  /** Fresh non-negative seed when not in test mode (Godot: randi() & 0x7FFFFFFF). Inject; the engine never reads a clock or Math.random itself. */
  freshSeed?: () => number;
  /** Godot make_rng's networked path (NetworkManager.get_next_rng_seed); return < 0 when not networked. */
  networkSeed?: () => number;
};

type ActionLike = { payload?: unknown; [k: string]: unknown };

export class SeedSource {
  testModeSeed: bigint | null;
  counter: number;
  private freshSeed?: () => number;
  private networkSeed?: () => number;

  constructor(opts: SeedSourceOptions = {}) {
    const t = opts.testModeSeed;
    this.testModeSeed = t === null || t === undefined || BigInt(t) < 0n ? null : BigInt(t);
    this.counter = opts.counter ?? 0;
    this.freshSeed = opts.freshSeed;
    this.networkSeed = opts.networkSeed;
  }

  get testMode(): boolean { return this.testModeSeed !== null; }

  /** Seed the next test-mode generator would get, without consuming it. */
  peekTestSeed(): number {
    if (this.testModeSeed === null) throw new Error('SeedSource: not in test mode');
    return godotHash([this.testModeSeed, BigInt(this.counter + 1)]);
  }

  /** RNGService.new(seed): explicit seed >= 0 wins, else the test-mode counter, else a fresh seed. */
  newRng(seed: number | bigint = -1): GodotRng {
    if (BigInt(seed) >= 0n) return new GodotRng(seed);
    if (this.testModeSeed !== null) {
      this.counter += 1;
      return new GodotRng(godotHash([this.testModeSeed, BigInt(this.counter)]));
    }
    return new GodotRng(this.fresh());
  }

  /** RulesEngine.rng_for_action(action). May write action.payload.rng_seed (not in test mode, like Godot). */
  forAction(action: ActionLike): GodotRng {
    const payload = action.payload;
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      const s = (payload as Record<string, unknown>).rng_seed;
      if (s !== undefined && s !== null && Number(s) >= 0) return new GodotRng(BigInt(Math.trunc(Number(s))));
    }
    if (this.testModeSeed !== null) return this.newRng();
    const seed = this.fresh() & 0x7fffffff;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) action.payload = {};
    (action.payload as Record<string, unknown>).rng_seed = seed;
    return new GodotRng(seed);
  }

  /** RulesEngine.make_rng(context) for non-action sites (phase setup, managers). */
  make(_context = ''): GodotRng {
    if (this.testModeSeed !== null) return this.newRng();
    const n = this.networkSeed ? this.networkSeed() : -1;
    if (n >= 0) return new GodotRng(n);
    return new GodotRng(this.fresh());
  }

  /**
   * The dice of one gun at one target (`what`: its attacks or the saves against them), out of `rng`, the stream of the
   * whole action. The game rolls them from that one stream, in order. Imagined turns (new-ai same-dice.ts) give each
   * gun and target a stream of its own, so that they can compare volleys.
   */
  forGun(rng: DiceRng, _what: 'attacks' | 'saves', _unit: string, _weapon: string, _target: string): DiceRng { return rng; }

  /** What to store in game state so a reload continues the same stream. */
  snapshot(): { testModeSeed: string | null; counter: number } {
    return { testModeSeed: this.testModeSeed === null ? null : this.testModeSeed.toString(), counter: this.counter };
  }

  static restore(s: { testModeSeed: string | null; counter: number }, opts: Omit<SeedSourceOptions, 'testModeSeed' | 'counter'> = {}): SeedSource {
    return new SeedSource({ ...opts, testModeSeed: s.testModeSeed === null ? null : BigInt(s.testModeSeed), counter: s.counter });
  }

  private fresh(): number {
    if (!this.freshSeed) throw new Error('SeedSource: no seed available — pass a payload.rng_seed, enable test mode, or inject freshSeed');
    const s = this.freshSeed();
    if (!Number.isInteger(s) || s < 0) throw new Error(`SeedSource: freshSeed returned ${s}`);
    return s;
  }
}
