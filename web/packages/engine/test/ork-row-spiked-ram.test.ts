// Spiked Ram (Trukk, OA-50): after the unit ends a charge move, roll one D6
// against the first charge target: 1 = nothing, 2-5 = D3 mortal wounds
// (ceil(d6 / 2)), 6 = 3 mortal wounds. Driven through the real Charge phase
// (DECLARE_CHARGE -> CHARGE_ROLL -> APPLY_CHARGE_MOVE with a payload rng_seed),
// as Godot ChargePhase._apply_spiked_ram_if_applicable (ChargePhase.gd:1317).
// Web: src/phases/charge/phase.ts applySpikedRamIfApplicable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/engine/context.ts';
import type { EngineContext } from '../src/engine/context.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import type { Action, State } from '../src/core/registry.ts';
import { dispatch, startPhase } from '../src/core/pipeline.ts';
import { GodotRng } from '../src/rng/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { CodexHooks } from '../src/codex/hooks.ts';
import { liveStratagemRules } from '../src/stratagems/live-rules.ts';
import { engineDataTables } from '../src/replay/engine-data.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';
import { CHARGE_PHASE_HANDLER } from '../src/phases/charge/index.ts';

type Dict = { [key: string]: any };
const PX = 40.0;
const R32 = ((32.0 / 25.4) * 40.0) / 2.0;

// The 2D6 charge-roll seed for a total of 6 (the target is 5" away).
let ROLL6 = -1;
for (let s = 0; s < 200 && ROLL6 < 0; s++) {
  const d = new GodotRng(s).rollD6(2);
  if (d[0] + d[1] === 6) ROLL6 = s;
}

/** Godot's Spiked Ram dice for an APPLY_CHARGE_MOVE rng_seed: [d6, mortal wounds]. */
function ramOutcome(seed: number): [number, number] {
  const rng = new GodotRng(seed);
  const roll = rng.rollD6(1)[0];
  if (roll >= 6) return [roll, 3];
  if (roll >= 2) return [roll, Math.ceil(rng.rollD6(1)[0] / 2.0)];
  return [roll, 0];
}
/** The first move seed whose Spiked Ram D6 satisfies `want`. */
function seedFor(want: (roll: number) => boolean): number {
  for (let s = 1; s < 500; s++) if (want(ramOutcome(s)[0])) return s;
  throw new Error('no seed');
}

function model(id: string, x: number, y: number, wounds: number, base = 32): Dict {
  return { id, alive: true, current_wounds: wounds, wounds, base_mm: base, base_type: 'circular', position: { x, y } };
}

const TRUKK: [number, number] = [700.0, 600.0];
// Ten 1-wound Boyz-like models in a column behind the first, 5" from the Trukk's edge.
function units(withRam: boolean): Dict {
  const tx = TRUKK[0] + 5.0 * PX + 2.0 * R32;
  return {
    U_TRUKK: {
      id: 'U_TRUKK',
      owner: 2,
      status: UnitStatus.DEPLOYED,
      flags: {},
      attached_to: null,
      attachment_data: { attached_characters: [] },
      meta: {
        name: 'Trukk',
        keywords: ['VEHICLE', 'TRANSPORT', 'TRUKK', 'ORKS'],
        stats: { move: 12, toughness: 8, save: 4, wounds: 10 },
        abilities: withRam ? [{ name: 'Spiked Ram', type: 'Datasheet', description: '' }] : [{ name: 'Waaagh!', type: 'Faction', description: '' }],
      },
      models: [model('m1', TRUKK[0], TRUKK[1], 10)],
      embarked_in: null,
    },
    U_TGT: {
      id: 'U_TGT',
      owner: 1,
      status: UnitStatus.DEPLOYED,
      flags: {},
      attached_to: null,
      attachment_data: { attached_characters: [] },
      meta: { name: 'Target Mob', keywords: ['INFANTRY'], stats: { move: 6, toughness: 4, save: 7, wounds: 1 } },
      models: Array.from({ length: 10 }, (_, i) => model(`m${i + 1}`, tx + i * 2.0 * R32 + i, TRUKK[1], 1)),
      embarked_in: null,
    },
  };
}

