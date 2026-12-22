// Shared helpers of the attack pipeline golden tests (checklist 2.6).
import { GodotRng } from '../../src/rng/index.ts';
import { createContext } from '../../src/engine/index.ts';
import { PhaseRegistry } from '../../src/core/index.ts';
import { createAttackEnv } from '../../src/attack/env.ts';
import type { DiceRng } from '../../src/rules/dice.ts';
import { loadoutCtx } from './targeting-deps.ts';

type O = { [k: string]: any };

/** A DiceRng that records every draw as the fixture does. */
export function recording(rng: GodotRng): { rng: DiceRng; calls: unknown[][] } {
  const calls: unknown[][] = [];
  return {
    calls,
    rng: {
      rollD6(n: number) { const r = rng.rollD6(n); calls.push(['roll_d6', n, [...r]]); return r; },
      randiRange(a: number, b: number) { const r = rng.randiRange(a, b); calls.push(['randi_range', a, b, r]); return r; },
      randi() { const r = rng.randi(); calls.push(['randi', r]); return r; },
      randf() { const r = rng.randf(); calls.push(['randf', r]); return r; },
      randfRange(a: number, b: number) { const r = rng.randfRange(a, b); calls.push(['randf_range', a, b, r]); return r; },
    },
  };
}

/** The exporters' _delta: leaf writes between two boards as [path, before, after] (a new / removed key is one entry). */
export function boardDelta(before: unknown, after: unknown, path = ''): unknown[][] {
  const out: unknown[][] = [];
  const isDictV = (v: unknown): v is O => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (isDictV(before) && isDictV(after)) {
    const keys = [...Object.keys(before), ...Object.keys(after).filter((k) => !(k in before))];
    keys.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const k of keys) {
      const p = path !== '' ? `${path}.${k}` : k;
      if (!(k in before)) out.push([p, null, after[k]]);
      else if (!(k in after)) out.push([p, before[k], null]);
      else out.push(...boardDelta(before[k], after[k], p));
    }
  } else if (Array.isArray(before) && Array.isArray(after)) {
    for (let i = 0; i < Math.max(before.length, after.length); i++) {
      const p = `${path}.${i}`;
      if (i >= before.length) out.push([p, null, after[i]]);
      else if (i >= after.length) out.push([p, before[i], null]);
      else out.push(...boardDelta(before[i], after[i], p));
    }
  } else if (JSON.stringify(before) !== JSON.stringify(after)) out.push([path, before ?? null, after ?? null]);
  return out;
}

export function caseEnv(c: O, board: O) {
  const ai = String(c.key).endsWith('|ai_defender') || c.context === 'ai_defender';
  const ctx = createContext({ registry: new PhaseRegistry([]), seats: { isAi: () => ai, networked: false } });
  const terrain = c.context_overrides?.terrain_features;
  if (terrain) board.board = { terrain_features: terrain };
  return createAttackEnv(ctx, board, loadoutCtx());
}

