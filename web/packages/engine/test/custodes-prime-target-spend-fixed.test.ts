// Z4-1 fixed mode: PRIME TARGET (Custodes RULES.md:158, "Re-roll one hit roll. Re-roll one wound roll. Re-roll one
// damage roll."). GODOT DEFECT Z4-1 (copied): CustodesCodexShooting.take_single_reroll marks the grant spent IN PLACE,
// with no diff (CustodesCodexShooting.gd:520-536): on the live unit the write is outside the dispatch (an undo of the
// action leaves it spent; the action's batches do not carry it), and on the damage roll's board copy
// (unitsWorkBoard, g54 SHOOTING#2) it is lost, so the live unit can re-roll a damage roll again later in the phase.
// Fixed: the Shooting phase runs each action with withSingleRerollSpendTx (phases/shooting/index.ts executeAction) and
// the spend is a 'mid_action' batch of the dispatch on the live unit (every component of its Attached unit holding the
// grant), undone with the action; the board copy still reads it spent for the rest of that attack.
// The production path: withSingleRerollSpendTx + takeSingleReroll (what the attack resolvers' codex hooks
// auto_single_reroll_hit / _wound / _damage call).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyChanges, cloneValue, owned } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { Tx } from '../src/core/tx.ts';
import { undo } from '../src/core/pipeline.ts';
import { godotDefectsWithout, GODOT_FAITHFUL } from '../src/engine/defects.ts';
import type { GodotDefectId } from '../src/engine/defects.ts';
import { FLAG_PRIME_TARGET, singleRerollAvailable, takeSingleReroll, withSingleRerollSpendTx } from '../src/codex/custodes/stratagems/shooting.ts';
import { unitsWorkBoard } from '../src/phases/shooting/phase.ts';

type Dict = { [k: string]: any };
const logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
const GRANT = { hit: true, wound: true, damage: true };

/** A live state with a Custodes unit (and an attached Shield-Captain) holding the PRIME TARGET grant, stored owned. */
function live(): Dict {
  const state: Dict = { meta: { phase: 8, active_player: 1 }, units: {} };
  const unitA = { id: 'U_A', owner: 1, meta: { name: 'Custodian Guard', keywords: ['ADEPTUS CUSTODES'] }, models: [{ id: 'm1', alive: true }], attachment_data: { attached_characters: ['U_SC'] }, flags: { has_shot: false, [FLAG_PRIME_TARGET]: { ...GRANT } } };
  const unitSC = { id: 'U_SC', owner: 1, attached_to: 'U_A', meta: { name: 'Shield-Captain', keywords: ['ADEPTUS CUSTODES', 'CHARACTER'] }, models: [{ id: 'm1', alive: true }], flags: { [FLAG_PRIME_TARGET]: { ...GRANT } } };
  const rec: Change[] = [{ op: 'set', path: 'units.U_A', value: owned(unitA) }, { op: 'set', path: 'units.U_SC', value: owned(unitSC) }];
  assert.equal(applyChanges(state, rec).issues.length, 0);
  return state;
}

function ctxOf(defects: ReadonlySet<GodotDefectId>): Dict {
  return { logger, settings: { godotDefects: defects } };
}

/** The Shooting phase's action: the spend inside withSingleRerollSpendTx (executeAction), on `board` (the live state or a copy). */
function spend(defects: ReadonlySet<GodotDefectId>, onBoardCopy: boolean, stage: string): { state: Dict; tx: Tx; attacker: Dict; before: Dict } {
  const state = live();
  const before = cloneValue(state.units);
  const tx = new Tx(state);
  const ctx = ctxOf(defects);
  const board = onBoardCopy ? unitsWorkBoard(state) : state;
  const attacker = board.units.U_A;
  const env = { ctx: ctx as never, state: board };
  const took = withSingleRerollSpendTx(ctx, tx, () => takeSingleReroll(env, attacker, stage));
  assert.equal(took, true, `the ${stage} re-roll is taken`);
  assert.equal(singleRerollAvailable(attacker, stage, false), false, 'the attack reads it spent');
  assert.equal(takeSingleReroll(env, attacker, stage), false, 'no second one in the same attack');
  return { state, tx, attacker, before };
}

test('Z4-1 faithful: the live spend is outside the dispatch (no batch; an undo leaves it spent)', () => {
  const { state, tx, before } = spend(GODOT_FAITHFUL, false, 'hit');
  assert.equal(state.units.U_A.flags[FLAG_PRIME_TARGET].hit, false);
  assert.equal(tx.batches.length, 0, 'no batch records it');
  undo(state, tx);
  assert.equal(state.units.U_A.flags[FLAG_PRIME_TARGET].hit, false, 'the undone action leaves it spent');
  assert.notDeepEqual(state.units, before);
});

test('Z4-1 faithful: the damage re-roll spent on the board copy is lost (the live unit keeps it)', () => {
  const { state } = spend(GODOT_FAITHFUL, true, 'damage');
  assert.equal(state.units.U_A.flags[FLAG_PRIME_TARGET].damage, true);
});

test('Z4-1 fixed: the live spend is a batch of the dispatch, on every component of the Attached unit, undone with the action', () => {
  const { state, tx, before } = spend(godotDefectsWithout('Z4-1'), false, 'hit');
  assert.deepEqual(state.units.U_A.flags[FLAG_PRIME_TARGET], { hit: false, wound: true, damage: true });
  assert.deepEqual(state.units.U_SC.flags[FLAG_PRIME_TARGET], { hit: false, wound: true, damage: true });
  assert.deepEqual(tx.batches.map((b) => b.source), ['mid_action']);
  assert.deepEqual(tx.batches[0].changes.map((c) => c.path).sort(), [`units.U_A.flags.${FLAG_PRIME_TARGET}`, `units.U_SC.flags.${FLAG_PRIME_TARGET}`]);
  undo(state, tx);
  assert.deepEqual(state.units, before, 'the undone action restores the grant');
});

test('Z4-1 fixed: the damage re-roll spent on the board copy survives on the live unit (once per phase), undone with the action', () => {
  const { state, tx, before, attacker } = spend(godotDefectsWithout('Z4-1'), true, 'damage');
  assert.deepEqual(state.units.U_A.flags[FLAG_PRIME_TARGET], { hit: true, wound: true, damage: false }, 'the live unit has it spent');
  assert.equal(singleRerollAvailable(state.units.U_A, 'damage', false), false, 'a later attack this phase cannot re-roll a damage roll again');
  assert.notEqual(attacker, state.units.U_A, 'the attack ran on a board copy');
  undo(state, tx);
  assert.deepEqual(state.units, before);
});
