// Found by the referee with made-up fight weights, seed 31700021: 12.08 "Objective Consolidation: Otherwise, if ..." is only
// for a unit that is not engaged and has no enemy unit within 3"; the fight model's list offered it next to the enemy.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createBrain, FIRST_TEAM } from '../src/index.ts';
import type { Look } from '../src/index.ts';
import { quickMovement } from '../src/experts/movement.ts';
import { fightIdeas } from '../src/experts/fight.ts';
import type { FightIdea } from '../src/experts/fight.ts';
import { fightPlan } from '../src/acts/fight.ts';
import { PX } from '../src/facts/geometry.ts';
import { bodyGap, engaged } from '../src/facts/threat.ts';
import { newRoom } from './support/game.ts';

function lists(seed: number, unit: string, seat: 1 | 2): { look: Look; ideas: FightIdea[] } {
  const state = JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/fight-consolidate-${seed}.json.gz`, import.meta.url))).toString()) as never;
  const { ctx } = newRoom({ board: 'A', first: 'custodes', seed }, true);
  let found: { look: Look; ideas: FightIdea[] } | null = null;
  const fight = { ...FIRST_TEAM.fight, suggest(look: Look) { found ??= { look, ideas: fightIdeas(look, look.world.bodies.get(unit)!, 'CONSOLIDATE') }; return FIRST_TEAM.fight.suggest(look); } };
  createBrain({ data: ctx.data as never, seat, seed: 1, experts: { movement: quickMovement(), fight } }).next(state);
  assert.ok(found, 'the fight expert was asked');
  return found;
}

// 31700016 and 31700027: an oval base, the enemy 3" away by the rules and a hair more by our own measure
for (const [seed, unit] of [[31700021, 'U_THUNDERWOLF_CAVALRY_C'], [31700016, 'U_SHIELD_CAPTAIN_ON_DAWNEAGLE_JETBIKE_B'], [31700027, 'U_MORKANAUT_C']] as const) {
  test(`no objective consolidation next to an enemy (12.08), seed ${seed}`, () => {
    const { look, ideas } = lists(seed, unit, 2);
    const b = look.world.bodies.get(unit)!;
    assert.ok([...look.world.bodies.values()].some((e) => e.owner !== b.owner && e.where === 'table' && (engaged(b, e) || bodyGap(b, e) <= 3.15 * PX)), 'an enemy is near');
    assert.deepEqual(ideas.filter((i) => i.plan.objective).map((i) => i.plan.objective), []);
  });
}

test('a strike where only the attached character strikes is the move of the whole unit, as on the model\'s list', () => {
  const look = { world: { bodies: new Map([['SQUAD', { id: 'SQUAD', parts: ['SQUAD', 'LEADER'], stats: { melee: [] } }]]) }, rules: { state: { units: { LEADER: { models: [{ id: 'm1' }] } } } } } as unknown as Look;
  const option = { by: 'fight', label: 'x', outcomes: [], actions: [{ type: 'ASSIGN_ATTACKS', unit_id: 'LEADER', target_id: 'FOE', weapon_id: 'w', attacking_models: ['0'] }] };
  assert.equal(fightPlan(option, look)!.unit, 'SQUAD');
});
