// Bit-exact port of Godot 4.4's RandomNumberGenerator (core/math/random_pcg.*,
// thirdparty/misc/pcg.cpp). The Godot game seeds one generator per action from
// payload.rng_seed (RulesEngine.rng_for_action), so matching this stream exactly
// lets recorded Godot games replay in the web engine with the same dice.
//
// The 64-bit PCG state is kept as two uint32 halves so the hot path (one draw)
// uses only Number arithmetic; seeding (rare) uses BigInt.

const MASK64 = (1n << 64n) - 1n;
const MULT_HI = 0x5851f42d; // 6364136223846793005 = 0x5851F42D4C957F2D
const MULT_LO = 0x4c957f2d;
const TWO32 = 4294967296;
/** Godot's RandomPCG DEFAULT_INC (PCG_DEFAULT_INC_64). */
export const DEFAULT_INC = 1442695040888963407n;

/** Low 64 bits of (ah:al) * (bh:bl), as [hi, lo] uint32. */
function mul64(ah: number, al: number, bh: number, bl: number): [number, number] {
  const a1 = al >>> 16, a0 = al & 0xffff, b1 = bl >>> 16, b0 = bl & 0xffff;
  const mid = a0 * b1 + a1 * b0; // < 2^33, exact
  const low = a0 * b0 + (mid % 65536) * 65536; // < 2^33
  const carry = Math.floor(low / TWO32);
  const hi = a1 * b1 + Math.floor(mid / 65536) + carry + Math.imul(ah, bl) + Math.imul(al, bh);
  return [hi >>> 0, low >>> 0];
}

/** Godot-compatible generator: `new GodotRng(seed)` equals `rng.seed = seed` in GDScript. */
export class GodotRng {
  // state (uint64) and inc (uint64, always odd) as uint32 halves
  sh = 0; sl = 0; ih = 0; il = 0;
  private _seed = 0n;

  constructor(seed: number | bigint = 12047754176567800795n, inc: bigint = DEFAULT_INC) {
    const i = ((BigInt.asUintN(64, inc) << 1n) | 1n) & MASK64;
    this.ih = Number(i >> 32n);
    this.il = Number(i & 0xffffffffn);
    this.seed = seed;
  }

  /** GDScript `rng.seed`. Ints are int64 in GDScript; negatives wrap to uint64 like Godot. */
  get seed(): bigint { return this._seed; }
  set seed(value: number | bigint) {
    const s = BigInt.asUintN(64, typeof value === 'bigint' ? value : BigInt(value));
    this._seed = s;
    // pcg32_srandom_r(state=0; step; state += initstate; step)
    this.sh = 0; this.sl = 0;
    this.next();
    const st = ((BigInt(this.sh) << 32n) | BigInt(this.sl)) + s;
    this.sh = Number((st >> 32n) & 0xffffffffn);
    this.sl = Number(st & 0xffffffffn);
    this.next();
  }

  /** Full uint64 state (GDScript `rng.state`), for debugging and snapshots. */
  get state(): bigint { return (BigInt(this.sh) << 32n) | BigInt(this.sl); }
  set state(value: bigint) {
    const s = BigInt.asUintN(64, value);
    this.sh = Number(s >> 32n);
    this.sl = Number(s & 0xffffffffn);
  }

  /** pcg32_random_r: one uint32 draw. */
  next(): number {
    const oh = this.sh, ol = this.sl;
    const [mh, ml] = mul64(oh, ol, MULT_HI, MULT_LO);
    const l = ml + this.il;
    this.sl = l >>> 0;
    this.sh = (mh + this.ih + (l >= TWO32 ? 1 : 0)) >>> 0;
    // xorshifted = ((old >> 18) ^ old) >> 27, truncated to 32 bits
    const xh = oh ^ (oh >>> 18);
    const xl = ol ^ (((ol >>> 18) | (oh << 14)) >>> 0);
    const x = ((xl >>> 27) | (xh << 5)) >>> 0;
    const rot = oh >>> 27;
    return ((x >>> rot) | (x << ((-rot) & 31))) >>> 0;
  }

  /** pcg32_boundedrand_r: uniform in [0, bound). bound is uint32; 0 means 2^32. */
  bounded(bound: number): number {
    bound = bound >>> 0;
    if ((bound & (bound - 1)) === 0) return (this.next() & (bound - 1)) >>> 0;
    const threshold = (TWO32 - bound) % bound;
    for (;;) {
      const r = this.next();
      if (r >= threshold) return r % bound;
    }
  }

  /** GDScript `randi()`: uint32. */
  randi(): number { return this.next(); }

  /** GDScript `randi_range(from, to)`: inclusive, either order. Arguments are int32 in Godot's binding. */
  randiRange(from: number, to: number): number {
    from |= 0; to |= 0;
    if (from === to) return from;
    const bound = ((Math.abs(from - to) >>> 0) + 1) >>> 0;
    return ((this.bounded(bound) | 0) + Math.min(from, to)) | 0;
  }

  /** GDScript `randf()`: float32 in [0, 1], widened to a JS number. Uses two draws (one if the first is 0). */
  randf(): number {
    const protoExpOffset = this.next();
    if (protoExpOffset === 0) return 0;
    const mant = Math.fround((this.next() | 0x80000001) >>> 0);
    return Math.fround(mant * 2 ** (-32 - Math.clz32(protoExpOffset)));
  }

  /** GDScript `randf_range(from, to)`: computed in float32 like Godot (`randf() * (to - from) + from`). */
  randfRange(from: number, to: number): number {
    const f = Math.fround(from), t = Math.fround(to);
    return Math.fround(Math.fround(this.randf() * Math.fround(t - f)) + f);
  }

  /** RulesEngine.RNGService.roll_d6(count). */
  rollD6(count: number): number[] {
    const out = new Array<number>(count);
    for (let i = 0; i < count; i++) out[i] = this.randiRange(1, 6);
    return out;
  }
}
