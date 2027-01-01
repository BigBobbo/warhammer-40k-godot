// GUN-COPIES (.llm/defect-fix-plan.md): every copy of a gun a model carries fires (04.01, 04.02), counted in dice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { engineContextFor } from '../src/replay/index.ts';
import { dispatch } from '../src/core/pipeline.ts';
import { SeedSource } from '../src/rng/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import { FIXED_DEFECT_IDS } from '../src/engine/defects.ts';
import { aggregateForecast, planBulkAssign, previewEnv, splitFireOptions, weaponRows } from '../src/preview/shooting.ts';
import { expandGunCopies, gunCopies } from '../src/rules/gun-copies.ts';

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

const W = 'big_shoota_ranged';
/** Big shoota: A3, Rapid Fire 2, range 36": the Battlewagon ("4x Big shoota") within half range rolls 5 a gun. */
const GUN = 5;
const NEAR: Places = { [WAGON]: [[22, 27]], [X]: [[18, 10], [21, 10]], [Y]: [[25, 10], [28, 10]] };
const hitsAt = (r: Obj): number => ((r.result?.dice ?? []) as Obj[]).filter((d) => d.context === 'to_hit' || d.context === 'hit_roll').reduce((n, d) => n + d.rolls_raw.length, 0);
type Game = ReturnType<typeof game>;
const send = (g: Game, type: string, payload?: Obj): Obj => dispatch(g.ctx, g.state as never, { type, actor_unit_id: WAGON, ...(payload ? { payload } : {}) } as never) as Obj;
const pending = (g: Game): Obj[] => g.state.phase_state.shooting.pending_assignments.map((a: Obj) => [a.target_unit_id, a.model_ids.length]);

test('GODOT DEFECT GUN-COPIES (faithful): "4x Big shoota" rolls one Big shoota', () => {
  assert.equal(hitsAt(game(NEAR, 'GUN-COPIES').shoot(WAGON, [gun(W, X, 'm1')])), GUN);
});

test('GUN-COPIES fixed: a model named once for a gun fires every copy, all at one target', () => {
  assert.equal(hitsAt(game(NEAR).shoot(WAGON, [gun(W, X, 'm1')])), 4 * GUN);
  assert.equal(hitsAt(game(NEAR).shoot(WAGON, [gun(W, X, 'm1', 'm1', 'm1', 'm1')])), 4 * GUN);
});

test('GUN-COPIES fixed: split over targets, each naming is one gun; there is no fifth', () => {
  assert.equal(hitsAt(game(NEAR).shoot(WAGON, [gun(W, X, 'm1', 'm1', 'm1'), gun(W, Y, 'm1')])), 4 * GUN);
  assert.equal(hitsAt(game(NEAR).shoot(WAGON, [gun(W, X, 'm1'), gun(W, Y, 'm1')])), 2 * GUN);
  assert.equal(game(NEAR).shoot(WAGON, [gun(W, X, 'm1', 'm1', 'm1', 'm1'), gun(W, Y, 'm1')]).success, false);
});

test('GUN-COPIES fixed, by clicks: assign, confirm and roll fire all four; the preview and the row count them', () => {
  const g = game(NEAR);
  assert.ok(send(g, 'SELECT_SHOOTER').success);
  assert.equal(weaponRows(g.ctx, g.state, WAGON).find((r) => r.weapon_id === W)!.count, 4);
  assert.ok(send(g, 'ASSIGN_TARGET', gun(W, X, 'm1')).success);
  assert.deepEqual(pending(g), [[X, 4]]);
  const four = aggregateForecast(g.ctx, g.state, WAGON)!.grand_total_dmg;
  assert.ok(send(g, 'CONFIRM_TARGETS').success);
  const r = send(g, 'RESOLVE_SHOOTING');
  assert.ok(r.success, r.error);
  assert.equal(hitsAt(r), 4 * GUN);
  const old = game(NEAR, 'GUN-COPIES');
  send(old, 'SELECT_SHOOTER');
  send(old, 'ASSIGN_TARGET', gun(W, X, 'm1'));
  assert.ok(Math.abs(four - 4 * aggregateForecast(old.ctx, old.state, WAGON)!.grand_total_dmg) < 1e-9, 'four times the damage, not sixteen');
});

test('GUN-COPIES fixed, split fire: the picker counts guns and moves some of them to a second target', () => {
  const g = game(NEAR);
  send(g, 'SELECT_SHOOTER');
  send(g, 'ASSIGN_TARGET', gun(W, X, 'm1'));
  const at = splitFireOptions(g.ctx, g.state, WAGON, W, Y);
  assert.equal(at.total_bearers, 4);
  assert.equal(at.movable.length, 4);
  // what the board's "Move 1" sends: clear, the three that stay, the one that moves
  send(g, 'CLEAR_ASSIGNMENT', { weapon_id: W, target_unit_id: X });
  send(g, 'ASSIGN_TARGET', { ...gun(W, X, 'm1', 'm1', 'm1'), counted: true });
  send(g, 'ASSIGN_TARGET', { ...gun(W, Y, 'm1'), counted: true });
  assert.deepEqual(pending(g), [[X, 3], [Y, 1]]);
  send(g, 'CONFIRM_TARGETS');
  assert.deepEqual(g.state.phase_state.shooting.confirmed_assignments.map((a: Obj) => a.model_ids.length), [3, 1]);
});

test('a squad counts per model, not per name', () => {
  const squad = (wargear: string, carriers: number): Obj => ({ meta: { wargear: [wargear], weapons: [{ name: 'Big shoota', type: 'Ranged' }] }, models: Array.from({ length: 3 }, (_, i) => ({ id: `m${i + 1}`, ...(i < carriers ? {} : { ranged_loadout: [] }) })) });
  assert.equal(gunCopies(squad('3x Big shoota', 3), 'm1', 'Big shoota'), 1);
  assert.equal(gunCopies(squad('6x Big shoota', 3), 'm1', 'Big shoota'), 2);
  assert.equal(gunCopies(squad('6x Big shoota', 2), 'm1', 'Big shoota'), 1, 'not every model carries it: unknown, so one');
  assert.equal(gunCopies(squad('5x Big shoota', 3), 'm1', 'Big shoota'), 1);
});

test('GUN-COPIES: nothing changes for a unit without second copies', () => {
  const g = game(OPEN);
  const plan = [gun('dual_dakkagun_ranged', X, 'm2', 'm3')];
  assert.equal(expandGunCopies(plan, BIKERS, g.state)[0], plan[0]);
});
