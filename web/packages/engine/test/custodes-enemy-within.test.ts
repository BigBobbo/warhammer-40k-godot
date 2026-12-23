// CustodesCommon anyEnemyWithinInches (the ka'tah fight_phase_start range test) skips an enemy unit
// when a bound on the edge distance (centre boxes' gap minus both largest base extents) is past the
// range. Exactness: on states sampled through every recorded game with a Custodes army (main corpus +
// replay-astartes), for every unit (as its ka'tah group) and ranges from 0.5" to 24", it answers
// what the measured nearest enemy distance answers (nearestEnemyInches <= range, NaN in range).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { walkBundle } from './support/stratagem-goldens.ts';
import { anyEnemyWithinInches, katahGroupUnion, nearestEnemyInches } from '../src/codex/custodes/common.ts';
import { headId } from '../src/codex/common.ts';

type Dict = { [key: string]: any };
const DIRS = [new URL('./fixtures/replay/', import.meta.url), new URL('./fixtures/replay-astartes/', import.meta.url)];
const RANGES = [0.5, 1, 2, 3, 6, 9, 12, 18, 24];

test('anyEnemyWithinInches (box-bound skip) = nearestEnemyInches <= range on every Custodes game state sampled', () => {
  let checked = 0, inRange = 0, games = 0;
  for (const dir of DIRS) {
    for (const f of readdirSync(dir).filter((x) => /^g\d+_(c|[a-z]vc|cv[a-z])/.test(x) && x.endsWith('.json.gz'))) {
      const raw = JSON.parse(gunzipSync(readFileSync(new URL(f, dir))).toString());
      const n = raw.actions.length;
      const states: Dict[] = [];
      let next = 1;
      walkBundle(raw, (a, st) => {
        if (a.actions >= Math.floor((next * n) / 13) && next <= 12) {
          states.push(structuredClone(st));
          next++;
        }
      });
      games++;
      for (const s of states) {
        const heads = new Set(Object.keys(s.units ?? {}).map((id) => headId(s, id)));
        for (const h of heads) {
          const u: Dict = katahGroupUnion(s, h);
          const near = nearestEnemyInches(s, u);
          for (const r of RANGES) {
            const want = near <= r || Number.isNaN(near);
            assert.equal(anyEnemyWithinInches(s, u, r), want, `${f} @${s.meta?.battle_round}/${s.meta?.phase} ${h} within ${r}": nearest ${near}`);
            checked++;
            if (want) inRange++;
          }
        }
      }
    }
  }
  console.log(`${games} games, ${checked} answers, ${inRange} in range`);
  assert.ok(games >= 10 && inRange > 500 && checked - inRange > 500, `${games} games, ${checked} answers, ${inRange} in range`);
});
