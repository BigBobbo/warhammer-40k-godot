// codex/common.ts unitDistanceInches prunes far model pairs (each model prepared once; a pair whose
// centre distance minus both circumradii is past the running best is not measured; Y5's proof in
// rules/charge.ts). Checked BIT FOR BIT (Object.is) against the all-pairs measurement it replaces,
// for every ordered pair of units in the recorded snapshots (SM / SW games + four codex-free games),
// plus Custodes-style threshold questions answered the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { unitDistanceInches } from '../src/codex/common.ts';
import { modelDistancePxState } from '../src/rules/state-geometry.ts';
import { readFixture } from './support/stratagem-goldens.ts';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
const FIX = new URL('./fixtures/', import.meta.url);
const PX_PER_INCH = 40.0;

/** The measurement before the pruning (codex/common.ts as it was). */
function allPairs(a: Dict, b: Dict): number {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Object.keys(a).length === 0 || Object.keys(b).length === 0) return Infinity;
  let best = Infinity;
  for (const ma of a.models ?? []) {
    if (!(ma.alive ?? true) || ma.position === null || ma.position === undefined) continue;
    for (const mb of b.models ?? []) {
      if (!(mb.alive ?? true) || mb.position === null || mb.position === undefined) continue;
      const d = modelDistancePxState(ma, mb) / PX_PER_INCH;
      if (d < best) best = d;
    }
  }
  return best;
}

function states(): Array<[string, Dict]> {
  const out: Array<[string, Dict]> = [];
  const files = [
    ...readdirSync(new URL('replay-astartes/', FIX)).filter((f) => f.endsWith('.json.gz')).map((f) => `replay-astartes/${f}`),
    ...readdirSync(new URL('replay/', FIX)).filter((f) => /^(cf_g01|cf_g06|g03|g12)_.*\.json\.gz$/.test(f)).map((f) => `replay/${f}`),
  ];
  for (const f of files) {
    const b = readFixture(new URL(f, FIX));
    for (const [i, snap] of Object.entries((b.snapshots ?? {}) as Record<string, Dict>)) out.push([`${f.split('/')[1].slice(0, 6)}@${i}`, snap]);
  }
  return out;
}

test('codex unitDistanceInches pruning is exact: bit for bit over every unit pair of recorded states', () => {
  let pairs = 0;
  let near = 0;
  for (const [label, s] of states()) {
    const units = (s.units ?? {}) as Dict;
    const ids = Object.keys(units);
    for (const u of ids) {
      for (const t of ids) {
        if (t === u) continue;
        const want = allPairs(units[u], units[t]);
        const got = unitDistanceInches(units[u], units[t]);
        assert.ok(Object.is(got, want), `${label} ${u} -> ${t}: ${got} != ${want}`);
        pairs++;
        if (want <= 12) near++;
      }
    }
  }
  assert.ok(pairs > 10000 && near > 500, `${pairs} pairs, ${near} within 12"`);
});

test('codex unitDistanceInches: empty / unplaced / dead units give Infinity as before', () => {
  const m = (x: number, y: number, extra: Dict = {}): Dict => ({ alive: true, base_mm: 32, base_type: 'circular', position: { x, y }, ...extra });
  const a = { models: [m(100, 100)] };
  assert.equal(unitDistanceInches({}, a), Infinity);
  assert.equal(unitDistanceInches(a, { models: [m(0, 0, { alive: false })] }), Infinity);
  assert.equal(unitDistanceInches(a, { models: [{ alive: true, base_mm: 32, position: null }] }), Infinity);
  assert.ok(Object.is(unitDistanceInches(a, { models: [m(500, 100)] }), allPairs(a, { models: [m(500, 100)] })));
});
