// Unpredictable Genius (Codex: Orks 11e, Madcap Meks) -> T06 weapon-order lock.
// Godot ShootingPhase._process_confirm_targets (ShootingPhase.gd:1660-1664): once
// OrkDetachments11e.ug_on_targets_confirmed reports `applied` (the D6 was rolled
// against the confirmed targets), _wo_lock_reason is set and CANCEL_WEAPON_ORDER
// is refused. Web: src/phases/shooting/interactive.ts (the CONFIRM_TARGETS
// handler). Unlike shooting-gut-ports.test.ts (which writes _wo_lock_reason by
// hand), this drives the real roll: a MEK GUNZ unit of a Madcap Meks army
// confirms two weapon types at one target, through the dispatch pipeline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/engine/context.ts';
import type { Action, EngineContext } from '../src/core/registry.ts';
import { dispatch, startPhase } from '../src/core/pipeline.ts';
import type { DispatchResult } from '../src/core/pipeline.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { engineRegistry } from '../src/replay/registry.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { Phase } from '../src/state/schema.ts';
import { shootingFor } from '../src/phases/shooting/phase.ts';
import * as I from '../src/phases/shooting/interactive.ts';
import { generateWeaponId } from '../src/data/loadout/stamping.ts';
import { F_UG } from '../src/codex/orks/detachments.ts';

type Dict = { [k: string]: any };
const BIG = generateWeaponId('Bubblechukka', 'Ranged');
const SMALL = generateWeaponId('Grot blasta', 'Ranged');
const UG_REASON = 'Unpredictable Genius has already been rolled against these targets';

function units(): Dict {
  const weapons = [
    { name: 'Bubblechukka', type: 'Ranged', range: '36', attacks: '1', ballistic_skill: '5', strength: '8', ap: '-1', damage: '3', special_rules: '' },
    { name: 'Grot blasta', type: 'Ranged', range: '12', attacks: '1', ballistic_skill: '5', strength: '3', ap: '0', damage: '1', special_rules: '' },
  ];
  const m = (id: string, x: number, y: number): Dict => ({ id, alive: true, wounds: 6, current_wounds: 6, base_mm: 60, base_type: 'circular', position: { x, y } });
  const f = (id: string, x: number, y: number): Dict => ({ id, alive: true, wounds: 3, current_wounds: 3, base_mm: 40, base_type: 'circular', position: { x, y } });
  return {
    U_MEKGUN: { id: 'U_MEKGUN', owner: 1, status: 2, flags: {}, meta: { name: 'Mek Gunz', keywords: ['VEHICLE', 'GROTS', 'MEK GUNZ', 'ORKS'], abilities: [{ name: 'Waaagh!', type: 'Faction' }], stats: { move: 3, toughness: 5, save: 5, wounds: 6 }, weapons }, models: [m('m1', 1360, 600), m('m2', 1260, 600)] },
    U_FOE: { id: 'U_FOE', owner: 2, status: 2, flags: {}, meta: { name: 'Custodian Guard', keywords: ['INFANTRY'], stats: { move: 6, toughness: 6, save: 2, wounds: 3 } }, models: [f('f0', 1360, 900), f('f1', 1300, 900)] },
  };
}

function rig(detachment: string): { ctx: EngineContext; state: Dict; run: (a: Dict) => DispatchResult; L: () => Dict } {
  let n = 1;
  const ctx = createContext({ registry: engineRegistry(), data: nodeEngineData(), codex: registerCodexModules(), seeds: new SeedSource({ freshSeed: () => n++ }), seats: { isAi: () => false, networked: false } });
  const state: Dict = {
    meta: { phase: Phase.SHOOTING, active_player: 1, battle_round: 2, turn_number: 2 },
    board: { size: { width: 44, height: 60 }, terrain_features: [], objectives: [], deployment_zones: [] },
    terrain_features: [],
    players: { '1': { cp: 0, vp: 0 }, '2': { cp: 0, vp: 0 } },
    units: units(),
    factions: { '1': { name: 'Orks', detachment }, '2': { name: 'Adeptus Custodes', detachment: '' } },
    phase_log: [],
  };
  assert.equal(startPhase(ctx, state).success, true, 'shooting phase entered');
  return { ctx, state, run: (a) => dispatch(ctx, state, structuredClone(a) as Action), L: () => state.phase_state?.shooting ?? {} };
}

const errOf = (r: DispatchResult): string => String(r.error ?? (r.result as Dict | undefined)?.error ?? '');

/** SELECT_SHOOTER, both weapons at U_FOE, CONFIRM_TARGETS; the phase waits in the weapon-order step. */
function confirm(r: ReturnType<typeof rig>): void {
  assert.ok(r.run({ type: 'SELECT_SHOOTER', actor_unit_id: 'U_MEKGUN', player: 1, payload: { shooting_type: 'normal' } }).success);
  for (const [wid, mid] of [[BIG, 'm1'], [SMALL, 'm2']]) {
    const a = r.run({ type: 'ASSIGN_TARGET', actor_unit_id: 'U_MEKGUN', player: 1, payload: { weapon_id: wid, target_unit_id: 'U_FOE', model_ids: [mid] } });
    assert.ok(a.success, `ASSIGN_TARGET ${wid}: ${errOf(a)}`);
  }
  const c = r.run({ type: 'CONFIRM_TARGETS', actor_unit_id: 'U_MEKGUN', player: 1 });
  assert.ok(c.success, `CONFIRM_TARGETS: ${errOf(c)}`);
  assert.equal(String(r.L().resolution_state?.phase ?? ''), 'awaiting_weapon_order', `two weapon types: the weapon-order step ${JSON.stringify(r.L().resolution_state)}`);
}

test('Madcap Meks: the Unpredictable Genius roll at CONFIRM_TARGETS locks the targets in (CANCEL_WEAPON_ORDER refused)', () => {
  const r = rig('Madcap Meks');
  confirm(r);
  const ug = r.state.units.U_MEKGUN.flags[F_UG];
  assert.ok(ug && ug.target === 'U_FOE' && ug.result >= 1 && ug.result <= 6, `the D6 was rolled against U_FOE ${JSON.stringify(r.state.units.U_MEKGUN.flags)}`);
  assert.equal(r.L()._wo_lock_reason, UG_REASON, 'the roll set the lock');
  assert.equal(I.weaponOrderCancelBlockReason(shootingFor(r.ctx, r.state, null)), UG_REASON, 'the step reports why it is locked');
  const cancel = r.run({ type: 'CANCEL_WEAPON_ORDER', actor_unit_id: 'U_MEKGUN', player: 1 });
  assert.ok(!cancel.success && errOf(cancel).includes('Unpredictable Genius'), `CANCEL_WEAPON_ORDER is refused (${errOf(cancel)})`);
  assert.equal((r.L().confirmed_assignments as unknown[]).length, 2, 'the confirmed targets stand');
  assert.equal((r.L().pending_assignments as unknown[]).length, 0);
});

test('control: another detachment rolls nothing and the weapon order can be cancelled', () => {
  const r = rig('War Horde');
  confirm(r);
  assert.equal(String(r.L()._wo_lock_reason ?? ''), '', 'no roll, no lock');
  const cancel = r.run({ type: 'CANCEL_WEAPON_ORDER', actor_unit_id: 'U_MEKGUN', player: 1 });
  assert.ok(cancel.success, `CANCEL_WEAPON_ORDER accepted (${errOf(cancel)})`);
  assert.equal((r.L().pending_assignments as unknown[]).length, 2, 'the declaration comes back');
});
