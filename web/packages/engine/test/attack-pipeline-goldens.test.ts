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
import { cloneValue } from '../src/core/diff.ts';
import { resolveShoot } from '../src/attack/ranged.ts';
import { resolveMeleeAttacks } from '../src/attack/melee.ts';
import { recording, boardDelta, caseEnv } from './support/attack-goldens.ts';

type O = { [k: string]: any };
const G = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-attack-goldens-11e.json.gz', import.meta.url))).toString('utf8')) as O;
const CASES: O[] = [...G.matrix, ...G.abilities, ...G.iss041b.cases.filter((c: O) => c.rng)];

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
