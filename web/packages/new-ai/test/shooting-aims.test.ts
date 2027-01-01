// What the shooting expert lists, and how good it thinks a volley is: no [ONE SHOT] weapon twice (24.26), and the game's own
// answer about cover (13.08), close quarters (10.06), a target in a fight (17.03) and indirect fire (10.07).
import { gunList } from '@w40k/engine/rules';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { previewAttack } from '@w40k/engine/attack';
import { previewEnv } from '@w40k/engine/preview/shooting';
import { dispatch } from '@w40k/engine/core';
import { createJudge } from '../src/index.ts';
import { aims } from '../src/experts/shooting.ts';
import type { Look } from '../src/experts/types.ts';
import { damageOf } from '../src/facts/attack.ts';
import type { Conditions } from '../src/facts/attack.ts';
import { PX } from '../src/facts/geometry.ts';
import { tableOf } from '../src/facts/table.ts';
import { asTarget, readWorld } from '../src/facts/world.ts';
import { Rules } from '../src/rules.ts';
import { SameDice } from '../src/same-dice.ts';
import { newRoom } from './support/game.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON
type Places = Record<string, readonly (readonly [number, number])[]>;

const room = newRoom({ board: 'A', first: 'custodes', seed: 1, lists: ['sm11e_codex_test', 'multiple_orkasms'] });
const RAIDER = 'U_LAND_RAIDER_A';
const SQUAD = 'U_HEAVY_INTERCESSOR_SQUAD_A';
const LAUNCHERS = 'U_DESOLATION_SQUAD_A';
const [GROTS, WAGON] = ['U_GRETCHIN_A', 'U_GUNWAGON_A'];
/** What they bring here (the list gives them the plain loadout). */
const GEAR: Record<string, string[]> = { [RAIDER]: ['2x Godhammer Lascannon', '1x Twin Heavy Bolter', '1x Storm Bolter', '1x Hunter-killer Missile'], [LAUNCHERS]: ['5x Vengor Launcher'] };
const row = (x: number, y: number, n: number, step = 1.5): [number, number][] => Array.from({ length: n }, (_, i) => [x + i * step, y]);

/** Only these units, their models at these inches, in player 1's Shooting phase. */
function stand(at: Places, unit: string, terrain: Dict[] = [], flags: Record<string, Dict> = {}) {
  const s = structuredClone(room.state) as Dict;
  s.board.terrain_features = terrain;
  for (const id of Object.keys(at)) assert.ok(s.units[id], id);
  for (const u of Object.values(s.units) as Dict[]) {
    const p = at[u.id];
    u.status = p ? 2 : 0;
    u.attached_to = null;
    if (GEAR[u.id]) u.meta.wargear = GEAR[u.id];
    Object.assign(u.flags ??= {}, flags[u.id]);
    u.models.forEach((m: Dict, i: number) => { m.alive = Boolean(p?.[i]); m.position = p?.[i] ? { x: p[i]![0] * PX, y: p[i]![1] * PX } : null; });
  }
  Object.assign(s.meta, { phase: 8, battle_round: 2, active_player: 1 });
  const rules = new Rules(room.ctx.data as never, s as never);
  const world = readWorld(rules.ctx, rules.state as never, tableOf(s.board));
  const look = { world, seat: 1, offers: [], rules, judge: createJudge(), wide: 1 } as unknown as Look;
  const all = aims(look, world.bodies.get(unit)!);
  const env = previewEnv(rules.ctx, rules.state as Dict);
  return {
    all, rules,
    /** The expert's damage for this gun at this unit, what the calculator says under `c`, and the forecast a person sees. */
    look(gun: string, target: string, c: Conditions) {
      const a = all.find((x) => x.weapon.name === gun && x.target.id === target)!;
      assert.ok(a, `${gun} at ${target}: ${all.map((x) => `${x.weapon.name} at ${x.target.id}`)}`);
      const shown = previewAttack(env, unit, target, a.weapon.id, rules.state as Dict, {}) as Dict;
      const guns = gunList(rules.state as Dict, unit, a.weapon.id, a.models).length; // every copy a model carries fires
      return { mean: a.damage.mean, guns, should: damageOf(a.weapon, guns, asTarget(a.target), c).mean, plain: damageOf(a.weapon, guns, asTarget(a.target)).mean, shown };
    },
  };
}
const near = (a: number, b: number, why: string): void => assert.ok(Math.abs(a - b) < 1e-9, `${why}: ${a} and ${b}`);
const area = (x0: number, y0: number, x1: number, y1: number, category = 'light'): Dict => ({ id: `area${x0}-${y0}`, type: 'ruins', piece_class: 'area', category, polygon: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => ({ x: x! * PX, y: y! * PX })), walls: [] });

