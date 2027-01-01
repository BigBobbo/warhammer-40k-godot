// GUN-TWICE and HIDDEN-SHOOTER (.llm/defect-fix-plan.md), on a recorded Shooting phase (g70: the Ork player shoots).
// 04.02, for each weapon selected: "Select one enemy unit to be the target of that weapon. Unless otherwise stated, each
// target must be: Visible to the model that has that weapon (06.01). …" 13.09: "While a model is hidden, it can only be
// visible to enemy models that are within its detection range. Unless otherwise stated, a model's detection range is 15"."
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { engineContextFor } from '../src/replay/index.ts';
import { dispatch } from '../src/core/pipeline.ts';
import { SeedSource } from '../src/rng/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import { FIXED_DEFECT_IDS } from '../src/engine/defects.ts';
import { planBulkAssign, previewEnv } from '../src/preview/shooting.ts';
import { getEligibleShooterModels, getEligibleTargets, isModelHidden } from '../src/rules/index-targeting.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- dumped state JSON
type Obj = { [k: string]: any };
const D = JSON.parse(gunzipSync(readFileSync(new URL('fixtures/g70-busta-out-of-reach-seq145.json.gz', import.meta.url))).toString()) as Obj;
const BIKERS = 'U_WARBIKERS_B';
const WAGON = 'U_BATTLEWAGON_A';
const [X, Y] = ['U_ALLARUS_CUSTODIANS_A', 'U_CUSTODIAN_GUARD_C'];
const PX = 40;

type Places = { [unit: string]: readonly (readonly [number, number])[] };
/** Only these units on the table, their models at these inches; new games' rules, or the same with Godot's `defect`. */
function game(at: Places, defect = '', terrain: Obj[] = []): { ctx: ReturnType<typeof engineContextFor>; state: Obj; shoot: (unit: string, assignments: Obj[]) => Obj } {
  const state = cloneValue(D.before.state) as Obj;
  state.meta.rules_profile = { fixed: FIXED_DEFECT_IDS.filter((id) => id !== defect) };
  state.board.terrain_features = terrain;
  state.players['2'].cp = 0; // no stratagem in between
  for (const u of Object.values(state.units) as Obj[]) {
    const p = at[u.id];
    if (!p) u.status = 0;
    u.attached_to = null;
    u.models.forEach((m: Obj, i: number) => { m.alive = Boolean(p?.[i]); m.position = p?.[i] ? { x: p[i]![0] * PX, y: p[i]![1] * PX } : null; });
  }
  const ctx = engineContextFor({ initialState: cloneValue(state) } as never, { seeds: new SeedSource({ testModeSeed: 4070, counter: 0 }) } as never);
  ctx.windowDecider = { decide: () => ({ use: false }) } as never;
  return { ctx, state, shoot: (unit, assignments) => dispatch(ctx, state as never, { type: 'SHOOT', actor_unit_id: unit, payload: { assignments } } as never) as Obj };
}
const gun = (weapon_id: string, target_unit_id: string, ...model_ids: string[]): Obj => ({ weapon_id, target_unit_id, model_ids });
const diceOf = (r: Obj): number => ((r.result?.dice ?? []) as Obj[]).filter((d) => d.context === 'to_hit' || d.context === 'hit_roll').reduce((n, d) => n + d.rolls_raw.length, 0);

const OPEN: Places = { [BIKERS]: [[20, 20], [23, 20], [26, 20]], [WAGON]: [[22, 27]], [X]: [[18, 10], [21, 10]], [Y]: [[25, 10], [28, 10]] };
const DAKKA = 'dual_dakkagun_ranged';

test('GODOT DEFECT GUN-TWICE (faithful): one gun at two targets is accepted and rolls its dice twice', () => {
  const once = diceOf(game(OPEN, 'GUN-TWICE').shoot(BIKERS, [gun(DAKKA, X, 'm2')]));
  const r = game(OPEN, 'GUN-TWICE').shoot(BIKERS, [gun(DAKKA, X, 'm2'), gun(DAKKA, Y, 'm2')]);
  assert.ok(r.success, r.error);
  assert.ok(once > 0);
  assert.equal(diceOf(r), 2 * once);
});

test('GUN-TWICE fixed: the same gun at two targets, or twice at one, is refused with a clear message and nothing is rolled', () => {
  for (const plan of [
    [gun(DAKKA, X, 'm2'), gun(DAKKA, Y, 'm2')],
    [gun(DAKKA, X, 'm2', 'm3'), gun(DAKKA, Y, 'm3')],
    [gun(DAKKA, X, 'm2'), gun(DAKKA, X, 'm2')],
    // two profiles of the one Dual Kombi-rokkit: one weapon, so one target (04.01.03)
    [gun('dual_kombi_rokkit___busta_rokkit_ranged', X, 'm1'), gun('dual_kombi_rokkit___dakkagun_ranged', Y, 'm1')],
  ]) {
    const g = game(OPEN);
    const r = g.shoot(BIKERS, plan);
    assert.equal(r.success, false, JSON.stringify(plan));
    assert.match(String(r.error), /^'Dual (Dakkagun|Kombi-rokkit)' of model 'm[123]' is used more than once — each weapon shoots once, at one target$/);
    assert.ok(!g.state.units[BIKERS].flags.has_shot);
  }
});

