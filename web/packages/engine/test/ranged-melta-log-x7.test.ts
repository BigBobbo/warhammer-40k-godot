// GODOT DEFECT X7 (copied; fixed behind the switch). The auto ranged log's "MELTA +X damage" part keeps the 10e
// condition (the melta wound budget below the wounds caused, a budget 11e never decrements), so it shows when NO
// model is within half range and hides when every wound carries the bonus. Fixed: shown from the 11e budget,
// i.e. when some wounds carry the melta bonus (24.18 MELTA: within half range).
// Cases: the Godot attack goldens' ranged.melta_2 boards (godot-attack-goldens-11e.json.gz), as recorded (every
// shooter in half range) and with the targets moved out of half range (still in range).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { GodotRng } from '../src/rng/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import * as A from '../src/attack/index.ts';
import { caseEnv } from './support/attack-goldens.ts';
import { withGodotDefectsFixed } from '../src/engine/defects.ts';

type O = { [k: string]: any };
const G = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-attack-goldens-11e.json.gz', import.meta.url))).toString('utf8')) as O;
const CASES = (G.matrix as O[]).filter((c) => String(c.key).startsWith('ranged.melta_2|'));

function logs(fixed: boolean, outOfHalfRange: boolean): string[] {
  return CASES.map((c) => {
    const board = cloneValue(c.input.board) as O;
    // 700 px: about 16.7" edge to edge, outside the Golden Test Gun's 12" half range, inside its 24"
    if (outOfHalfRange) for (const m of board.units.U_TARGET.models as O[]) m.position = { x: 700, y: m.position.y };
    const env = caseEnv(c, board);
    if (fixed) withGodotDefectsFixed(env.ctx as never, 'X7');
    const r = A.resolveShoot(env, cloneValue(c.input.action), board, new GodotRng(BigInt(c.seed))) as O;
    assert.ok(r.success, c.key);
    return String(r.log_text);
  });
}

test('GODOT DEFECT X7 (faithful): MELTA is not logged in half range, and is logged out of half range', () => {
  assert.equal(CASES.length, 6);
  assert.ok(logs(false, false).every((l) => !l.includes('MELTA')));
  const out = logs(false, true).filter((l) => l.includes('Wound:') && !l.includes('Wound: 0/'));
  assert.ok(out.length > 0 && out.every((l) => l.includes('MELTA +2 damage')), JSON.stringify(out));
});

test('X7 fixed: MELTA is logged when the wounds carry the half-range bonus, not otherwise', () => {
  const inHalf = logs(true, false).filter((l) => !l.includes('Wound: 0/'));
  assert.ok(inHalf.length > 0 && inHalf.every((l) => l.includes('MELTA +2 damage')), JSON.stringify(inHalf));
  assert.ok(logs(true, true).every((l) => !l.includes('MELTA')));
});