// 24.26: "Each weapon with this ability can only be selected to make attacks with once per battle."
test('a [ONE SHOT] weapon that was fired is no longer listed, the other guns are', () => {
  const at: Places = { [RAIDER]: [[20, 20]], [WAGON]: [[20, 36]] };
  const guns = (flags: Dict): string[] => stand(at, RAIDER, [], { [RAIDER]: flags }).all.map((a) => a.weapon.name).sort();
  const before = guns({});
  const missile = stand(at, RAIDER).all.find((a) => a.weapon.oneShot)!;
  assert.equal(missile.weapon.name, 'Hunter-killer Missile');
  const fired = { one_shot_fired: { m1: [missile.weapon.id] } };
  assert.deepEqual(guns(fired), before.filter((n) => n !== missile.weapon.name));
  assert.ok(before.length > 2);
  // the engine allows every gun that is still listed, and not the missile
  const g = stand(at, RAIDER, [], { [RAIDER]: fired });
  const refused = (weapon_id: string): string | null => g.rules.refusal({ type: 'SHOOT', actor_unit_id: RAIDER, player: 1, payload: { assignments: [{ weapon_id, target_unit_id: WAGON, model_ids: ['m1'] }] } });
  for (const a of g.all) assert.equal(refused(a.weapon.id), null);
  assert.match(String(refused(missile.weapon.id)), /one shot|already/i);
});

// 13.08: "Each time a ranged attack targets a unit that has the benefit of cover against it, worsen the BS characteristic of that attack by 1."
test('cover counts against the models that see the target in cover', () => {
  const at: Places = { [SQUAD]: row(20, 20, 5), [GROTS]: row(18, 32, 10) };
  const still = { [SQUAD]: { remained_stationary: true } }; // [HEAVY]: +1 to hit, before and after
  const open = stand(at, SQUAD, [], still).look('Heavy Bolt Rifle', GROTS, { half: true, hit: 1 });
  near(open.mean, open.should, 'in the open');
  const inside = stand(at, SQUAD, [area(16, 30, 36, 34)], still).look('Heavy Bolt Rifle', GROTS, { half: true, hit: 1, cover: true });
  assert.equal(inside.shown.cover_fraction, 1);
  near(inside.mean, inside.should, 'in a terrain area');
  assert.ok(inside.mean < open.mean);
  // a ruin half in the way of the first of them only
  const two: Places = { [SQUAD]: [[10, 20], ...row(18, 20, 4)], [GROTS]: row(20, 32, 2, 1) };
  const ruin = area(13, 25.8, 15.2, 26.2, 'dense');
  const some = stand(two, SQUAD, [ruin], still).look('Heavy Bolt Rifle', GROTS, { half: true, hit: 1 });
  const worse = stand(two, SQUAD, [], still).look('Heavy Bolt Rifle', GROTS, { half: true, hit: 1, cover: true });
  const part = Number(some.shown.cover_fraction);
  assert.ok(part > 0 && part < 1, `covered from ${part}`);
  near(some.mean, some.should * (1 - part) + worse.should * part, 'from some of the models');
});

// 10.06: "Unless that attack is made with a [CLOSE-QUARTERS] weapon and targets a unit your unit is engaged with, subtract 1 from the hit roll."
test('-1 to hit for a vehicle in a fight; 17.03: and at a vehicle that is in one', () => {
  const far = row(12, 36, 10);
  const free = stand({ [RAIDER]: [[20, 20]], [GROTS]: far }, RAIDER).look('Storm Bolter', GROTS, {});
  near(free.mean, free.should, 'free');
  const locked = stand({ [RAIDER]: [[20, 20]], [GROTS]: far, U_STORMBOYZ_A: [[20, 22.5]] }, RAIDER).look('Storm Bolter', GROTS, { hit: -1 });
  assert.equal(locked.shown.hit_modifier, -1);
  near(locked.mean, locked.should, 'locked in a fight');
  const wagon: Places = { [RAIDER]: [[20, 20]], [WAGON]: [[20, 40]] };
  const alone = stand(wagon, RAIDER).look('Godhammer Lascannon', WAGON, {});
  assert.equal(alone.guns, 2, 'the Land Raider has two Godhammer lascannons');
  near(alone.mean, alone.should, 'wagon on its own');
  const fought = stand({ ...wagon, [SQUAD]: [[20, 45.5]] }, RAIDER).look('Godhammer Lascannon', WAGON, { hit: -1 });
  assert.equal(fought.shown.hit_modifier, -1);
  near(fought.mean, fought.should, 'wagon in a fight');
  assert.ok(fought.mean < alone.mean);
});

