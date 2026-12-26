// GODOT DEFECT Y4-19 (copied; fixed behind the switch). RulesEngine.validate_shoot checks the target with
// _check_target_visibility, which passes when ANY model of the shooting unit is in range / LoS of the target, not the
// models carrying the weapon. So a weapon whose bearers are all out of reach is accepted (the AI's SHOOT, a human's
// ASSIGN_TARGET), the resolution's per-model safety net then drops every bearer (0 attacks), and the unit is marked shot.
// The board checks per bearer (getEligibleShooterModels) and says it can't fire: the board and the engine disagreed.
// Fixed: 04.02 / 10.03 a model shoots a weapon only at a target within that weapon's range of it and visible to it; an
// assignment with no listed model (none listed: no bearer) able to fire is refused, as the board says.
// State: human-game --active (g70, P1 Orks human, faithful) seq 145: Warbikers Beta's only Dual Kombi-rokkit – Busta
// Rokkit bearer (m1) is 24.42" from Allarus Custodians (range 24"); Warbikers m3 (Dual Dakkagun) is within 24".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { engineContextFor } from '../src/replay/index.ts';
import { dispatch } from '../src/core/pipeline.ts';
import { SeedSource } from '../src/rng/index.ts';
import { splitFireOptions } from '../src/preview/shooting.ts';
import { cloneValue } from '../src/core/diff.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- dumped state JSON
type Obj = { [k: string]: any };
const D = JSON.parse(gunzipSync(readFileSync(new URL('fixtures/g70-busta-out-of-reach-seq145.json.gz', import.meta.url))).toString()) as Obj;
const U = 'U_WARBIKERS_B';
const T = 'U_ALLARUS_CUSTODIANS_A';
const W = 'dual_kombi_rokkit___busta_rokkit_ranged';

function game(fixed: boolean): { ctx: ReturnType<typeof engineContextFor>; state: Obj } {
  const state = cloneValue(D.before.state) as Obj;
  if (fixed) state.meta.rules_profile = { fixed: ['Y4-19'] };
  const ctx = engineContextFor({ initialState: cloneValue(state) } as never, { seeds: new SeedSource({ testModeSeed: 4070, counter: 0 }) } as never);
  ctx.windowDecider = { decide: () => ({ use: false }) } as never;
  return { ctx, state };
}

test('the state: the only Busta Rokkit bearer is out of range (24.42" vs 24"); the board\'s per-bearer check refuses it', () => {
  const { ctx, state } = game(false);
  assert.deepEqual(D.aiAction.payload.assignments, [{ weapon_id: W, target_unit_id: T, model_ids: ['m1'] }]);
  const sp = splitFireOptions(ctx, state, U, W, T); // the board's weaponAssign query
  assert.deepEqual(sp.bearers, ['m1']);
  assert.deepEqual(sp.eligible_remaining, []);
  assert.deepEqual(sp.reasons, { m1: 'out_of_range' });
  assert.ok(sp.distances_inches.m1 > 24 && sp.distances_inches.m1 < 24.5, String(sp.distances_inches.m1));
});

test('GODOT DEFECT Y4-19 (faithful): the AI\'s SHOOT is accepted; the shot makes 0 attacks and the unit is marked shot', () => {
  const { ctx, state } = game(false);
  const v = ctx.registry.get(Number(state.meta.phase))!.validate(ctx, state as never, D.aiAction) as Obj;
  assert.equal(v.valid, true, JSON.stringify(v));
  const r = dispatch(ctx, state as never, cloneValue(D.aiAction) as never) as Obj;
  assert.ok(r.success, r.error);
  assert.deepEqual(r.result?.dice ?? [], [], 'no dice: every bearer dropped');
  assert.equal(state.units[U].flags.has_shot, true);
});

test('Y4-19 fixed: the SHOOT and the human\'s ASSIGN_TARGET are refused (no bearer can fire); a reachable weapon still validates', () => {
  const { ctx, state } = game(true);
  const h = ctx.registry.get(Number(state.meta.phase))!;
  const v = h.validate(ctx, state as never, D.aiAction) as Obj;
  assert.equal(v.valid, false);
  assert.match(String((v.errors ?? []).join(' ')), /Busta Rokkit can't fire on 'Allarus Custodians' — no model carrying it is in range \/ line of sight/);
  // the same weapon assigned with no model ids: the bearers (m1 only) are asked
  const none = { ...D.aiAction, payload: { assignments: [{ weapon_id: W, target_unit_id: T, model_ids: [] }] } };
  assert.equal((h.validate(ctx, state as never, none) as Obj).valid, false);
  // m3's Dual Dakkagun (18") — the board offers whatever it can reach; that assignment is unaffected
  const dakka = { ...D.aiAction, payload: { assignments: [{ weapon_id: 'dual_dakkagun_ranged', target_unit_id: T, model_ids: ['m2', 'm3'] }] } };
  const vd = h.validate(ctx, state as never, dakka) as Obj;
  const faithfulVd = game(false);
  const vdf = faithfulVd.ctx.registry.get(Number(faithfulVd.state.meta.phase))!.validate(faithfulVd.ctx, faithfulVd.state as never, dakka) as Obj;
  assert.equal(vd.valid, vdf.valid, `fixed ${JSON.stringify(vd)} faithful ${JSON.stringify(vdf)}`);
});