function enter(withRam: boolean): { ctx: EngineContext; state: State } {
  const ctx = createContext({ registry: new PhaseRegistry([CHARGE_PHASE_HANDLER]), data: engineDataTables(), seeds: new SeedSource(), codex: new CodexHooks() });
  ctx.stratagemRules = liveStratagemRules(ctx);
  const state: State = {
    meta: { phase: Phase.CHARGE, active_player: 2, battle_round: 2, turn_number: 2, game_id: 'spiked_ram' },
    units: units(withRam),
    players: { '1': { cp: 0, vp: 0 }, '2': { cp: 0, vp: 0 } },
    board: { terrain: [], objectives: [{ id: 'obj_far', position: { x: 3000, y: 3000 }, radius_mm: 40 }] },
    phase_log: [],
  };
  assert.ok(startPhase(ctx, state).success);
  return { ctx, state };
}

function act(ctx: EngineContext, state: State, action: Action): Dict {
  const r = dispatch(ctx, state, action);
  return { ...(r.result ?? {}), success: r.success, error: r.error, errors: r.errors };
}

/** Charge the Trukk into the mob with `moveSeed` on APPLY_CHARGE_MOVE; returns the mob's dead count. */
function chargeIn(withRam: boolean, moveSeed: number): { dead: number; log: string } {
  const { ctx, state } = enter(withRam);
  const d = act(ctx, state, { type: 'DECLARE_CHARGE', actor_unit_id: 'U_TRUKK', payload: { target_unit_ids: ['U_TGT'] } });
  assert.ok(d.success, JSON.stringify(d.error));
  const r = act(ctx, state, { type: 'CHARGE_ROLL', actor_unit_id: 'U_TRUKK', payload: { rng_seed: ROLL6 } });
  assert.ok(r.success && r.charge_failed === false, JSON.stringify(r));
  if (r.awaiting_reroll === true) assert.ok(act(ctx, state, { type: 'DECLINE_COMMAND_REROLL', actor_unit_id: 'U_TRUKK' }).success);
  const end = [TRUKK[0] + 4.95 * PX, TRUKK[1]];
  const mv = act(ctx, state, {
    type: 'APPLY_CHARGE_MOVE',
    actor_unit_id: 'U_TRUKK',
    payload: { target_unit_ids: ['U_TGT'], per_model_paths: { m1: [TRUKK, end] }, per_model_rotations: {}, rng_seed: moveSeed },
  });
  assert.ok(mv.success, JSON.stringify(mv.errors ?? mv.error));
  assert.equal(state.units.U_TRUKK.flags.charged_this_turn, true, 'the charge succeeded');
  const dead = (state.units.U_TGT.models as Dict[]).filter((m) => !m.alive).length;
  return { dead, log: JSON.stringify((state as Dict).phase_log ?? []) };
}

test('Spiked Ram: a D6 of 6 deals exactly 3 mortal wounds to the first charge target', () => {
  const seed = seedFor((roll) => roll === 6);
  const { dead, log } = chargeIn(true, seed);
  assert.equal(dead, 3, `rolled 6: 3 mortal wounds kill three 1-wound models ${log}`);
});

test('Spiked Ram: a D6 of 2-5 deals D3 (ceil(d6/2)) mortal wounds', () => {
  for (const r of [2, 3, 4, 5]) {
    const seed = seedFor((roll) => roll === r);
    const [roll, mw] = ramOutcome(seed);
    assert.equal(roll, r);
    assert.ok(mw >= 1 && mw <= 3);
    const { dead } = chargeIn(true, seed);
    assert.equal(dead, mw, `rolled ${r}: D3 = ${mw} mortal wounds`);
  }
});

test('Spiked Ram: a D6 of 1 deals nothing', () => {
  const seed = seedFor((roll) => roll === 1);
  const { dead } = chargeIn(true, seed);
  assert.equal(dead, 0, 'rolled 1: no mortal wounds');
});

test('no Spiked Ram ability: the same charge deals no mortal wounds', () => {
  const seed = seedFor((roll) => roll === 6);
  const { dead } = chargeIn(false, seed);
  assert.equal(dead, 0, 'a Trukk without the ability rams for nothing');
});
