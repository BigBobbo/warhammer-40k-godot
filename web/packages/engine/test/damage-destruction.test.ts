// Deadly Demise and transport destruction (checklist 2.5 damage half) against
// test/fixtures/godot-allocation-damage-goldens.json.gz (deadly_demise,
// transport_destruction, dd_values sections). Every case: same result, same
// board mutation, same RNG draws.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue } from '../src/core/diff.ts';
import { AD, ctxFor, recording } from './support/allocation-goldens.ts';
import { getDeadlyDemiseValue, hasDeadlyDemise, resolveDeadlyDemise } from '../src/damage/deadly-demise.ts';
import { resolveTransportDestruction } from '../src/damage/transport-destruction.ts';

type O = { [k: string]: any };

test('UnitAbilityManager has_deadly_demise / get_deadly_demise_value over every unit of every army', () => {
  for (const r of AD.dd_values) {
    const state = { units: AD.armies[r.army] };
    assert.equal(hasDeadlyDemise(state, r.unit_id), r.has, `${r.army}/${r.unit_id}`);
    assert.equal(getDeadlyDemiseValue(state, r.unit_id), r.value, `${r.army}/${r.unit_id}`);
  }
  assert.ok(AD.dd_values.filter((r: O) => r.has).length >= 50);
});

test('resolve_deadly_demise: trigger roll, 6" radius, per-unit D3/D6/fixed, FNP, CAREEN!, ai / human', () => {
  let triggered = 0;
  for (const c of AD.deadly_demise) {
    const board = cloneValue(c.input) as O;
    const rec = recording(c.seed);
    const out = resolveDeadlyDemise({ ctx: ctxFor(c.context), state: board }, 'U_TANK', c.dd, board, rec.rng);
    const key = `${c.variant}/${c.dd}/${c.context}/seed${c.seed}`;
    assert.deepEqual(out, c.out, key);
    assert.deepEqual(board, c.board_after, `${key}: board`);
    assert.deepEqual(rec.calls, c.rng.calls, `${key}: draws`);
    if (out.triggered) triggered++;
  }
  assert.ok(triggered >= 100, `${triggered} triggered`);
});

test('resolve_transport_destruction: hazard rolls, mortal wounds, 18.05 placement (blockers, enemy ER, board edge), MONSTER passengers', () => {
  for (const c of AD.transport_destruction) {
    const board = cloneValue(c.input) as O;
    const rec = recording(c.seed);
    const out = resolveTransportDestruction({ ctx: ctxFor(c.context), state: board }, 'U_RHINO', board, rec.rng);
    const key = `${c.variant}/${c.context}/seed${c.seed}`;
    assert.deepEqual(out, c.out, key);
    assert.deepEqual(board, c.board_after, `${key}: board`);
    assert.deepEqual(rec.calls, c.rng.calls, `${key}: draws`);
  }
});
