// FactionAbilityManager.check_here_be_loot_sustained_hits / check_bash_and_grab_reroll_wounds
// (attack/faction.ts) against Godot: test/fixtures/godot-loot-objective-goldens.json.gz
// (40k/tools/parity/export_loot_objective_goldens.gd; 240 generated boards, no terrain).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { checkBashAndGrabRerollWounds, checkHereBeLootSustainedHits } from '../src/attack/faction.ts';

type Obj = { [key: string]: any };
const G = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-loot-objective-goldens.json.gz', import.meta.url))).toString('utf8')) as { cases: Obj[] };

test('Here Be Loot / Bash and Grab = Godot on every golden board', () => {
  assert.equal(G.cases.length, 240);
  let trues = 0;
  for (const [i, c] of G.cases.entries()) {
    const a = c.board.units.U_A;
    const t = c.board.units.U_T;
    assert.equal(checkHereBeLootSustainedHits(a, t, c.board), c.here_be_loot, `case ${i}: here_be_loot`);
    assert.equal(checkBashAndGrabRerollWounds(a, t, c.board), c.bash_and_grab, `case ${i}: bash_and_grab`);
    if (c.here_be_loot || c.bash_and_grab) trues++;
  }
  assert.ok(trues > 10 && trues < 230, `${trues} cases with a true answer (both outcomes covered)`);
});
