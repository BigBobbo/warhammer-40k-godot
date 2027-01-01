// The dice of an imagined turn (design section 4: the same dice for every option, so that none wins by luck).
// One stream of dice would not do: as soon as two options differ, every later roll differs too. Here a roll belongs to
// what it is for: the same gun shooting at the same target rolls the same dice, and so do the saves against it, whatever
// the unit's other guns do and whatever happened elsewhere.
import { GodotRng, SeedSource } from '@w40k/engine/rng';
import type { Dict } from './position.ts';

export class SameDice extends SeedSource {
  private readonly seed: number;
  private about_ = '';
  private turn = '';
  private readonly times = new Map<string, number>();

  constructor(seed: number) { super({ testModeSeed: BigInt(seed), counter: 0 }); this.seed = seed; }

  /** The action about to be played. What follows from it without naming a unit (saves, say) stays part of it. */
  about(turn: string, a: Dict): void {
    this.turn = turn;
    const unit = a.actor_unit_id ?? a.unit_id;
    const type = String(a.type);
    if (unit === undefined || type === 'ALLOCATE_SAVES') { this.about_ = `${this.about_.split('>')[0]}>${type}`; return; }
    const p = (a.payload ?? {}) as Dict;
    const targets = String(a.target_id ?? a.target_unit_id ?? p.target_unit_ids ?? ''); // the guns of a SHOOT: see forGun
    this.about_ = `${turn}|${type}|${String(unit)}|${targets}`;
  }

  override newRng(seed: number | bigint = -1): GodotRng {
    if (BigInt(seed) >= 0n) return new GodotRng(seed);
    return this.stream(this.about_);
  }

  /** The engine asks for the dice of one gun at one target. */
  override forGun(_rng: unknown, what: string, unit: string, weapon: string, target: string): GodotRng {
    return this.stream(`${this.turn}|${what}|${unit}|${weapon}>${target}`);
  }

  private stream(what: string): GodotRng {
    const n = (this.times.get(what) ?? 0) + 1;
    this.times.set(what, n);
    this.counter++;
    return new GodotRng(hash(`${this.seed}|${what}|${n}`));
  }
}

/** 32-bit FNV-1a with a final mix. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return (h >>> 0) & 0x7fffffff;
}
