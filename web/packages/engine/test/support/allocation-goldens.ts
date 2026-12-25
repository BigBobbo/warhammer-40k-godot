// Shared by damage-allocation-goldens.test.ts and damage-destruction.test.ts:
// the allocation/damage oracle, a recording DiceRng (draws as the fixture logs
// them), and a context whose seats answer ai / human.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { GodotRng } from '../../src/rng/index.ts';
import { createContext } from '../../src/engine/index.ts';
import { PhaseRegistry } from '../../src/core/index.ts';
import type { DiceRng } from '../../src/rules/dice.ts';

type O = { [k: string]: any };
export const AD = JSON.parse(gunzipSync(readFileSync(new URL('../fixtures/godot-allocation-damage-goldens.json.gz', import.meta.url))).toString('utf8')) as O;

export function recording(seed: number): { rng: DiceRng; calls: unknown[][] } {
  const g = new GodotRng(BigInt(seed));
  const calls: unknown[][] = [];
  return {
    calls,
    rng: {
      rollD6(n: number) { const r = g.rollD6(n); calls.push(['roll_d6', n, r]); return r; },
      randiRange(a: number, b: number) { const r = g.randiRange(a, b); calls.push(['randi_range', a, b, r]); return r; },
      randi() { const r = g.randi(); calls.push(['randi', r]); return r; },
      randf() { const r = g.randf(); calls.push(['randf', r]); return r; },
      randfRange(a: number, b: number) { const r = g.randfRange(a, b); calls.push(['randf_range', a, b, r]); return r; },
    },
  };
}
export const ctxFor = (context: string) => createContext({ registry: new PhaseRegistry([]), seats: { isAi: () => context === 'ai', networked: false } });

