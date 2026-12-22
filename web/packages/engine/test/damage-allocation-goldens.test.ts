// src/damage against test/fixtures/godot-allocation-damage-goldens.json.gz, written by
//   godot --headless --path 40k -s tools/parity/export_allocation_damage_goldens.gd -- --require-clean --out=<file>
// (gzip -9 -n). Every case: same result, same board mutation, same RNG draws.
// Deadly Demise / transport destruction sections: damage-destruction.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { GodotRng } from '../src/rng/index.ts';
import { createContext } from '../src/engine/index.ts';
import { PhaseRegistry } from '../src/core/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import type { DiceRng } from '../src/rules/dice.ts';
import { buildGroups } from '../src/damage/allocation.ts';
import { computePreferredTargets, groupOrderFor } from '../src/damage/casualty-preference.ts';
import { getModelFnp, getModelFnpVs, getUnitFnp, getUnitFnpVs, getUnitHalfDamage, rollFeelNoPain } from '../src/damage/fnp.ts';
import { applyMortalWounds, applyMortalWoundsToUnit } from '../src/damage/mortal-wounds.ts';
import { resolveHazardousCheck } from '../src/damage/hazardous.ts';
import { resolveAllocationBatch11e } from '../src/damage/allocation-11e.ts';

type O = { [k: string]: any };
export const AD = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-allocation-damage-goldens.json.gz', import.meta.url))).toString('utf8')) as O;

export function recording(seed: number): { rng: DiceRng; calls: unknown[][] } {
  const g = new GodotRng(BigInt(seed));
  const calls: unknown[][] = [];
  return {
    calls,
    rng: {
      rollD6(n: number) { const r = g.rollD6(n); calls.push(['roll_d6', n, r]); return r; },
      randiRange(a: number, b: number) { const r = g.randiRange(a, b); calls.push(['randi_range', a, b, r]); return r; },
      randi() { const r = g.randi(); calls.push(['randi', r]); return r; },
      randf() { const r = g.randf(); calls.push(['randf', r]); return r; },
      randfRange(a: number, b: number) { const r = g.randfRange(a, b); calls.push(['randf_range', a, b, r]); return r; },
    },
  };
}
export const ctxFor = (context: string) => createContext({ registry: new PhaseRegistry([]), seats: { isAi: () => context === 'ai', networked: false } });

test('header: 11e, clean Godot commit, every RNG log complete', () => {
  assert.equal(AD.header.format, 'w40k-allocation-damage-goldens');
  assert.equal(AD.header.edition, 11);
  assert.match(AD.header.git_commit, /^[0-9a-f]{40}$/);
  for (const k of ['mortal_wounds', 'hazardous', 'batch', 'deadly_demise', 'transport_destruction']) {
    assert.ok(AD[k].length > 0, k);
    for (const c of AD[k]) assert.equal(c.rng.log_complete, true, `${k}`);
  }
});

test('casualty preference over every multi-model unit of every army (2 layouts)', () => {
  const ctx = ctxFor('human');
  const bad: string[] = [];
  for (const c of AD.casualty_preference) {
    const unit = c.state.units[c.unit_id];
    const pref = computePreferredTargets(unit, { ctx, state: c.state }, { defender_player: 2 });
    const groups = buildGroups(unit);
    try {
      assert.deepEqual(groups, c.groups);
      assert.deepEqual(pref, c.preferred);
      assert.deepEqual(groupOrderFor(groups, pref), c.group_order);
    } catch {
      bad.push(`${c.army}/${c.unit_id}/${c.layout}: ${JSON.stringify(pref)} vs ${JSON.stringify(c.preferred)}`);
    }
  }
  assert.deepEqual(bad, []);
  assert.ok(AD.casualty_preference.length >= 270);
});

