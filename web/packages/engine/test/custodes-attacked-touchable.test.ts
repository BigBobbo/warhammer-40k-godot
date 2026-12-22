// Custodes stratagems onUnitHasAttacked (VIGIL UNENDING / IN AURAMITE CLAD
// ending once the attacker has attacked) copies and diffs only the marker
// holders, and returns nothing when there is none: on every Godot test board,
// as saved and with markers planted (seeded) against random attackers, for
// every unit as the attacker, it gives the full deep-copy diffs of its
// in-place body and never writes a live unit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { cloneValue } from '../src/core/diff.ts';
import { inPlaceDiffs } from '../src/codex/common.ts';
import { FLAG_AURAMITE, FLAG_MINUS_DAMAGE, FLAG_VIGIL, onUnitHasAttacked, onUnitHasAttackedInPlace } from '../src/codex/custodes/stratagems/shooting.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { makeCtx } from './support/stratagem-goldens.ts';
import { REPO_40K } from './support/save-roundtrip.ts';

type O = Record<string, any>;

test('onUnitHasAttacked on the marker holders only gives the full-copy diffs and leaves the live units untouched', () => {
  const saves = new URL('tests/saves/', REPO_40K);
  const ctx = makeCtx({});
  let seed = 99;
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
      const attackers = [ids[rand(ids.length)], ids[rand(ids.length)]];
      const flag = rand(2) === 0 ? FLAG_VIGIL : FLAG_AURAMITE;
      u.flags = { ...(u.flags ?? {}), [flag]: { attackers, prev: rand(3) }, [FLAG_MINUS_DAMAGE]: rand(3) };
    }
    for (const board of [base, planted]) {
      tally.boards += 1;
      for (const a of ['', ...Object.keys(board.units)]) {
        const label = `${f} ${board === base ? 'as saved' : 'planted'} attacker ${a}`;
        const s1 = cloneValue(board) as O;
        const full = a === '' ? [] : inPlaceDiffs(s1, (w) => onUnitHasAttackedInPlace({ ctx, state: s1 } as never, a, w));
        const live = cloneValue(board) as O;
        const before = JSON.stringify(live.units);
        const got = onUnitHasAttacked({ ctx, state: live } as never, a);
        assert.deepEqual(got, full, label);
        assert.equal(JSON.stringify(live.units), before, `${label}: a live unit was written`);
        tally.cases += 1;
        if (full.length > 0) tally.nonEmpty += 1;
        if (!Object.values<O>(board.units).some((u) => Object.hasOwn(u.flags ?? {}, FLAG_VIGIL) || Object.hasOwn(u.flags ?? {}, FLAG_AURAMITE))) tally.noHolder += 1;
      }
    }
  }
  console.log(`custodes attacked touchable: ${JSON.stringify(tally)}`);
  assert.ok(tally.nonEmpty > 20 && tally.noHolder > 0, 'both paths exercised');
});
