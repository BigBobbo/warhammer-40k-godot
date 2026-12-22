// Proof harness for inPlaceDiffsOn callers (codex/common.ts): a hook that copies
// and diffs only a "touchable" superset of units must give the full deep-copy
// diffs and never write a live unit. Runs `cases(board)` on every Godot test
// board (40k/tests/saves), as saved and with seeded plants (flags / abilities on
// random units), comparing inPlaceDiffs(full) with inPlaceDiffsOn(touchable).
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { cloneValue } from '../../src/core/diff.ts';
import { inPlaceDiffs, inPlaceDiffsOn } from '../../src/codex/common.ts';
import { loadSave } from '../../src/state/serializer.ts';
import { nodeGzipCodec } from '../../src/state/node-codec.ts';
import { REPO_40K } from './save-roundtrip.ts';

type O = Record<string, any>;

export interface TouchableProof {
  /** The hook's in-place body for one case. */
  run: (work: O, board: O, c: unknown) => void;
  touchable: (state: O, c: unknown) => Set<string>;
  /** The cases to run on a board (e.g. phase transitions, attacker ids). */
  cases: (board: O) => unknown[];
  /** Seeded plants on a board copy (mutate `board`; `rand(n)` in [0, n)). */
  plant: (board: O, rand: (n: number) => number) => void;
}

export function proveTouchable(p: TouchableProof): { boards: number; cases: number; nonEmpty: number; touchable: number; units: number } {
  const saves = new URL('tests/saves/', REPO_40K);
  let seed = 4242;
  const rand = (n: number): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  const tally = { boards: 0, cases: 0, nonEmpty: 0, touchable: 0, units: 0 };
  for (const f of readdirSync(saves).filter((x) => x.endsWith('.w40ksave'))) {
    let base: O;
    try {
      const r = loadSave(readFileSync(new URL(f, saves)), { codec: nodeGzipCodec }) as O;
      if (!r.ok || r.state?.units === undefined) continue;
      base = r.state;
    } catch {
      continue;
    }
    const planted = cloneValue(base) as O;
    p.plant(planted, rand);
    for (const board of [base, planted]) {
      tally.boards += 1;
      tally.units += Object.keys(board.units).length;
      for (const c of p.cases(board)) {
        const label = `${f} ${board === base ? 'as saved' : 'planted'} ${JSON.stringify(c)}`;
        const s1 = cloneValue(board) as O;
        const full = inPlaceDiffs(s1, (w) => p.run(w, s1, c));
        const live = cloneValue(board) as O;
        const before = JSON.stringify(live.units);
        const touch = p.touchable(live, c);
        tally.touchable += touch.size;
        const part = inPlaceDiffsOn(live, touch, (w) => p.run(w, live, c));
        assert.deepEqual(part, full, label);
        assert.equal(JSON.stringify(live.units), before, `${label}: a live unit was written`);
        tally.cases += 1;
        if (full.length > 0) tally.nonEmpty += 1;
      }
    }
  }
  return tally;
}
