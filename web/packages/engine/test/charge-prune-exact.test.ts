// The charge queries' exact pruning (rules/charge.ts boundedPx / surelyFartherPx, SIM tree 6 perf)
// against the all-pairs measurement it replaces, on real recorded states: the snapshots (every 25th action) of
// the SM / SW games (replay-astartes) and of four codex-free games (replay). For every ordered pair
// of units: chargeMinDistanceToTarget equals the all-pairs minimum of distIn BIT FOR BIT (Object.is),
// and both engagement queries (ChargePhase's and RulesEngine's) equal the all-pairs inEngagementRange.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { chargeMinDistanceToTarget, chargeUnitModels, unitInEngagementRangeForCharge } from '../src/rules/charge.ts';
import { unitInEngagementRange } from '../src/phases/charge/queries.ts';
import { alive, distIn, get, inEngagementRange, modelsOf, unitsOf, ENGAGEMENT_RANGE_INCHES } from '../src/rules/movetypes/common.ts';
import type { Dict } from '../src/rules/movetypes/common.ts';
import { readFixture } from './support/stratagem-goldens.ts';

const FIX = new URL('./fixtures/', import.meta.url);

/** The measurement before the pruning: every alive pair, distIn. */
function allPairsMin(unitId: string, targetId: string, board: Dict): number {
  let min = Infinity;
  for (const model of chargeUnitModels(unitId, board)) {
    if (!alive(model)) continue;
    for (const tm of modelsOf(unitsOf(board)[targetId] ?? {})) if (alive(tm)) min = Math.min(min, distIn(model, tm));
  }
  return min;
}
function allPairsEngaged(unit: Dict, board: Dict, isEnemy: (u: Dict) => boolean): boolean {
  for (const model of modelsOf(unit)) {
    if (!alive(model)) continue;
    for (const enemy of Object.values(unitsOf(board)) as Dict[]) {
      if (!isEnemy(enemy)) continue;
      for (const em of modelsOf(enemy)) if (alive(em) && inEngagementRange(model, em, ENGAGEMENT_RANGE_INCHES)) return true;
    }
  }
  return false;
}

function states(): Array<[string, Dict]> {
  const out: Array<[string, Dict]> = [];
  const files = [
    ...readdirSync(new URL('replay-astartes/', FIX)).filter((f) => f.endsWith('.json.gz')).map((f) => `replay-astartes/${f}`),
    ...readdirSync(new URL('replay/', FIX)).filter((f) => /^(cf_g01|cf_g06|g03|g12)_.*\.json\.gz$/.test(f)).map((f) => `replay/${f}`),
  ];
  for (const f of files) {
    const b = readFixture(new URL(f, FIX));
    // snapshots: {"<action index>": state} (the exporter keeps every 25th).
    for (const [i, snap] of Object.entries((b.snapshots ?? {}) as Record<string, Dict>)) out.push([`${f.split('/')[1].slice(0, 6)}@${i}`, snap]);
  }
  return out;
}

test('charge pruning is exact: min distance (bit for bit) and both engagement queries over every unit pair of recorded states', () => {
  let pairs = 0;
  let engaged = 0;
  let near = 0;
  for (const [label, s] of states()) {
    const ids = Object.keys(unitsOf(s));
    for (const u of ids) {
      const unit = unitsOf(s)[u];
      const owner = get(unit, 'owner', 0);
      for (const t of ids) {
        if (t === u) continue;
        const want = allPairsMin(u, t, s);
        const got = chargeMinDistanceToTarget(u, t, s);
        assert.ok(Object.is(got, want), `${label} ${u} -> ${t}: ${got} != ${want}`);
        pairs++;
        if (want <= 12) near++;
      }
      // ChargePhase._is_unit_in_engagement_range (by current player) and RulesEngine's (by owner).
      const e1 = allPairsEngaged(unit, s, (e) => get(e, 'owner', 0) != owner);
      assert.equal(unitInEngagementRange(s, unit, Number(owner)), e1, `${label} ${u} ChargePhase engagement`);
      const e2 = allPairsEngaged(unit, s, (e) => e.owner !== unit.owner);
      assert.equal(unitInEngagementRangeForCharge(unit, s), e2, `${label} ${u} RulesEngine engagement`);
      if (e1) engaged++;
    }
  }
  assert.ok(pairs > 10000 && near > 500 && engaged > 50, `${pairs} pairs, ${near} within 12", ${engaged} engaged units`);
});
