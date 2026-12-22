// RulesEngine.get_grenade_eligible_targets port (src/rules/grenade-targets.ts):
// centre-to-centre within 8" (320 px, float32), enemy, not an attached
// character, an alive model, models at (0, 0) / without a position skipped,
// board order, display_name before name. The AI's grenade decisions over the
// codex-free games (web/packages/ai/test/shooting-oracle.test.ts) use it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getGrenadeEligibleTargets } from '../src/rules/grenade-targets.ts';

const m = (x: number, y: number, alive = true) => ({ position: { x, y }, alive });

test('get_grenade_eligible_targets: range, ownership, attachment, alive, zero positions, names', () => {
  const board = {
    units: {
      A: { owner: 1, models: [m(100, 100), m(0, 0)] },
      E1: { owner: 2, meta: { display_name: 'Boyz Alpha', name: 'Boyz' }, models: [m(100, 420), m(900, 900, false)] },
      E2: { owner: 2, meta: { name: 'Nobz' }, models: [m(100, 421)] },
      E3: { owner: 2, attached_to: 'E1', models: [m(100, 110)] },
      E4: { owner: 2, models: [m(100, 120, false)] },
      E5: { owner: 2, models: [{ alive: true }, m(0, 0)] },
      F: { owner: 1, models: [m(100, 101)] },
    },
  };
  assert.deepEqual(getGrenadeEligibleTargets('A', board), [{ unit_id: 'E1', unit_name: 'Boyz Alpha', model_count: 1 }]);
  assert.deepEqual(getGrenadeEligibleTargets('nope', board), []);
});
