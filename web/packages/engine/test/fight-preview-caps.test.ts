// FightPhase._get_consolidation_distance / _fight_effective_move_cap as preview queries (src/phases/fight/preview.ts),
// the caps FightController reads for its pile-in / consolidation dialogs (bound by the scenario harness).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { fightConsolidationDistance, fightEffectiveMoveCap } from '../src/phases/fight/index.ts';
import type { State } from '../src/core/index.ts';

type Obj = { [k: string]: any };

function board(flags: Obj = {}, abilities: unknown[] = []): State {
  return {
    meta: { phase: 10, active_player: 1, battle_round: 1 },
    players: { '1': { cp: 0 }, '2': { cp: 0 } },
    units: {
      U_A: { id: 'U_A', owner: 1, flags, meta: { name: 'A', keywords: ['INFANTRY'], abilities, stats: { move: 6 } }, models: [{ id: 'm1', alive: true, base_mm: 32, position: { x: 100, y: 100 }, rotation: 0 }] },
    },
  } as unknown as State;
}

test("_get_consolidation_distance: 3\", Drive-by Krumpin' 6\", a larger effect_consolidate_max wins", () => {
  const s = board();
  const ctx = engineContextFor({ initialState: s });
  assert.equal(fightConsolidationDistance(ctx, s, 'U_A'), 3.0);
  const s2 = board({}, [{ name: "Drive-by Krumpin'" }]);
  assert.equal(fightConsolidationDistance(engineContextFor({ initialState: s2 }), s2, 'U_A'), 6.0);
  const s3 = board({ effect_consolidate_max: 5 });
  assert.equal(fightConsolidationDistance(engineContextFor({ initialState: s3 }), s3, 'U_A'), 5.0);
  const s4 = board({ effect_consolidate_max: 2 }, ["Drive-by Krumpin'"]);
  assert.equal(fightConsolidationDistance(engineContextFor({ initialState: s4 }), s4, 'U_A'), 6.0);
  assert.equal(fightConsolidationDistance(ctx, s, 'U_MISSING'), 3.0);
});

test('_fight_effective_move_cap: the base cap, minus the pivot cost when the move turns the model', () => {
  const s = board();
  const ctx = engineContextFor({ initialState: s });
  const u = (s.units as Obj).U_A;
  assert.equal(fightEffectiveMoveCap(ctx, s, u, u.models[0], {}, '0', 4.5), 4.5);
  assert.ok(fightEffectiveMoveCap(ctx, s, u, u.models[0], { '0': 1.0 }, '0', 4.5) <= 4.5);
});
