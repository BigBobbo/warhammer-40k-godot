// fixed: Y1-6, Y1-7, Y1-8 — Outflank and Beacon measure model CENTRES (Godot SMM; the faithful default), but 01.04:
// "When a rule refers to a model's position in relation to anything else on the battlefield ... measure to or from the
// closest part of that model's base". Cards (40k/data/40kdc/missionCards.json):
//   outflank: "units ... within 6 inches of one or more battlefield edges and not within your territory" (Y1-6; a unit is
//             within when any part of one of its models' bases is — Godot also asked EVERY model to be near an edge)
//   beacon:   "3 VP if the beacon unit is on the battlefield and not within your deployment zone" (Y1-7; Godot reads no
//             status) / "5 VP if it is on the battlefield and not within your territory" (Y1-8)
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { checkUnitsNearBoardEdges, checkUnitOutsideOwnDz, checkUnitOutsideOwnTerritory } from '../src/missions/secondary/conditions.ts';
import type { SmmView } from '../src/missions/secondary/conditions.ts';
import { UnitStatus } from '../src/state/schema.ts';

type Dict = { [key: string]: unknown };
const IN = 40; // px per inch
/** A 32 mm base: 0.63" radius. Positions in inches. */
const model = (x: number, y: number): Dict => ({ id: `m${x}_${y}`, alive: true, base_mm: 32, position: { x: x * IN, y: y * IN } });
const unit = (models: Dict[], extra: Dict = {}): Dict => ({ owner: 1, status: UnitStatus.DEPLOYED, meta: { keywords: ['INFANTRY'] }, flags: {}, models, ...extra });

/** 44x60 board; P1's deployment zone the top 12", so P1's territory is the top half (y <= 30"). */
function view(units: Dict, fixed?: string[]): SmmView {
  return {
    state: {
      meta: fixed ? { rules_profile: { fixed } } : {},
      board: { size: { width: 44, height: 60 }, deployment_zones: [{ player: 1, poly: [{ x: 0, y: 0 }, { x: 44, y: 0 }, { x: 44, y: 12 }, { x: 0, y: 12 }] }, { player: 2, poly: [{ x: 0, y: 48 }, { x: 44, y: 48 }, { x: 44, y: 60 }, { x: 0, y: 60 }] }] },
      units,
    },
    d: {} as never,
    log: () => undefined,
    warn: () => undefined,
  } as SmmView;
}
const OUTFLANK = { count: 1, outside_own_territory: true, edge_inches: 6 };

describe('fixed: Y1-6 (Outflank: bases, any model)', () => {
  test('a base reaching 6" of the left edge, its centre 6.4" away', () => {
    const units = { A: unit([model(6.4, 40)]) };
    assert.equal(checkUnitsNearBoardEdges(view(units), 1, OUTFLANK), false, 'faithful: the centre is 6.4" from the edge');
    assert.equal(checkUnitsNearBoardEdges(view(units, ['Y1-6']), 1, OUTFLANK), true, 'fixed: the base is within 6"');
  });
  test('one model near the edge is enough (a unit is within when one of its models is)', () => {
    const units = { A: unit([model(3, 40), model(20, 40)]) };
    assert.equal(checkUnitsNearBoardEdges(view(units), 1, OUTFLANK), false, 'faithful: every model must be near an edge');
    assert.equal(checkUnitsNearBoardEdges(view(units, ['Y1-6']), 1, OUTFLANK), true);
  });
  test('"not within your territory": a base overhanging the territory line is within it', () => {
    const units = { A: unit([model(3, 30.4)]) };
    assert.equal(checkUnitsNearBoardEdges(view(units), 1, OUTFLANK), true, 'faithful: the centre (30.4") is outside the top half');
    assert.equal(checkUnitsNearBoardEdges(view(units, ['Y1-6']), 1, OUTFLANK), false, 'fixed: part of the base is in the territory');
  });
  test('the opposite-edges tier reads the edges any model touches', () => {
    const units = { A: unit([model(3, 40), model(20, 40)]), B: unit([model(41, 40)]) };
    const p = { opposite_edges: true, edge_inches: 6 };
    assert.equal(checkUnitsNearBoardEdges(view(units), 1, p), false, 'faithful: A is not wholly near an edge');
    assert.equal(checkUnitsNearBoardEdges(view(units, ['Y1-6']), 1, p), true, 'fixed: A (left) and B (right), both outside the territory');
  });
});

describe('fixed: Y1-7 (Beacon 3 VP: deployment zone by bases, on the battlefield)', () => {
  test('a base overhanging the deployment zone edge is within the zone', () => {
    const units = { A: unit([model(20, 12.4)]) };
    assert.equal(checkUnitOutsideOwnDz(view(units), 1, {}), true, 'faithful: the centre is 0.4" outside the zone');
    assert.equal(checkUnitOutsideOwnDz(view(units, ['Y1-7']), 1, {}), false);
    assert.equal(checkUnitOutsideOwnDz(view({ A: unit([model(20, 14)]) }, ['Y1-7']), 1, {}), true, 'fixed: clear of the zone scores');
  });
  test('an embarked beacon unit (a stale model position) is not on the battlefield', () => {
    const units = { A: unit([model(20, 30)], { embarked_in: 'T' }) };
    assert.equal(checkUnitOutsideOwnDz(view(units), 1, {}), true, 'faithful: status not read');
    assert.equal(checkUnitOutsideOwnDz(view(units, ['Y1-7']), 1, {}), false);
  });
});

describe('fixed: Y1-8 (Beacon 5 VP: territory by bases, on the battlefield)', () => {
  test('a base overhanging the territory line is within the territory', () => {
    const units = { A: unit([model(20, 30.4)]) };
    assert.equal(checkUnitOutsideOwnTerritory(view(units), 1, {}), true, 'faithful: the centre is outside the top half');
    assert.equal(checkUnitOutsideOwnTerritory(view(units, ['Y1-8']), 1, {}), false);
    assert.equal(checkUnitOutsideOwnTerritory(view({ A: unit([model(20, 32)]) }, ['Y1-8']), 1, {}), true);
  });
  test('a unit in reserves with a stale position is not on the battlefield', () => {
    const units = { A: unit([model(20, 40)], { status: UnitStatus.IN_RESERVES }) };
    assert.equal(checkUnitOutsideOwnTerritory(view(units), 1, {}), true, 'faithful: status not read');
    assert.equal(checkUnitOutsideOwnTerritory(view(units, ['Y1-8']), 1, {}), false);
  });
  test('each id is its own switch', () => {
    const units = { A: unit([model(20, 30.4)]) };
    assert.equal(checkUnitOutsideOwnTerritory(view(units, ['Y1-7']), 1, {}), true, 'Y1-8 still faithful');
  });
});
