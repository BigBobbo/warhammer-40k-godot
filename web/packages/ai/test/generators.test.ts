// Generated files are up to date with their Godot sources.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { generate, OUT as PARAMS_OUT, extract } from '../scripts/gen-params-defaults.ts';
import { build, OUT as DATA_OUT } from '../scripts/build-data.ts';

test('src/params.defaults.ts matches 40k/scripts/AIDecisionMaker.gd (node scripts/gen-params-defaults.ts --check)', () => {
  assert.equal(readFileSync(PARAMS_OUT, 'utf8'), generate(), 'stale: run npm run gen:params -w @w40k/ai');
});

test('src/data/generated/ai-data.json matches 40k/data (node scripts/build-data.ts --check)', () => {
  assert.equal(readFileSync(DATA_OUT, 'utf8'), build(), 'stale: run npm run gen:data -w @w40k/ai');
});

test('generator: GDScript const typing and int division', () => {
  const x = extract([
    'const A: float = 3', 'const B = 7 / 2', 'const C := 7.0 / 2', 'const D: int = 5  # note',
    'const E = (A + 1) * 2', 'const F: Array = [0.3, "x"]', 'const G = preload("res://x.gd")',
    'func f():', '\tget_param("A", A)', '\tget_param_int("D", D) + get_param("LIT", -1.5)', '\t_ri_part_on("E", E)',
  ].join('\n'));
  assert.deepEqual([...x.consts].map(([k, v]) => [k, v.kind, v.value]), [
    ['A', 'float', 3], ['B', 'int', 3], ['C', 'float', 3.5], ['D', 'int', 5], ['E', 'float', 8], ['F', 'array', [0.3, 'x']],
  ]);
  assert.deepEqual(x.skipped.map((s) => s.name), ['G']);
  assert.deepEqual([...x.params].map(([k, p]) => [k, p.kind, p.default, p.constName]), [
    ['A', 'float', 3, 'A'], ['D', 'int', 5, 'D'], ['LIT', 'float', -1.5, null], ['E', 'float', 8, 'E'],
  ]);
  assert.throws(() => extract('const A = 1\nconst B = 2\nfunc f():\n\tget_param("X", A)\n\tget_param("X", B)'), /conflicting/);
});
