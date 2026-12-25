// fixed: Y1-2, Y1-3, Y1-4, Y1-5 — the secondary checks that read "an ENEMY unit ... destroyed" count only the
// opponent's losses (11e mission cards, 40k/data/missionCards.json: no-prisoners "each enemy unit destroyed",
// a-grievous-blow / bring-it-down "enemy MONSTER or VEHICLE unit destroyed", overwhelming-force "an enemy unit that
// was within range of an objective ... destroyed"). Godot (and the faithful default) counts the player's own losses
// too (no owner filter, SMM._check_*: GODOT DEFECT Y1-2..Y1-5). The board helpers read the game's own
// meta.rules_profile (godotDefectOn); the faithful games, goldens and replays have none.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { checkEnemyUnitDestroyedThisTurn, checkInfantryHordeDestroyed, checkMonsterVehicleDestroyed, checkOverwhelmingForce } from '../src/missions/secondary/conditions.ts';
import type { SmmView } from '../src/missions/secondary/conditions.ts';

type Dict = { [key: string]: unknown };

/** P1 checks its missions after a turn in which `destroyed` died (owner 1 = its own units). */
function view(destroyed: Dict[], fixed?: string[]): SmmView {
  return {
    state: { meta: fixed ? { rules_profile: { fixed } } : {} },
    d: { units_destroyed_this_turn: destroyed } as never,
    log: () => undefined,
    warn: () => undefined,
  } as SmmView;
}

const own = { unit_id: 'U_OWN', owner: 1, is_infantry: true, starting_strength: 20, is_monster: true, is_vehicle: false, was_near_objective: true };
const enemy = { unit_id: 'U_ENEMY', owner: 2, is_infantry: true, starting_strength: 20, is_monster: true, is_vehicle: false, was_near_objective: true };

describe('fixed: Y1-2, Y1-3, Y1-4, Y1-5 (owner filter on the enemy-destroyed checks)', () => {
  test('faithful (no rules profile): the player\'s own losses score, as in Godot', () => {
    const v = view([own]);
    assert.equal(checkEnemyUnitDestroyedThisTurn(v, 1), true);
    assert.equal(checkInfantryHordeDestroyed(v, 1, { count: 1 }), true);
    assert.equal(checkMonsterVehicleDestroyed(v, 1, { count: 1 }), true);
    assert.equal(checkOverwhelmingForce(v, 1), true);
  });

  test('fixed: only enemy units count — own losses alone score nothing', () => {
    const v = view([own], ['Y1-2', 'Y1-3', 'Y1-4', 'Y1-5']);
    assert.equal(checkEnemyUnitDestroyedThisTurn(v, 1), false, 'Y1-2 (no-prisoners: "each enemy unit destroyed")');
    assert.equal(checkInfantryHordeDestroyed(v, 1, { count: 1 }), false, 'Y1-3');
    assert.equal(checkMonsterVehicleDestroyed(v, 1, { count: 1 }), false, 'Y1-4 (a-grievous-blow / bring-it-down: enemy MONSTER or VEHICLE)');
    assert.equal(checkOverwhelmingForce(v, 1), false, 'Y1-5 (overwhelming-force: an enemy unit within range of an objective)');
  });

  test('fixed: an enemy loss still scores, and counts once even with own losses beside it', () => {
    const v = view([own, enemy], ['Y1-2', 'Y1-3', 'Y1-4', 'Y1-5']);
    assert.equal(checkEnemyUnitDestroyedThisTurn(v, 1), true);
    assert.equal(checkInfantryHordeDestroyed(v, 1, { count: 1 }), true);
    assert.equal(checkInfantryHordeDestroyed(v, 1, { count: 2 }), false, 'two hordes required: only the enemy one counts');
    assert.equal(checkMonsterVehicleDestroyed(v, 1, { count: 2 }), false);
    assert.equal(checkOverwhelmingForce(v, 1), true);
    // and from the other side: P2's own loss (U_ENEMY) does not score for P2, P1's (U_OWN) does
    assert.equal(checkInfantryHordeDestroyed(v, 2, { count: 2 }), false);
    assert.equal(checkInfantryHordeDestroyed(v, 2, { count: 1 }), true);
  });

  test('each id is its own switch: fixing one leaves the others faithful', () => {
    const v = view([own], ['Y1-2']);
    assert.equal(checkEnemyUnitDestroyedThisTurn(v, 1), false, 'Y1-2 fixed');
    assert.equal(checkOverwhelmingForce(v, 1), true, 'Y1-5 still faithful');
  });
});
