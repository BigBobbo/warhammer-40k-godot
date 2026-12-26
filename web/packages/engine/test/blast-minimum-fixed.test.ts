// GODOT DEFECT I-2 (#2): the ranged attack count applies the 9e Blast minimum (a model makes at least 3 attacks
// against a unit of 6+ models, RulesEngine.gd calculate_blast_minimum) on top of the 11e bonus. 11e [BLAST]
// (24.05) is only "+1 to the Attacks characteristic for every five models in the target unit". A game that plays the
// fix skips the minimum and keeps the bonus. Board: the attack-pipeline golden "until_wounds|ranged.blast" cases
// (3 shooters: A2 [BLAST] vs 7 models; A4 [BLAST] vs 11, where the minimum never bites), attacks_override dropped so the per-model count is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { GodotRng } from '../src/rng/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import * as A from '../src/attack/index.ts';
import { FIXED_DEFECT_IDS, withGodotDefectsFixed } from '../src/engine/defects.ts';
import { caseEnv } from './support/attack-goldens.ts';

type O = { [k: string]: any };
const G = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-attack-pipeline-goldens-11e.json.gz', import.meta.url))).toString('utf8')) as O;

function attacks(key: string, fixed: boolean): number {
  const c = (G.cases as O[]).find((x) => x.key === key)!;
  assert.ok(c, key);
  const board = cloneValue(c.input.board) as O;
  const env = caseEnv(c, board);
  if (fixed) withGodotDefectsFixed(env.ctx, 'I-2');
  const a = { ...c.input.action.payload.assignments[0] };
  delete a.attacks_override;
  const r = A.resolveAssignmentHits(env, a, 'U_SHOOTER', board, new GodotRng(11n), 'staged');
  return (r.dice[0].rolls_raw as number[]).length;
}

test('faithful (Godot): A2 [BLAST] vs 7 models is max(2,3)+1 = 4 per model; A4 vs 11 is 4+2 = 6', () => {
  assert.equal(attacks('until_wounds|ranged.blast|seed11', false), 12);
  assert.equal(attacks('until_wounds|ranged.blast_vs_11|seed11', false), 18);
});

// fixed: I-2. 11e [BLAST] 24.05: +1 attack per five target models, no minimum.
test('fixed: I-2 (no 9e minimum: A2 vs 7 is 2+1 = 3 per model; A4 vs 11 unchanged at 6)', () => {
  assert.equal(attacks('until_wounds|ranged.blast|seed11', true), 9);
  assert.equal(attacks('until_wounds|ranged.blast_vs_11|seed11', true), 18, 'the bonus is kept');
  assert.ok((FIXED_DEFECT_IDS as readonly string[]).includes('I-2'));
});
