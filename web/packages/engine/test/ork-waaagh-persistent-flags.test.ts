// The Waaagh!-granted effect_* flags survive the Shooting phase's end-of-phase blanket effect clear
// (ShootingPhase._clear_stratagem_phase_flags, ShootingPhase.gd:6115 + FactionAbilityManager.snapshot_persistent_ability_flags):
// Godot keeps FactionAbilityManager.WAAAGH_PERSISTENT_EFFECT_FLAGS (FactionAbilityManager.gd:334, 9 flags) on a unit with
// waaagh_active — e.g. Plant the Waaagh! Banner's OC 5 (effect_oc_override) and Da Boss Iz Watchin's 4+ invuln. The web phase
// kept its own copy of the older 3 flags (advance_and_charge, invuln, invuln_source), so the OC 5 / FNP / crit-hit-on were wiped.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { Tx } from '../src/core/tx.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { Phase } from '../src/state/schema.ts';
import { shootingFor } from '../src/phases/shooting/phase.ts';
import { WAAAGH_PERSISTENT_EFFECT_FLAGS } from '../src/codex/orks/army-rules.ts';

type Obj = { [k: string]: any };

const WAAAGH_FLAGS: Obj = {
  effect_advance_and_charge: true,
  effect_invuln: 4, effect_invuln_source: "Da Boss Iz Watchin'",
  effect_fnp: 6, effect_fnp_source: 'Waaagh! test FNP',
  effect_crit_hit_on: 5, effect_crit_hit_on_source: 'Waaagh! test crit',
  effect_oc_override: 5, effect_oc_source: 'Plant the Waaagh! Banner',
};

function unit(id: string, flags: Obj): Obj {
  return { id, owner: 1, status: 2, flags, meta: { name: id, keywords: ['INFANTRY', 'ORKS'], stats: { wounds: 1 } }, models: [{ id: 'm1', alive: true, wounds: 1, current_wounds: 1, base_mm: 32, position: { x: 400, y: 400 } }] };
}

function clearAtShootingEnd(flags: Obj): Obj {
  const state: Obj = {
    meta: { phase: Phase.SHOOTING, active_player: 1, battle_round: 2 },
    players: { '1': { cp: 5 }, '2': { cp: 5 } }, factions: {}, board: {}, phase_log: [],
    units: { NOBZ: unit('NOBZ', { ...flags }) },
  };
  const ctx = createContext({ registry: new PhaseRegistry([]), data: nodeEngineData() });
  const tx = new Tx(state as never);
  shootingFor(ctx, state as never, tx).clearStratagemPhaseFlags();
  return state.units.NOBZ.flags as Obj;
}

test("Godot's list: the 9 WAAAGH_PERSISTENT_EFFECT_FLAGS (FactionAbilityManager.gd:334)", () => {
  assert.deepEqual([...WAAAGH_PERSISTENT_EFFECT_FLAGS], Object.keys(WAAAGH_FLAGS));
});

test('a unit with an active Waaagh! keeps every Waaagh!-granted effect_* flag (OC 5, 4+ invuln, FNP, crit-hit-on) through the Shooting phase end', () => {
  const after = clearAtShootingEnd({ waaagh_active: true, ...WAAAGH_FLAGS, effect_lethal_hits: true });
  for (const [k, v] of Object.entries(WAAAGH_FLAGS)) assert.equal(after[k], v, `${k} kept`);
  assert.equal(after.effect_lethal_hits, undefined, 'a phase-scoped effect flag is still cleared');
});

test('without an active Waaagh! the blanket clear removes the same flags (nothing to protect)', () => {
  const after = clearAtShootingEnd({ ...WAAAGH_FLAGS });
  for (const k of Object.keys(WAAAGH_FLAGS)) assert.equal(after[k], undefined, `${k} cleared`);
});