test('FNP over every unit of every army, synthetic variants, roll_feel_no_pain', () => {
  const env = { ctx: ctxFor('human'), state: {} };
  const row = (unit: O): O => ({
    unit_fnp: getUnitFnp(unit, env),
    vs: [getUnitFnpVs(unit, false, false, env), getUnitFnpVs(unit, true, false, env), getUnitFnpVs(unit, false, true, env), getUnitFnpVs(unit, true, true, env)],
    per_model: (unit.models ?? []).map((m: O) => [getModelFnp(unit, m, env), getModelFnpVs(unit, m, true, false, env), getModelFnpVs(unit, m, false, true, env)]),
    half_damage: getUnitHalfDamage(unit),
  });
  // Codex FNP grants (CustodesKatah Aegis of the Emperor / Daughters of the Abyss,
  // SM / SW codex) are codex hooks, no-op in Phase 2: where Godot's conditional
  // value is better than the TS one, the TS value must be the unconditional one
  // (the neutral codex-free answer) and the army must be a codex army.
  const CODEX_ARMIES = /custodes|cus11e|A_C_test|sm11e|space_marines|sw11e|ork11e|orks|battlewagons|recon_stomps/i;
  let exact = 0;
  const codex: string[] = [];
  for (const r of AD.fnp.units) {
    const { army, unit_id, ...want } = r;
    const got = row(AD.armies[army][unit_id]);
    const key = `${army}/${unit_id}`;
    assert.equal(got.unit_fnp, want.unit_fnp, `${key}: unconditional FNP`);
    assert.equal(got.vs[0], want.vs[0], key);
    assert.equal(got.half_damage, want.half_damage, key);
    assert.deepEqual(got.per_model.map((m: number[]) => m[0]), want.per_model.map((m: number[]) => m[0]), `${key}: per-model FNP`);
    if (JSON.stringify(got) === JSON.stringify(want)) { exact++; continue; }
    assert.match(army, CODEX_ARMIES, `${key}: conditional FNP differs outside a codex army`);
    for (let k = 1; k < 4; k++) assert.equal(got.vs[k], got.unit_fnp, `${key}: TS conditional FNP is the codex-free value`);
    codex.push(key);
  }
  assert.ok(exact >= 200, `exact ${exact}`);
  assert.ok(codex.length <= 60, `codex-dependent rows ${codex.length}`);
  for (const s of AD.fnp.synthetic) assert.deepEqual(row(s.unit), s.out, JSON.stringify(s.unit.meta));
  for (const r of AD.fnp.rolls) {
    const rec = recording(r.seed);
    assert.deepEqual(rollFeelNoPain(r.wounds, r.fnp, rec.rng), r.out);
    assert.deepEqual(rec.calls, r.rng.calls);
  }
});

test('mortal wounds: apply_mortal_wounds (pool) and apply_mortal_wounds_to_unit (06.02), ai / human', () => {
  for (const c of AD.mortal_wounds) {
    const board = cloneValue(c.input) as O;
    const rec = recording(c.seed);
    const env = { ctx: ctxFor(c.context), state: board };
    const out = c.fn === 'apply_mortal_wounds' ? applyMortalWounds(env, 'U_T', c.mw, board, rec.rng) : applyMortalWoundsToUnit(env, 'U_T', c.mw, board, rec.rng);
    const key = `${c.fn}/${c.board_id}/${c.context}/mw${c.mw}/seed${c.seed}`;
    assert.deepEqual(out, c.out, key);
    assert.deepEqual(board, c.board_after, `${key}: board`);
    assert.deepEqual(rec.calls, c.rng.calls, `${key}: draws`);
  }
});

test('hazardous: resolve_hazardous_check (11e fail band, carrier priority, MONSTER/VEHICLE, FNP, granted)', () => {
  for (const c of AD.hazardous) {
    const board = cloneValue(c.input) as O;
    const rec = recording(c.seed);
    const out = resolveHazardousCheck({ ctx: ctxFor('human'), state: board }, 'U_A', c.weapon, c.fired, board, rec.rng);
    const key = `${c.board_id}/${c.fired}/seed${c.seed}`;
    assert.deepEqual(out, c.out, key);
    assert.deepEqual(board, c.board_after, `${key}: board`);
    assert.deepEqual(rec.calls, c.rng.calls, `${key}: draws`);
  }
});

test('allocation batches: resolve_allocation_batch_11e (attached, orders, precision, DW, melta, half/-1 D, invuln, FNP, variable D)', () => {
  for (const c of AD.batch) {
    const board = cloneValue(c.input) as O;
    const rec = recording(c.seed);
    const out = resolveAllocationBatch11e({ ctx: ctxFor(c.context), state: board }, cloneValue(c.save_data), c.order, board, rec.rng, c.opts, () => true);
    const key = `${c.id}/${c.context}/seed${c.seed}`;
    assert.deepEqual(out, c.out, key);
    assert.deepEqual(board, c.board_after, `${key}: board not mutated`);
    assert.deepEqual(rec.calls, c.rng.calls, `${key}: draws`);
  }
});
