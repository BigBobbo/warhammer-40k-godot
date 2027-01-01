// LEADER-WEAPON: an attached character's gun that shares its name with one of the unit's goes by an id of its own in the
// engine ("<character>~<id>"). The AI has to know it by that id too, or the leader never fires it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { test } from 'node:test';
import { createJudge } from '../src/index.ts';
import { aims } from '../src/experts/shooting.ts';
import type { Look } from '../src/experts/types.ts';
import { PX } from '../src/facts/geometry.ts';
import { tableOf } from '../src/facts/table.ts';
import { readWorld } from '../src/facts/world.ts';
import { Rules } from '../src/rules.ts';
import { newRoom } from './support/game.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

// the recorded Shooting phase of the engine's own test of it: Warbikers, here led by a boss with a better Dual Dakkagun
const D = JSON.parse(gunzipSync(readFileSync(new URL('../../engine/test/fixtures/g70-busta-out-of-reach-seq145.json.gz', import.meta.url))).toString()) as Dict;
const BIKERS = 'U_WARBIKERS_B';
const X = 'U_ALLARUS_CUSTODIANS_A';

test('a leader\'s gun of the same name and another profile is on the AI\'s card of the unit and among its aims', () => {
  const room = newRoom({ board: 'A', first: 'custodes', seed: 1 });
  const state = structuredClone(D.before.state) as Dict;
  delete state.meta.rules_profile;
  state.meta.rules_profile = (room.state as Dict).meta.rules_profile;
  state.board.terrain_features = [];
  const gun = (state.units[BIKERS].meta.weapons as Dict[]).find((w) => w.name === 'Dual Dakkagun')!;
  const boss = structuredClone(state.units[BIKERS]) as Dict;
  Object.assign(boss, { id: 'BOSS', attached_to: BIKERS });
  boss.meta.weapons = [{ ...gun, attacks: '9', ballistic_skill: '2', strength: '10' }];
  boss.models = [{ ...boss.models.find((m: Dict) => m.id === 'm2'), id: 'm1' }];
  state.units.BOSS = boss;
  state.units[BIKERS].attachment_data = { attached_characters: ['BOSS'] };
  const places: Record<string, [number, number][]> = { [BIKERS]: [[20, 20], [23, 20], [26, 20]], BOSS: [[29, 20]], [X]: [[18, 10], [21, 10]] };
  for (const u of Object.values(state.units) as Dict[]) {
    const p = places[u.id];
    if (!p) u.status = 0;
    u.models.forEach((m: Dict, i: number) => { m.alive = Boolean(p?.[i]); m.position = p?.[i] ? { x: p[i]![0] * PX, y: p[i]![1] * PX } : null; });
  }
  const rules = new Rules(room.ctx.data as never, state as never);
  const world = readWorld(rules.ctx, rules.state as never, tableOf(state.board));
  const b = world.bodies.get(BIKERS)!;
  const own = b.stats.ranged.find((c) => c.unit === 'BOSS')!;
  assert.equal(own.weapon.id, 'BOSS~dual_dakkagun_ranged');
  assert.equal(own.weapon.s, 10);
  const look = { world, seat: state.meta.active_player, offers: [], rules, judge: createJudge(), wide: 1 } as unknown as Look;
  const fired = aims(look, b).filter((a) => a.target.id === X).flatMap((a) => a.models.map((m) => `${a.weapon.id} ${m}`));
  assert.ok(fired.includes('BOSS~dual_dakkagun_ranged BOSS:m1'), fired.join('; '));
});