test('GUN-TWICE fixed: the same gun on different models may have different targets, and so may the guns of one model', () => {
  for (const [unit, plan] of [
    [BIKERS, [gun(DAKKA, X, 'm2'), gun(DAKKA, Y, 'm3'), gun('dual_kombi_rokkit___dakkagun_ranged', Y, 'm1')]],
    [WAGON, [gun('big_shoota_ranged', X, 'm1'), gun('big_shoota_ranged', Y, 'm1')]], // "4x Big shoota"
  ] as const) {
    const r = game(OPEN).shoot(unit, [...plan]);
    assert.ok(r.success, r.error);
  }
  const five = Array.from({ length: 5 }, (_, i) => gun('big_shoota_ranged', i % 2 ? X : Y, 'm1'));
  assert.ok(game(OPEN).shoot(WAGON, five.slice(1)).success, 'four Big shootas, four times');
  assert.equal(game(OPEN).shoot(WAGON, five).success, false, 'there is no fifth');
});

// 04.01.03: a model selects one profile of a weapon; the Warbiker nob's Kombi-rokkit has two.
const KOMBI = ['dual_kombi_rokkit___busta_rokkit_ranged', 'dual_kombi_rokkit___dakkagun_ranged'] as const;

test('GUN-TWICE fixed: two profiles of one gun at one target are refused, in one SHOOT and one click at a time', () => {
  const both = KOMBI.map((w) => gun(w, X, 'm1'));
  assert.ok(game(OPEN, 'GUN-TWICE').shoot(BIKERS, both).success, 'faithful: both fire');
  assert.match(String(game(OPEN).shoot(BIKERS, both).error), /used more than once/);
  const g = game(OPEN);
  const send = (type: string, payload?: Obj): Obj => dispatch(g.ctx, g.state as never, { type, actor_unit_id: BIKERS, ...(payload ? { payload } : {}) } as never) as Obj;
  assert.ok(send('SELECT_SHOOTER').success);
  assert.ok(send('ASSIGN_TARGET', both[0]).success);
  const second = send('ASSIGN_TARGET', both[1]);
  assert.equal(second.success, false);
  assert.match(String(second.error), /Another profile of this weapon/);
});

test('GUN-TWICE fixed: "All → target" takes one profile of each gun', () => {
  const ids = (defect: string): string[] => {
    const g = game(OPEN, defect);
    return planBulkAssign(g.ctx, g.state, BIKERS, X, { mode: 'quick_assign', validate: () => true })!.payloads.map((p) => p.weapon_id);
  };
  assert.equal(ids('GUN-TWICE').filter((w) => KOMBI.includes(w as never)).length, 2);
  assert.equal(ids('').filter((w) => KOMBI.includes(w as never)).length, 1);
  assert.ok(ids('').includes(DAKKA));
});

const AREA = { id: 'area', type: 'ruins', piece_class: 'area', category: 'light', polygon: [[4, 8], [12, 8], [12, 12], [4, 12]].map(([x, y]) => ({ x: x! * PX, y: y! * PX })), walls: [] };
/** Two Custodians in light terrain; m2 of the Warbikers is within 15" of them, m3 (in range of its 18" gun with a line of sight) is not. */
const HIDING: Places = { [BIKERS]: [[40, 40], [18, 10], [26, 10]], [Y]: [[6, 10], [8, 10]] };
const who = (g: ReturnType<typeof game>): Obj => getEligibleShooterModels(BIKERS, DAKKA, Y, g.state, previewEnv(g.ctx, g.state).targeting);

test('the place: both bikers are in range, one of them within 15" of the hidden unit', () => {
  const g = game(HIDING, '', [AREA]);
  const d = who(g).distances;
  assert.ok(d.m2 < 15 && d.m3 > 15 && d.m3 <= 18, JSON.stringify(d));
  const unit = g.state.units[Y];
  assert.ok(isModelHidden(unit.models[0], unit, g.state, previewEnv(g.ctx, g.state).targeting), 'hidden in light terrain');
  assert.ok(Object.hasOwn(getEligibleTargets(BIKERS, g.state, previewEnv(g.ctx, g.state).targeting), Y), 'm2 sees it, so the unit is listed');
});

test('GODOT DEFECT HIDDEN-SHOOTER (faithful): a model further than 15" from a hidden unit shoots it as well', () => {
  const g = game(HIDING, 'HIDDEN-SHOOTER', [AREA]);
  assert.deepEqual(who(g).eligible, ['m2', 'm3']);
  assert.ok(g.shoot(BIKERS, [gun(DAKKA, Y, 'm3')]).success);
});

test('HIDDEN-SHOOTER fixed: only the model within 15" shoots the hidden unit; in the open, or once it has shot, both do', () => {
  const g = game(HIDING, '', [AREA]);
  assert.deepEqual(who(g).eligible, ['m2']);
  assert.deepEqual(who(g).reasons.m3, 'no_los');
  const alone = game(HIDING, '', [AREA]).shoot(BIKERS, [gun(DAKKA, Y, 'm3')]);
  assert.equal(alone.success, false);
  assert.match(String(alone.error), /no model carrying it is in range \/ line of sight/);
  // the volley of both rolls the dice of the one that sees it
  const one = diceOf(game(HIDING, '', [AREA]).shoot(BIKERS, [gun(DAKKA, Y, 'm2')]));
  assert.ok(one > 0);
  assert.equal(diceOf(g.shoot(BIKERS, [gun(DAKKA, Y, 'm2', 'm3')])), one);
  assert.deepEqual(who(game(HIDING)).eligible, ['m2', 'm3'], 'in the open');
  const seen = game(HIDING, '', [AREA]);
  seen.state.units[Y].flags.last_shot_idx = Number(seen.state.meta.battle_round) * 2;
  assert.deepEqual(who(seen).eligible, ['m2', 'm3'], 'it shot this turn or the turn before');
});
