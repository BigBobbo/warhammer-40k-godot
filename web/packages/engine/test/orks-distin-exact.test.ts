// OrkAbilities11e.dist_in with prepared models and far-pair pruning (abilities-helpers.ts distIn,
// AI2 lever L3) is bit-identical (Object.is) to the plain all-pairs minimum, over every ordered
// unit pair of every state snapshot of the recorded games.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { distIn, modelDistIn, modelsOf } from '../src/codex/orks/abilities-helpers.ts';
import { readFixture } from './support/stratagem-goldens.ts';

type Obj = Record<string, any>;

function allPairs(state: Obj, a: string, b: string): number {
  let best = Infinity;
  for (const ma of modelsOf(state, a)) for (const mb of modelsOf(state, b)) best = Math.min(best, modelDistIn(ma, mb));
  return best;
}

test('distIn (prepared + pruned) === the all-pairs minimum on every unit pair of the recorded snapshots', () => {
  let pairs = 0;
  let finite = 0;
  const dirs: Array<[URL, number]> = [
    [new URL('./fixtures/replay-astartes/', import.meta.url), Infinity],
    [new URL('./fixtures/replay/', import.meta.url), 12],
  ];
  for (const [dir, limit] of dirs) {
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json.gz')).sort().slice(0, limit)) {
      const b = readFixture(new URL(f, dir));
      for (const [step, snap] of Object.entries((b.snapshots ?? {}) as Obj)) {
        const s = (snap as Obj).state ?? snap;
        const ids = Object.keys((s as Obj).units ?? {});
        for (const u of ids) {
          for (const t of ids) {
            if (u === t) continue;
            const want = allPairs(s as Obj, u, t);
            assert.ok(Object.is(distIn(s as Obj, u, t), want), `${f} @${step} ${u} -> ${t}: ${distIn(s as Obj, u, t)} vs ${want}`);
            pairs += 1;
            if (Number.isFinite(want)) finite += 1;
          }
        }
      }
    }
  }
  assert.ok(pairs > 10000 && finite > 1000, `${pairs} pairs, ${finite} finite`);
});
