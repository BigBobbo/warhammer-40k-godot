// What the fight expert puts up for a unit picked to fight: 12.06 "Your unit can make one additional pile-in move, then
// fights", also when it is engaged already; 12.01 "you have to fight with all units that can"; 04.02 "Each target must be
// engaged with the model that has that weapon".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startPhase } from '@w40k/engine/core';
import { newRoom } from './support/game.ts';
import { Rules } from '../src/rules.ts';
import { readWorld } from '../src/facts/world.ts';
import { tableOf } from '../src/facts/table.ts';
import { PX } from '../src/facts/geometry.ts';
import { createJudge } from '../src/judge/index.ts';
import { createPlacement } from '../src/placement/index.ts';
import { fightExpert } from '../src/experts/fight.ts';
import type { Look, Option } from '../src/experts/types.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON
const US = 'U_PROSECUTOR_SQUAD_A';
const BOYZ = 'U_STORMBOYZ_A';
const room = newRoom({ board: 'A', first: 'custodes', seed: 1 });
const fresh = structuredClone(room.state) as Dict;

/** Our squad is picked to fight; the spots are in inches. `overrun`: it was not engaged when the Fight step began. */
function picked(spots: Record<string, ReadonlyArray<readonly [number, number]>>, overrun: boolean): Look {
  const s = structuredClone(fresh);
  for (const u of Object.values(s.units) as Dict[]) {
    const at = spots[u.id] ?? [];
    u.status = at.length > 0 ? 2 : 0;
    u.attached_to = null;
    u.models.forEach((m: Dict, i: number) => { m.alive = i < at.length; m.position = at[i] ? { x: at[i][0] * PX, y: at[i][1] * PX } : null; });
  }
  s.board.terrain_features = [];
  s.meta.phase = 10; s.meta.battle_round = 2; s.meta.active_player = Number(s.units[US].owner);
  const rules = new Rules(room.ctx.data as never, s as never);
  startPhase(rules.ctx, s as never);
  const L = s.phase_state.fight;
  Object.assign(L, { pile_in_step_11e: 2, active_fighter_id: US, overrun_pile_in_unit_11e: overrun ? US : '' });
  const offers = (rules.ctx.registry.get(10) as unknown as { availableActions(c: unknown, x: unknown): Dict[] }).availableActions(rules.ctx, s);
  const world = readWorld(rules.ctx, s as never, tableOf(s.board), undefined, true);
  return { seat: s.meta.active_player, world, rules, judge: createJudge(), place: createPlacement(rules, world), offers, wide: 1, random: () => 0.5 };
}
const kinds = (os: readonly Option[]): string[] => [...new Set(os.map((o) => String(o.actions[0].type)))].sort();
/** One of ours at the enemy, two behind it out of reach. */
const LATE = { [US]: [[20, 20], [21.5, 21.5], [18.5, 21.5]], [BOYZ]: [[20, 17.4], [18.4, 17.4]] } as const;

test('an overrun unit that is engaged already: strike now, or pile in first and strike with more', () => {
  const look = picked(LATE, true);
  assert.ok(look.offers.some((a) => a.type === 'PILE_IN'), 'the engine offers the extra pile-in');
  const own = fightExpert.suggest(look);
  assert.deepEqual(kinds(own), ['ASSIGN_ATTACKS', 'PILE_IN']);
  for (const o of own) assert.equal(look.rules.rehearse(o.actions).ok, true, `${o.label}: ${look.rules.rehearse(o.actions).error}`);
  // and it is worth more, because more of them strike
  const worth = (o: Option): number => o.outcomes.reduce((n, x) => n + x.p * (look.judge.winChance(x.world, look.seat) + (x.bonus ?? 0)), 0);
  const top = (t: string): number => Math.max(...own.filter((o) => o.actions[0].type === t).map(worth));
  assert.ok(top('PILE_IN') > top('ASSIGN_ATTACKS'), `${top('PILE_IN')} against ${top('ASSIGN_ATTACKS')}`);
});

test('a unit that can strike is never told to strike nobody', () => {
  const look = picked(LATE, false);
  assert.deepEqual(kinds(fightExpert.suggest(look)), ['ASSIGN_ATTACKS']);
  assert.match(String(look.rules.refusal({ type: 'SKIP_UNIT', unit_id: US, player: look.seat })), /must fight/);
});

test('each model is sent at an enemy it stands at, and the engine takes the orders', () => {
  const look = picked({ [US]: [[20, 20], [21.9, 20], [23.8, 20]], [BOYZ]: [[19, 17.6]], U_BOYZ_E: [[25, 17.6]] }, false);
  const own = fightExpert.suggest(look);
  assert.ok(own.length > 0);
  for (const o of own) assert.equal(look.rules.rehearse(o.actions).ok, true, `${o.label}: ${look.rules.rehearse(o.actions).error}`);
});
