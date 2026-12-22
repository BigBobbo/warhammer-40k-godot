// The attack pipeline (checklist 2.6) end to end against the 11e attack goldens
// (test/fixtures/godot-attack-goldens-11e.json.gz: Godot's real
// RulesEngine.resolve_shoot / resolve_melee_attacks at edition 11, every RNG
// draw recorded). Unlike test/damage-attack-goldens.test.ts (save stage only),
// every case runs through the TS entry point from its recorded input and
// seed, and must reproduce:
//   - every RNG draw (kind, arguments, value, order) and the final PCG state;
//   - output.dice (every block, deep-equal), output.diffs (same order),
//     output.log_text and output.success;
//   - board_delta: the in-place writes Godot made to the board it was given.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { GodotRng } from '../src/rng/index.ts';
import { createContext } from '../src/engine/index.ts';
import { PhaseRegistry } from '../src/core/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import { createAttackEnv } from '../src/attack/env.ts';
import { resolveShoot } from '../src/attack/ranged.ts';
import { resolveMeleeAttacks } from '../src/attack/melee.ts';
import type { DiceRng } from '../src/rules/dice.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

type O = { [k: string]: any };
const G = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-attack-goldens-11e.json.gz', import.meta.url))).toString('utf8')) as O;
const CASES: O[] = [...G.matrix, ...G.abilities, ...G.iss041b.cases.filter((c: O) => c.rng)];

/** A DiceRng that records every draw as the fixture does. */
export function recording(rng: GodotRng): { rng: DiceRng; calls: unknown[][] } {
  const calls: unknown[][] = [];
  return {
    calls,
    rng: {
      rollD6(n: number) { const r = rng.rollD6(n); calls.push(['roll_d6', n, r]); return r; },
      randiRange(a: number, b: number) { const r = rng.randiRange(a, b); calls.push(['randi_range', a, b, r]); return r; },
      randi() { const r = rng.randi(); calls.push(['randi', r]); return r; },
      randf() { const r = rng.randf(); calls.push(['randf', r]); return r; },
      randfRange(a: number, b: number) { const r = rng.randfRange(a, b); calls.push(['randf_range', a, b, r]); return r; },
    },
  };
}

/** Leaf writes between two boards as [path, before, after] (the fixture's board_delta). */
export function boardDelta(before: unknown, after: unknown, path = ''): unknown[][] {
  const out: unknown[][] = [];
  const isObj = (v: unknown): v is O => v !== null && typeof v === 'object';
  if (isObj(before) && isObj(after) && Array.isArray(before) === Array.isArray(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const k of [...keys].sort()) {
      const p = path === '' ? k : `${path}.${k}`;
      if (!(k in before)) out.push(...leaves(after[k], p).map(([lp, v]) => [lp, null, v]));
      else if (!(k in after)) out.push(...leaves(before[k], p).map(([lp, v]) => [lp, v, null]));
      else out.push(...boardDelta(before[k], after[k], p));
    }
    return out;
  }
  if (JSON.stringify(before) !== JSON.stringify(after)) out.push([path, before ?? null, after ?? null]);
  return out;
}

function leaves(v: unknown, path: string): [string, unknown][] {
  if (v !== null && typeof v === 'object' && Object.keys(v as O).length > 0) {
    return Object.keys(v as O).flatMap((k) => leaves((v as O)[k], `${path}.${k}`));
  }
  return [[path, v]];
}

export function caseEnv(c: O, board: O) {
  const ai = String(c.key).endsWith('|ai_defender') || c.context === 'ai_defender';
  const ctx = createContext({ registry: new PhaseRegistry([]), seats: { isAi: () => ai, networked: false } });
  const terrain = c.context_overrides?.terrain_features;
  if (terrain) board.board = { terrain_features: terrain };
  return createAttackEnv(ctx, board, loadoutCtx());
}

test('11e attack goldens: the ranged pipeline (resolve_shoot, auto) reproduces every case end to end', () => {
  const failures: string[] = [];
  let n = 0;
  let draws = 0;
  for (const c of CASES) {
    if (c.input.action.type !== 'SHOOT') continue;
    n++;
    try {
      const board = cloneValue(c.input.board) as O;
      const env = caseEnv(c, board);
      const before = cloneValue(board) as O;
      delete before.board;
      const rec = recording(new GodotRng(BigInt(c.seed)));
      const res = resolveShoot(env, cloneValue(c.input.action) as O, board, rec.rng);
      assert.deepEqual(rec.calls, c.rng.calls, `${c.key}: draws`);
      draws += rec.calls.length;
      assert.equal(res.success, c.output.success, `${c.key}: success`);
      assert.deepEqual(res.dice, c.output.dice, `${c.key}: dice`);
      assert.deepEqual(res.diffs, c.output.diffs, `${c.key}: diffs`);
      assert.equal(res.log_text, c.output.log_text, `${c.key}: log_text`);
      const after = cloneValue(board) as O;
      delete after.board;
      assert.deepEqual(boardDelta(before, after), c.board_delta, `${c.key}: board_delta`);
    } catch (e) {
      failures.push(String((e as Error).message).split('\n').slice(0, 12).join('\n'));
    }
  }
  assert.deepEqual(failures.slice(0, 5), [], `${failures.length} of ${n} ranged cases differ`);
  assert.ok(n >= 300, `only ${n} ranged cases`);
  console.log(`ranged cases=${n} draws=${draws}`);
});

test('11e attack goldens: the melee pipeline (resolve_melee_attacks, auto) reproduces every case end to end', () => {
  const failures: string[] = [];
  let n = 0;
  let draws = 0;
  for (const c of CASES) {
    if (c.input.action.type !== 'FIGHT') continue;
    n++;
    try {
      const board = cloneValue(c.input.board) as O;
      const env = caseEnv(c, board);
      const before = cloneValue(board) as O;
      delete before.board;
      const rec = recording(new GodotRng(BigInt(c.seed)));
      const res = resolveMeleeAttacks(env, cloneValue(c.input.action) as O, board, rec.rng);
      assert.deepEqual(rec.calls, c.rng.calls, `${c.key}: draws`);
      draws += rec.calls.length;
      assert.equal(res.success, c.output.success, `${c.key}: success`);
      assert.deepEqual(res.dice, c.output.dice, `${c.key}: dice`);
      assert.deepEqual(res.diffs, c.output.diffs, `${c.key}: diffs`);
      assert.equal(res.log_text, c.output.log_text, `${c.key}: log_text`);
      const after = cloneValue(board) as O;
      delete after.board;
      assert.deepEqual(boardDelta(before, after), c.board_delta, `${c.key}: board_delta`);
    } catch (e) {
      failures.push(String((e as Error).message).split('\n').slice(0, 14).join('\n'));
    }
  }
  assert.deepEqual(failures.slice(0, 4), [], `${failures.length} of ${n} melee cases differ`);
  assert.equal(n, 126);
  console.log(`melee cases=${n} draws=${draws}`);
});
