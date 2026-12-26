// GODOT DEFECT Z3-1 / Z3-2 (fix plan §6, diff-pipeline): Custodes state written outside the action result.
//   Z3-1 CustodesDetachments.creeping_dread_units writes the Creeping Dread flags straight into GameState
//        (gs.apply_state_changes, :864-867) while CommandPhase identifies its battle-shock tests;
//   Z3-2 the Magna Imperator / Auriferous Orb ledgers (CustodesDetachments._magna_used / CustodesEnhancements._orb_hits)
//        are written by the attack resolvers the moment they are spent / tallied.
// The values are right in both modes; faithfully they are not in the action's result, so an undo (the result's reverse
// ops) leaves them behind and a net peer mirroring the result never gets them. Fixed: they go through the action's Tx
// (a mid-action batch: applied at once, in the result).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyReverse, cloneValue } from '../src/core/diff.ts';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { CodexHooks } from '../src/codex/hooks.ts';
import * as D from '../src/codex/custodes/detachments.ts';
import { codexLedgers } from '../src/codex/ledgers.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { Tx } from '../src/core/tx.ts';
import { FIXED_DEFECT_IDS, godotDefectsWithout } from '../src/engine/defects.ts';
import type { GodotDefectId } from '../src/engine/defects.ts';
import { cus11eMagnaRerollHit, applyLedgerDiffs } from '../src/attack/faction.ts';
import type { AttackEnv } from '../src/attack/env.ts';
import type { DiceRng } from '../src/rules/dice.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts
const BOYZ = 'U_BOYZ_B';
const CG = 'U_CUSTODIAN_GUARD_B';
const FIXTURE = new URL('../../../../40k/tests/saves/cus11e_c3_custodes_active.w40ksave', import.meta.url);
const BASE = ((): Dict => {
  const r = loadSave(readFileSync(FIXTURE), { codec: nodeGzipCodec });
  assert.ok(r.ok, 'fixture loads');
  return r.state as Dict;
})();

const ctxFor = (fixed: GodotDefectId[]) =>
  createContext({ registry: new PhaseRegistry([]), codex: registerCodexModules(new CodexHooks()), seeds: new SeedSource({ testModeSeed: 4242n }), ...(fixed.length ? { settings: { godotDefects: godotDefectsWithout(...fixed) } } : {}) });

/** P2's Command phase, Null Maiden Vigil (P1): the Boyz, below starting strength, within 12" of the Witchseekers. */
function creepingDreadBoard(): Dict {
  const s = cloneValue(BASE);
  s.factions['1'].detachment = 'Null Maiden Vigil';
  s.meta.active_player = 2;
  s.meta.phase = 6;
  for (const m of s.units[BOYZ].models) m.position = { x: m.position.x - 60, y: m.position.y + 580 };
  s.units[BOYZ].models[9].alive = false;
  return s;
}

test('Z3-1 and Z3-2 are fixed in new games (FIXED_DEFECT_IDS)', () => {
  for (const id of ['Z3-1', 'Z3-2'] as const) assert.ok(FIXED_DEFECT_IDS.includes(id), id);
});

for (const fixed of [false, true]) {
  test(`Z3-1 ${fixed ? 'fixed: the Creeping Dread flags are a batch of the action (undo removes them)' : 'faithful: the flags are written outside the action (undo leaves them)'}`, () => {
    const s = creepingDreadBoard();
    const tx = new Tx(s as never);
    const env = { ctx: ctxFor(fixed ? ['Z3-1'] : []), state: s, tx };
    const ids = env.ctx.codex.concat('creeping_dread_units', env, 2) as string[];
    assert.ok(ids.includes(BOYZ), JSON.stringify(ids));
    // the -1 applies at once in both modes (the battle-shock test reads it in the same Command phase)
    assert.equal(D.battleShockRollModifier(s, BOYZ), -1);
    const inResult = tx.allChanges().some((c) => String(c.path).startsWith(`units.${BOYZ}.flags.`));
    assert.equal(inResult, fixed, `the flag ${fixed ? 'is' : 'is not'} in the action's changes`);
    applyReverse(s, tx.reverse);
    assert.equal(D.battleShockRollModifier(s, BOYZ), fixed ? 0 : -1, fixed ? 'undone with the action' : 'Godot: survives the undo');
  });
}

const fixedRng = (v: number): DiceRng => ({ rollD6: (n: number) => Array(n).fill(v), randiRange: () => v, randi: () => v, randf: () => 0.5, randfRange: (a: number) => a });

for (const fixed of [false, true]) {
  test(`Z3-2 ${fixed ? 'fixed: Magna Imperator / Auriferous Orb ledgers go through the attack\'s Tx (undo restores them)' : 'faithful: the ledgers are written mid-resolution, outside the action'}`, () => {
    const s = cloneValue(BASE);
    s.factions['1'].detachment = "Emperor's Chosen";
    s.meta.phase = 8;
    const tx = new Tx(s as never);
    const ctx = ctxFor(fixed ? ['Z3-2'] : []);
    const env = { ctx, state: s, ledgerTx: tx } as unknown as AttackEnv;
    const before = cloneValue(codexLedgers(s));
    // a failed hit (raw 1) re-rolled by Magna Imperator to a 6
    const evals = [{ raw: 1, final: 1, is_hit: false, is_crit: false }];
    const out = cus11eMagnaRerollHit(env, s.units[CG], evals as never, [1], [], [3], 3, 0, 6, fixedRng(6), 1, []);
    assert.equal(out.hit, 1, 'the re-roll hits');
    assert.ok(!D.magnaImperatorAvailable(s, s.units[CG], 'hit'), 'spent for this phase, at once');
    // the Orb's hits (note_ranged_hits: the ranged site applies the returned diffs when fixed)
    const orb = ctx.codex.each('note_ranged_hits', env, { ...s.units[CG], id: CG }, 'auriferous_orb', BOYZ, 2);
    if (fixed) applyLedgerDiffs(env, orb);
    assert.deepEqual(codexLedgers(s).orb_hits[Object.keys(codexLedgers(s).orb_hits)[0]], [BOYZ]);
    const inResult = tx.allChanges().some((c) => String(c.path).startsWith('phase_state.codex'));
    assert.equal(inResult, fixed, `the ledgers ${fixed ? 'are' : 'are not'} in the action's changes`);
    applyReverse(s, tx.reverse);
    if (fixed) assert.deepEqual(codexLedgers(s), before, 'undo restores magna_used / orb_hits');
    else assert.notDeepEqual(codexLedgers(s), before, 'Godot: the ledgers survive the undo');
    assert.equal(D.magnaImperatorAvailable(s, s.units[CG], 'hit'), fixed);
  });
}
