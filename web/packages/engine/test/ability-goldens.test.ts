// Parity: UnitAbilityManager's phase lifecycle (src/abilities/unit.ts) against
// Godot over every army (P1 + P2 copy, characters attached, grid positions),
// every implemented generic ABILITY_EFFECTS row on synthetic units, and every
// snapshot of the asym-1001 bundle. Oracle: test/fixtures/godot-ability-goldens.json.gz
// (40k/tools/parity/export_ability_goldens.gd). After each op of
//   start(8) end(8) start(9) end(9) start(10) end(10) move_start move_end
// every unit's flags and the manager dump must equal Godot's, and the op's
// Game Log 'ability' entries (GameEventLog.add_ability_entry: game_log events with
// entry_type 'ability', "P<player>: <text>") must equal Godot's lines, in order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { Tx } from '../src/core/tx.ts';
import { withGameLogSink } from '../src/core/game-log.ts';
import { onMovementPhaseEnd, onMovementPhaseStart, onPhaseEnd, onPhaseStart } from '../src/abilities/index.ts';
import { makeCtx, readFixture } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';

const URL_G = new URL('./fixtures/godot-ability-goldens.json.gz', import.meta.url);
const G = existsSync(URL_G) ? readFixture(URL_G) : null;
const ctx = makeCtx();
const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v));
/** data_goldens_lib.float_text prints some doubles one digit short: untouched flag floats compare at 12 digits. */
const approx = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'number' && !Number.isInteger(x) ? Number(x.toPrecision(12)) : x)));

function run(label: string, src: Obj, steps: Obj[]): void {
  const state: Obj = structuredClone(src);
  state.unit_ability_manager = { active_ability_effects: [], applied_this_phase: {}, once_per_battle_used: {}, once_per_round_used: {}, active_aura_effects: {}, scatter_used_this_turn: {} };
  (G!.ops as Array<[string, number]>).forEach(([op, phase], i) => {
    const tx = new Tx(state);
    withGameLogSink(tx, () => {
      if (op === 'start') onPhaseStart(ctx, state, tx, phase);
      else if (op === 'end') onPhaseEnd(ctx, state, tx, phase);
      else if (op === 'move_start') onMovementPhaseStart(ctx, state, tx);
      else onMovementPhaseEnd(ctx, state, tx);
    });
    const flags: Obj = {};
    for (const uid of Object.keys(state.units)) if (Object.keys(state.units[uid].flags ?? {}).length > 0) flags[uid] = state.units[uid].flags;
    assert.deepEqual(approx(flags), approx(steps[i].flags), `${label} after ${op}(${phase}): flags`);
    assert.deepEqual(plain(state.unit_ability_manager), plain(steps[i].dump), `${label} after ${op}(${phase}): manager dump`);
    const log = tx.events.filter((e) => e.type === 'game_log').map((e) => {
      const g = e as { player: number; text: string; entry_type?: string };
      assert.equal(g.entry_type, 'ability', `${label} after ${op}(${phase}): only ability entries: ${g.text}`);
      return `P${g.player}: ${g.text}`;
    });
    assert.deepEqual(log, steps[i].log, `${label} after ${op}(${phase}): Game Log ability entries`);
  });
}

test('ability goldens: every army', { skip: G === null }, () => {
  for (const a of G!.armies as Obj[]) {
    run(`army ${a.army}`, { meta: { phase: 8, active_player: 1, battle_round: 2 }, players: { '1': { cp: 0 }, '2': { cp: 0 } }, factions: {}, board: { objectives: [] }, units: a.units }, a.steps);
  }
});

test('ability goldens: every generic ability row', { skip: G === null }, () => {
  run('rows', { meta: { phase: 8, active_player: 1, battle_round: 2 }, players: { '1': { cp: 0 }, '2': { cp: 0 } }, factions: {}, board: { objectives: [] }, units: G!.rows.units }, G!.rows.steps);
  assert.ok((G!.rows.steps as Obj[]).some((s) => s.dump.active_ability_effects.length >= 10), 'the rows case applies abilities');
  const lines = (G!.rows.steps as Obj[]).flatMap((s) => s.log as string[]);
  assert.ok(lines.some((l) => / ability '.+' active on .+ \(/.test(l)) && lines.some((l) => / ability '.+' active \(/.test(l)), 'the rows case logs leader and always-on ability entries');
});

test('ability goldens: asym-1001 bundle snapshots', { skip: G === null }, () => {
  const b = readFixture(new URL('./fixtures/replay-bundle-asym-1001.json.gz', import.meta.url));
  for (const c of G!.bundle as Obj[]) {
    const snap = c.snapshot === 'initial' ? b.initial_snapshot : c.snapshot === 'final' ? b.final_snapshot : b.snapshots[c.snapshot];
    run(`bundle snapshot ${c.snapshot}`, snap, c.steps);
  }
});
