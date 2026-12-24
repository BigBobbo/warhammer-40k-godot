// GODOT DEFECT X1: XENOS HUNTER (+1 to hit against a unit without IMPERIUM or CHAOS, RulesEngine.gd:2721
// has_xenos_hunter_vs_target) is applied by the staged ranged copy (_resolve_assignment_hits) but never by the
// auto copy (_resolve_assignment): the same attack hits differently by resolution path. A game that plays the
// fix applies it on both. Board: the attack-pipeline golden "until_wounds|ranged.plain" case (U_SHOOTER
// shooting U_TARGET), the shooter given the Xenos Hunter ability.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { GodotRng } from '../src/rng/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import * as A from '../src/attack/index.ts';
import { caseEnv } from './support/attack-goldens.ts';

type O = { [k: string]: any };
const G = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-attack-pipeline-goldens-11e.json.gz', import.meta.url))).toString('utf8')) as O;
const c = (G.cases as O[]).find((x) => x.key === 'until_wounds|ranged.plain|seed11')!;

function hits(path: 'auto' | 'staged', fixed: boolean): O {
  const board = cloneValue(c.input.board) as O;
  board.units.U_SHOOTER.meta.abilities = [...(board.units.U_SHOOTER.meta.abilities ?? []), { name: 'Xenos Hunter' }];
  if (fixed) board.meta.rules_profile = { fixed: ['X1'] };
  const r = A.resolveAssignmentHits(caseEnv(c, board), c.input.action.payload.assignments[0], 'U_SHOOTER', board, new GodotRng(11n), path);
  return r.dice[0];
}
const xenos = (d: O): boolean => (d.modifier_ledger as O[]).some((e) => e.source === 'Xenos Hunter');

test('faithful (Godot): the staged copy applies Xenos Hunter, the auto copy does not', () => {
  assert.ok(c, 'golden case');
  assert.equal(xenos(hits('staged', false)), true);
  const auto = hits('auto', false);
  assert.equal(xenos(auto), false);
  assert.deepEqual(auto.rolls_modified, auto.rolls_raw);
});

// fixed: X1. One rule, one result: the auto path applies the +1 the staged path applies (RulesEngine.gd:2721).
test('fixed: X1 (the auto ranged copy applies Xenos Hunter as the staged copy does)', () => {
  const auto = hits('auto', true);
  assert.equal(xenos(auto), true);
  assert.deepEqual(auto.rolls_modified, (auto.rolls_raw as number[]).map((r) => r + 1));
  assert.equal(xenos(hits('staged', true)), true, 'the staged copy is unchanged');
});