// 10.07: "An unmodified hit roll of 1-5 fails, unless your unit remained stationary this turn and the target is visible to one or
// more friendly units, in which case an unmodified hit roll of 1-3 fails instead." And the target has the benefit of cover.
test('indirect fire at a unit nobody sees hits on a 6, with a spotter and standing still on a 4', () => {
  const at: Places = { [LAUNCHERS]: row(18, 10, 5, 2), [GROTS]: row(18, 40, 10) };
  const wall = [area(4, 24, 40, 28, 'dense')];
  const still = { [LAUNCHERS]: { remained_stationary: true } };
  const seen = stand(at, LAUNCHERS, [], still).look('Vengor Launcher', GROTS, { hit: 1 }); // [HEAVY]
  near(seen.mean, seen.should, 'in sight');
  const blind = stand(at, LAUNCHERS, wall).look('Vengor Launcher', GROTS, { sixes: true });
  near(blind.mean, blind.should, 'nobody sees them');
  assert.ok(blind.mean < seen.mean / 2);
  const alone = stand(at, LAUNCHERS, wall, still).look('Vengor Launcher', GROTS, { sixes: true });
  near(alone.mean, alone.should, 'standing still, no spotter');
  const spotted = stand({ ...at, [RAIDER]: [[20, 54]] }, LAUNCHERS, wall, still).look('Vengor Launcher', GROTS, { failTo: 3, cover: true, hit: 1 });
  near(spotted.mean, spotted.should, 'standing still with a spotter');
  assert.ok(spotted.mean > alone.mean && spotted.mean < seen.mean);
});

/** The dice of an imagined turn, and the saves it rolled against one gun. */
class Watched extends SameDice {
  readonly saves: number[] = [];
  readonly gun: string;
  constructor(seed: number, gun: string) { super(seed); this.gun = gun; }
  override forGun(...a: Parameters<SameDice['forGun']>): ReturnType<SameDice['forGun']> {
    const rng = super.forGun(...a);
    if (a[1] !== 'saves' || a[3] !== this.gun) return rng;
    const draw = rng.randi.bind(rng); // one number seeds the saves of a volley
    rng.randi = () => { const r = draw(); this.saves.push(r); return r; };
    return rng;
  }
}

test('in an imagined turn a gun rolls the same dice at the same target, and so do the saves, whatever the other guns do', () => {
  const [SPEEDER, NOBZ] = ['U_STORM_SPEEDER_HAMMERSTRIKE_A', 'U_MEGANOBZ_A'];
  const at: Places = { [SPEEDER]: [[20, 20]], [NOBZ]: row(16, 34, 3, 2.5), [WAGON]: [[32, 24]] };
  const gun = (weapon_id: string, target_unit_id: string): Dict => ({ weapon_id, target_unit_id, model_ids: ['m1'] });
  const mine = 'krakstorm_grenade_launchers_ranged';
  /** The dice of its grenade launchers at the Meganobz and the saves against them, with the missiles at `other` as well. */
  const roll = (other: string | null, missilesFirst = false, seed = 9): Dict => {
    const { rules } = stand(at, SPEEDER);
    const dice = new Watched(seed, 'Krakstorm Grenade Launchers');
    rules.ctx.seeds = dice;
    const play = (a: Dict): Dict => { dice.about('2-1', a); const r = dispatch(rules.ctx, rules.state, a as never) as Dict; assert.ok(r.success, r.error); return r.result; };
    const plan = [gun(mine, NOBZ), ...(other ? [gun('hammerstrike_missile_launcher_ranged', other)] : [])];
    const shot = play({ type: 'SHOOT', actor_unit_id: SPEEDER, player: 1, payload: { assignments: missilesFirst ? plan.reverse() : plan } }).dice as Dict[];
    while ((rules.state as Dict).phase_state.shooting?.pending_save_data?.length > 0) play({ type: 'ALLOCATE_SAVES', player: 2, payload: {} });
    const i = shot.findIndex((d) => d.context === 'to_hit' && d.weapon_id === mine);
    return { hit: shot[i]!.rolls_raw, wound: shot[i + 1]!.rolls_raw, saves: dice.saves };
  };
  const alone = roll(null);
  assert.ok(alone.hit.length > 0 && alone.wound.length > 0 && alone.saves.length > 0, JSON.stringify(alone));
  for (const [other, first] of [[WAGON, false], [WAGON, true], [NOBZ, false], [NOBZ, true]] as const) assert.deepEqual(roll(other, first), alone, `missiles at ${other}${first ? ', first' : ''}`);
  assert.notDeepEqual(roll(null, false, 10), alone, 'other dice');
});
