// PRIME TARGET's single re-roll spend (CustodesCodexShooting.gd:520-536, GODOT DEFECT Z4-1: written in place,
// no diff) through the applier: an owned() live unit is copied on write, never written in place (C1's freeze
// gate, .llm/owned-freeze-gate.md); the attack's reference still reads the spend (Godot's dict is the live
// one); a detached attacker copy gets a flags dict of its own (the live flags it shared are untouched).
// The same tests run again in a child under W40K_OWNED_FREEZE=1 (owned values deep-frozen: an in-place
// writer throws).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { applyChanges, cloneValue, owned } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { FLAG_PRIME_TARGET, singleRerollAvailable, takeSingleReroll } from '../src/codex/custodes/stratagems/shooting.ts';

type Dict = { [k: string]: any };

const logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
const unitOf = (): Dict => ({ id: 'U_A', owner: 1, meta: { name: 'Custodian Guard', keywords: ['ADEPTUS CUSTODES'] }, models: [{ id: 'm1', alive: true }], flags: { [FLAG_PRIME_TARGET]: { hit: true, wound: true, damage: true } } });

function liveOwnedState(): { state: Dict; rec: Change[]; snapshot: unknown } {
  const state: Dict = { meta: { phase: 8, active_player: 1 }, units: {} };
  const rec: Change[] = [{ op: 'set', path: 'units.U_A', value: owned(unitOf()) }];
  const snapshot = cloneValue(rec);
  assert.equal(applyChanges(state, rec).issues.length, 0);
  assert.equal(state.units.U_A, rec[0].value, 'stored uncopied (owned)');
  return { state, rec, snapshot };
}

test('PRIME TARGET spend on an owned live unit: through the applier (the stored value is not written), the attack reference reads it spent', () => {
  const { state, rec, snapshot } = liveOwnedState();
  const env = { ctx: { logger } as never, state };
  const attacker = state.units.U_A;
  assert.equal(takeSingleReroll(env, attacker, 'hit'), true, 'the hit re-roll is taken');
  assert.deepEqual(rec, snapshot, 'the recorded change (the owned value) is unchanged');
  assert.equal(state.units.U_A.flags[FLAG_PRIME_TARGET].hit, false, 'the live state has it spent');
  assert.equal(state.units.U_A.flags[FLAG_PRIME_TARGET].wound, true);
  assert.equal(singleRerollAvailable(attacker, 'hit', false), false, 'the reference the attack holds reads it spent');
  assert.equal(takeSingleReroll(env, attacker, 'hit'), false, 'no second hit re-roll in the same attack');
  assert.equal(takeSingleReroll(env, state.units.U_A, 'wound'), true, 'the wound re-roll is still there');
  assert.deepEqual(state.units.U_A.flags[FLAG_PRIME_TARGET], { hit: false, wound: false, damage: true });
});

test('PRIME TARGET spend on a detached attacker copy: its own flags dict; the live flags it shared are untouched', () => {
  const { state } = liveOwnedState();
  const env = { ctx: { logger } as never, state };
  const live = state.units.U_A;
  const copy: Dict = { ...live };
  assert.equal(copy.flags, live.flags, 'the copy shares the live flags dict');
  assert.equal(takeSingleReroll(env, copy, 'damage'), true);
  assert.equal(copy.flags[FLAG_PRIME_TARGET].damage, false, 'the copy has it spent');
  assert.equal(live.flags[FLAG_PRIME_TARGET].damage, true, 'the live unit does not (Godot: a detached dict is not the live one)');
  assert.notEqual(copy.flags, live.flags);
});

test('the same, under W40K_OWNED_FREEZE=1 (owned values deep-frozen): no in-place writer', { skip: process.env.Z4_PT_CHILD === '1' }, () => {
  const env: { [k: string]: string | undefined } = { ...process.env, W40K_OWNED_FREEZE: '1', Z4_PT_CHILD: '1' };
  delete env.NODE_TEST_CONTEXT; // a plain child run (TAP on stdout), not a test-runner subprocess
  const r = spawnSync(process.execPath, ['--test', fileURLToPath(import.meta.url)], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`.slice(-3000));
  assert.match(r.stdout, /# pass 2/);
});
