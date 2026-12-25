// SMAbilitiesB.onUnitHasShot (Special-issue Optics expiring once the unit has
// shot) copies and diffs only the Optics flag holders, and returns nothing when
// there is none: on every Godot test board, as saved and with Optics flags
// planted (seeded), for every unit as the shooter, it gives the full deep-copy
// diffs of its in-place body and never writes a live unit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { cloneValue } from '../src/core/diff.ts';
import { inPlaceDiffs } from '../src/codex/common.ts';
import { F_OPTICS_COVER, F_OPTICS_DET } from '../src/codex/space_marines/abilities-b-core.ts';
import { onUnitHasShot, onUnitHasShotInPlace } from '../src/codex/space_marines/abilities-b.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { makeCtx } from './support/stratagem-goldens.ts';
import { REPO_40K } from './support/save-roundtrip.ts';

type O = Record<string, any>;

test('onUnitHasShot on the Optics holders only gives the full-copy diffs and leaves the live units untouched', () => {
  const saves = new URL('tests/saves/', REPO_40K);
  const ctx = makeCtx({});
  let seed = 7;
  const rand = (n: number): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  const tally = { boards: 0, cases: 0, nonEmpty: 0, noHolder: 0 };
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
    const ids = Object.keys(planted.units);
    for (let i = 0; i < 4 && ids.length > 0; i++) {
      const u = planted.units[ids[rand(ids.length)]];
      u.flags = { ...(u.flags ?? {}), ...(rand(2) === 0 ? { [F_OPTICS_COVER]: true } : { [F_OPTICS_DET]: { by: ids[rand(ids.length)] } }) };
    }
    for (const board of [base, planted]) {
      tally.boards += 1;
      const holders = Object.values<O>(board.units).some((u) => Object.hasOwn(u.flags ?? {}, F_OPTICS_COVER) || Object.hasOwn(u.flags ?? {}, F_OPTICS_DET));
      for (const a of ['', ...Object.keys(board.units)]) {
        const label = `${f} ${board === base ? 'as saved' : 'planted'} shooter ${a}`;
        const s1 = cloneValue(board) as O;
        const full = a === '' ? [] : inPlaceDiffs(s1, (w) => onUnitHasShotInPlace({ ctx, state: s1 } as never, a, w, []));
        const live = cloneValue(board) as O;
        const before = JSON.stringify(live.units);
        assert.deepEqual(onUnitHasShot({ ctx, state: live } as never, a), full, label);
        assert.equal(JSON.stringify(live.units), before, `${label}: a live unit was written`);
        tally.cases += 1;
        if (full.length > 0) tally.nonEmpty += 1;
        if (!holders) tally.noHolder += 1;
      }
    }
  }
  console.log(`sm optics shot touchable: ${JSON.stringify(tally)}`);
  assert.ok(tally.nonEmpty > 20 && tally.noHolder > 0, 'both paths exercised');
});
