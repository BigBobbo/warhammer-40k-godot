// GODOT DEFECT X2 (#29): RulesEngine.resolve_overwatch_shooting (the FIRE OVERWATCH / CALL DAT DAKKA? copy) computes
// the wound modifier (-1 to wound defences, codex wound effects) and reports it, but never applies it to the rolls.
// GODOT DEFECT X3 (#30): the same copy resolves damage the 10e way at 11e (per-wound allocation and saves: no 05.03
// groups, no FNP, no [DEVASTATING WOUNDS]). A game that plays the fixes applies the modifier (X2) and resolves the
// snap shot through the 11e snap path, build_snap_assignments_11e + resolve_shoot (X3).
// Boards: the attack-pipeline golden "overwatch|ranged.*" cases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { GodotRng } from '../src/rng/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import * as A from '../src/attack/index.ts';
import { FIXED_DEFECT_IDS, withGodotDefectsFixed } from '../src/engine/defects.ts';
import type { GodotDefectId } from '../src/engine/defects.ts';
import { caseEnv } from './support/attack-goldens.ts';

type O = { [k: string]: any };
const G = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-attack-pipeline-goldens-11e.json.gz', import.meta.url))).toString('utf8')) as O;

function overwatch(key: string, fixed: GodotDefectId[], targetFlags: O = {}): { r: O; board: O } {
  const c = (G.cases as O[]).find((x) => x.key === key)!;
  assert.ok(c, key);
  const s = (c.steps as O[]).find((x) => x.call === 'resolve_overwatch_shooting')!;
  const board = cloneValue(c.input.board) as O;
  Object.assign(board.units[s.args[1]].flags, targetFlags);
  const env = caseEnv(c, board);
  if (fixed.length > 0) withGodotDefectsFixed(env.ctx, ...fixed);
  const r = A.resolveOverwatchShooting(env, s.args[0], s.args[1], board, new GodotRng(BigInt(c.seed)), s.args[2]) as O;
  return { r, board };
}
const woundDie = (r: O): O => (r.dice as O[]).find((d) => d.context === 'to_wound')!;

// S5 vs T4: 3+. The target's -1 to wound defence makes it 4+ in effect (raw 3 fails).
const SEEDS = ['overwatch|ranged.plain|seed11', 'overwatch|ranged.plain|seed22', 'overwatch|ranged.plain|seed33'];
const MINUS = { effect_minus_one_wound_defense: true };

test('faithful (Godot): the -1 to wound is reported (wound_modifier -1) but a raw 3 still wounds', () => {
  let threes = 0;
  for (const key of SEEDS) {
    const w = woundDie(overwatch(key, [], MINUS).r);
    assert.equal(w.wound_modifier, -1);
    const raw = w.rolls_raw as number[];
    threes += raw.filter((x) => x === 3).length;
    assert.equal(w.successes, raw.filter((x) => x !== 1 && x >= 3).length);
  }
  assert.ok(threes > 0, 'a raw 3 in the sample');
});

// fixed: X2. 05.02: the modified roll vs the threshold (an unmodified 1 fails).
test('fixed: X2 (the -1 to wound is applied: a raw 3 fails vs 3+)', () => {
  for (const key of SEEDS) {
    const w = woundDie(overwatch(key, ['X2'], MINUS).r);
    const raw = w.rolls_raw as number[];
    assert.equal(w.successes, raw.filter((x) => x !== 1 && x - 1 >= 3).length, key);
  }
  assert.ok((FIXED_DEFECT_IDS as readonly string[]).includes('X2'));
});

test('faithful (Godot): the copy rolls its own 10e dice (overwatch_to_hit, per-wound saves, no [DEVASTATING WOUNDS])', () => {
  const { r } = overwatch('overwatch|ranged.devastating_wounds|seed22', []);
  assert.deepEqual((r.dice as O[]).map((d) => d.context), ['overwatch_to_hit', 'to_wound']);
  assert.equal(r.total_casualties, 0, 'the critical wound was saved like any other');
});

// fixed: X3. 15.09 snap shooting resolves "as described in Making Attacks": the 11e path (05.03 allocation, 24.10 [DEVASTATING WOUNDS]).
test('fixed: X3 (the 11e snap path: devastating wounds bypass the save; board mutated; totals from the result)', () => {
  const { r, board } = overwatch('overwatch|ranged.devastating_wounds|seed22', ['X3']);
  const ctxs = (r.dice as O[]).map((d) => d.context);
  assert.ok(ctxs.includes('devastating_wounds_11e'), ctxs.join(','));
  assert.ok(!ctxs.includes('overwatch_to_hit'));
  assert.equal(r.total_hits, 2);
  assert.equal(r.total_wounds, 1);
  assert.equal(r.total_casualties, 1);
  assert.equal((board.units.U_TARGET.models as O[]).filter((m) => m.alive === false).length, 1, 'the board is mutated as the copy does');
  assert.match(r.log_text, /1 slain/);
  const plain = overwatch('overwatch|ranged.plain|seed11', ['X3']).r;
  assert.ok((plain.dice as O[]).some((d) => d.context === 'save'), '05.03 save batch');
  assert.ok((FIXED_DEFECT_IDS as readonly string[]).includes('X3'));
});
