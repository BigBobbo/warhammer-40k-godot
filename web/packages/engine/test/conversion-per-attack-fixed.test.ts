// GODOT DEFECT I-6 (#6): RulesEngine.get_critical_hit_threshold takes ONE [CONVERSION X+] threshold for every attack
// of the batch, from the CLOSEST attacking model's distance; Conversion is judged per attack (the attacking model
// 12"+ from the target). A game that plays the fix gives each attack its own model's threshold (hit loop and the
// single-die re-roll). Board: the attack-pipeline golden "until_wounds|ranged.plain" case, the gun given
// [CONVERSION 4+] and A6, ms0 moved 20" from the target (ms1 / ms2 stay within 12").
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
const c = (G.cases as O[]).find((x) => x.key === 'until_wounds|ranged.plain|seed11')!;

function hits(fixed: boolean, seed = 11n): { hc: O; env: any; board: O } {
  const board = cloneValue(c.input.board) as O;
  board.units.U_SHOOTER.meta.weapons[0].special_rules = '[CONVERSION 4+]';
  board.units.U_SHOOTER.meta.weapons[0].attacks = '6';
  const tx = board.units.U_TARGET.models[0].position.x as number;
  board.units.U_SHOOTER.models[0].position = { x: tx - 20 * 40, y: 0 };
  const env = caseEnv(c, board);
  if (fixed) withGodotDefectsFixed(env.ctx, 'I-6');
  const a = { ...c.input.action.payload.assignments[0] };
  delete a.attacks_override; // per-model attacks: 6 each, in model order
  const r = A.resolveAssignmentHits(env, a, 'U_SHOOTER', board, new GodotRng(seed), 'staged');
  return { hc: r.hit_context, env, board };
}

test('faithful (Godot): one threshold from the closest model (within 12") -> 6+ for all 18 attacks', () => {
  const { hc } = hits(false);
  assert.equal(hc.critical_hit_threshold, 6);
  assert.equal(hc.critical_hit_threshold_per_attack, undefined);
  const raw = hc.hit_rolls as number[];
  assert.equal(raw.length, 18);
  assert.equal((hc.hit_evals as O[]).filter((e) => e.is_crit).length, raw.filter((r) => r === 6).length);
});

// fixed: I-6. [CONVERSION X+]: "each time an attack is made with this weapon, if the attacking model is more than 12"
// away, an unmodified hit roll of X+ scores a Critical Hit" — per attack, per attacking model.
test('fixed: I-6 (ms0\'s 6 attacks crit on 4+, the others on 6+; the re-roll uses the die\'s own threshold)', () => {
  const { hc, board } = hits(true, 22n); // seed 22: ms0 rolls [1,5,4,1,5,1]
  assert.deepEqual(hc.critical_hit_threshold_per_attack, [4, 4, 4, 4, 4, 4, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6]);
  const raw = hc.hit_rolls as number[];
  const evals = hc.hit_evals as O[];
  for (let i = 0; i < raw.length; i++) assert.equal(evals[i].is_crit, raw[i] >= (i < 6 ? 4 : 6), `die ${i} raw ${raw[i]}`);
  assert.ok(raw.slice(0, 6).some((r) => r === 4 || r === 5), 'a 4/5 from ms0 in the sample (crit only when fixed)');
  // the single-die re-roll (reroll_hit_die) of ms0's die 0 judges it on 4+.
  const rr = A.rerollHitDie(hc, 0, { rollD6: () => [4] } as any) as O;
  assert.notEqual(rr.success, false, String(rr.error));
  assert.equal((hc.hit_evals as O[])[0].is_crit, true, 'ms0 die re-rolled to a 4: critical');
  const rr7 = A.rerollHitDie(hc, 7, { rollD6: () => [4] } as any) as O;
  assert.notEqual(rr7.success, false, String(rr7.error));
  assert.equal((hc.hit_evals as O[])[7].is_crit, false, 'ms1 die re-rolled to a 4: not critical');
  void board;
  assert.ok((FIXED_DEFECT_IDS as readonly string[]).includes('I-6'));
});
