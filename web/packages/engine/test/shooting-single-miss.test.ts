// GODOT DEFECT Y4-14 (fixed, .llm/godot-defects-copied.md): after a single-weapon RESOLVE_SHOOTING that
// misses ("Single weapon missed - awaiting confirmation") the pause is marked
// resolution_state.phase = 'awaiting_confirmation', so get_available_actions offers
// COMPLETE_SHOOTING_FOR_UNIT (what Godot's UI dispatches from the next_weapon_confirmation_required
// dialog) instead of only RESOLVE_SHOOTING (a driver without the UI looped re-rolling).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/engine/context.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import type { EngineContext } from '../src/core/registry.ts';
import { Tx } from '../src/core/tx.ts';
import { applyChanges } from '../src/core/diff.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { Phase } from '../src/state/schema.ts';
import { shootingFor } from '../src/phases/shooting/phase.ts';
import * as I from '../src/phases/shooting/interactive.ts';
import { availableActions } from '../src/phases/shooting/queries.ts';

type Dict = { [key: string]: any };

let seed = 1;
const mkCtx = (): EngineContext =>
  createContext({ registry: new PhaseRegistry(), data: nodeEngineData(), codex: registerCodexModules(), seeds: new SeedSource({ freshSeed: () => seed++ }), seats: { isAi: () => false, networked: false } });

/** One shooter model with a bolt rifle (1 attack) against T12 Sv2: usually a miss or no wound. */
function board(): Dict {
  return {
    meta: { active_player: 1, turn_number: 1, phase: Phase.SHOOTING, battle_round: 1 },
    players: { '1': { cp: 5 }, '2': { cp: 5 } },
    units: {
      U_S: { id: 'U_S', owner: 1, status: 2, meta: { name: 'Shooters', keywords: ['INFANTRY'], stats: { toughness: 4, save: 3 } }, models: [{ id: 'ms0', position: { x: 0, y: 0 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 2, current_wounds: 2 }], flags: {} },
      U_T: { id: 'U_T', owner: 2, status: 2, meta: { name: 'Targets', keywords: ['INFANTRY'], stats: { toughness: 12, save: 2 } }, models: [{ id: 'mt0', position: { x: 40, y: 0 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 1, current_wounds: 1, stats: { toughness: 12, save: 2 } }], flags: {} },
    },
    phase_state: { shooting: {} },
  };
}

test('a single-weapon miss pauses on awaiting_confirmation: COMPLETE_SHOOTING_FOR_UNIT is offered, validates and completes the unit', () => {
  let reached = false;
  for (let attempt = 0; attempt < 20 && !reached; attempt++) {
    const b = board();
    const ctx = mkCtx();
    const tx = new Tx(b);
    const sp = shootingFor(ctx, b, tx);
    sp.L.active_shooter_id = 'U_S';
    sp.L.confirmed_assignments = [{ weapon_id: 'bolt_rifle', target_unit_id: 'U_T', model_ids: ['ms0'], attacks_override: 1 }];
    sp.L.resolution_state = {};
    const r = I.processResolveShooting(sp, { type: 'RESOLVE_SHOOTING', actor_unit_id: 'U_S' });
    if (r.log_text !== 'Single weapon missed - awaiting confirmation' && r.error !== 'Single weapon missed - awaiting confirmation') continue;
    reached = true;
    assert.equal(r.success, true);
    assert.equal(r.sequential_pause, true);
    assert.equal(sp.L.resolution_state.phase, 'awaiting_confirmation', 'the pause is marked');
    sp.flush();
    for (const batch of tx.batches) applyChanges(b, batch.changes);
    // A read-only query on the persisted state (as a driver / the room sees it).
    const q = shootingFor(ctx, b, null);
    const offered = availableActions(q);
    const complete = offered.filter((a) => a.type === 'COMPLETE_SHOOTING_FOR_UNIT');
    assert.ok(complete.length > 0, `COMPLETE_SHOOTING_FOR_UNIT offered: ${JSON.stringify(offered.map((a) => a.type))}`);
    assert.equal(complete[0].actor_unit_id, 'U_S');
    assert.equal(q.validate(complete[0] as never).valid, true);
    const tx2 = new Tx(b);
    const sp2 = shootingFor(ctx, b, tx2);
    const done = sp2.process(complete[0] as never);
    assert.equal(done.success, true, String(done.error ?? ''));
    assert.equal(sp2.L.active_shooter_id, '', 'the unit is done');
    assert.ok(sp2.L.units_that_shot.includes('U_S'));
  }
  assert.ok(reached, 'a single-weapon miss within 20 attempts');
});
