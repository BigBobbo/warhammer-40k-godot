// CustodesAbilities.detection_range_bonus (Purity of Execution: a detected unit, or one in a detected
// unit's Attached group, has +3" detection range) runs for every unit of every army, as in Godot
// (TerrainManager.gd:1069 calls it ungated: the flag is put on ENEMY units, of any faction). Pinned:
// on states through recorded games (Custodes and Space Marines / Space Wolves), as played and with
// the flag planted on random units (heads of Attached units included), every unit's answer is
// CustodesAbilities.gd:654's formula. (An early-out "no other unit is detected -> 0" was measured
// on SIM tree 7: no gain — it scans the units as the head lookup does.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { walkBundle } from './support/stratagem-goldens.ts';
import { detectionRangeBonus, F_DETECTED } from '../src/codex/custodes/abilities.ts';
import { headId } from '../src/codex/common.ts';

type Dict = { [key: string]: any };
const DIRS = [new URL('./fixtures/replay/', import.meta.url), new URL('./fixtures/replay-astartes/', import.meta.url)];

/** CustodesAbilities.gd:654, written out. */
function reference(state: Dict, u: Dict): number {
  const isD = (v: unknown) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (isD((u.flags ?? {})[F_DETECTED])) return 3.0;
  const head = headId(state, String(u.id));
  if (head !== String(u.id) && isD((state.units[head]?.flags ?? {})[F_DETECTED])) return 3.0;
  return 0.0;
}

test('detection_range_bonus = CustodesAbilities.gd:654 for every unit of every army, games as played and with detected flags planted', () => {
  let checked = 0, bonus = 0, games = 0;
  let seed = 7;
  const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648) % n);
  for (const dir of DIRS) {
    for (const f of readdirSync(dir).filter((x) => /^g\d+_/.test(x) && x.endsWith('.json.gz')).slice(0, 8)) {
      const raw = JSON.parse(gunzipSync(readFileSync(new URL(f, dir))).toString());
      const n = raw.actions.length;
      const states: Dict[] = [];
      let next = 1;
      walkBundle(raw, (a, st) => {
        if (a.actions >= Math.floor((next * n) / 7) && next <= 6) {
          states.push(structuredClone(st));
          next++;
        }
      });
      games++;
      for (const s0 of states) {
        for (const plant of [0, 1, 2]) {
          const s = structuredClone(s0);
          const ids = Object.keys(s.units ?? {});
          for (const id of ids) s.units[id].id ??= id;
          if (plant > 0) {
            // plant on heads of Attached units (their characters then answer through the head) and at random
            const heads = ids.filter((id) => (s.units[id].attachment_data?.attached_characters ?? []).length > 0);
            for (let k = 0; k < plant; k++) {
              const pick = heads.length > 0 && k === 0 ? heads[rand(heads.length)] : ids[rand(ids.length)];
              s.units[pick].flags = { ...(s.units[pick].flags ?? {}), [F_DETECTED]: { by: 'test' } };
            }
          }
          for (const id of ids) {
            const want = reference(s, s.units[id]);
            assert.equal(detectionRangeBonus(s, s.units[id]), want, `${f} plant ${plant} ${id}`);
            checked++;
            if (want > 0) bonus++;
          }
        }
      }
    }
  }
  console.log(`${games} games, ${checked} answers, ${bonus} with the bonus`);
  assert.ok(games >= 10 && bonus > 100 && checked - bonus > 1000, `${games} games, ${checked} answers, ${bonus} with the bonus`);
});
