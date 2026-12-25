// GODOT DEFECT Y3-5 (.llm/godot-defects-copied.md): after USE_RAPID_INGRESS only a valid set-up clears the picked
// unit. DECLINE is refused ("Not awaiting Rapid Ingress decision", MovementPhase.gd:2336) and the CP stays spent. A
// unit with no legal set-up anywhere deadlocks the game: Y1's cf_g01 seq 253 dump (Y1 f6037c84a,
// .llm/evidence/y1-human-game "cf_g01 seq 253": U_WARBIKERS_C, 6 75x42 mm ovals, R3, P2's Rapid Ingress in P1's
// Movement; 41 412 formation tries found no legal set-up; the room offers only PLACE).
// Faithful = Godot's deadlock. Y3-5 fixed: DECLINE backs out. The unit stays in reserves, the CP comes back, the use
// no longer counts, and the Movement phase ends as after a plain decline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { GENERATED_DIR } from '../src/data/build.ts';
import { ENGINE_DATA_FILES, createEngineContext, engineDataFromJson } from '../src/replay/context.ts';
import { dispatch } from '../src/core/pipeline.ts';
import type { Action, EngineContext, State } from '../src/core/index.ts';
import { SeedSource } from '../src/rng/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import { movementPhase } from '../src/phases/movement/index.ts';
import { ml } from '../src/phases/movement/local.ts';
import { withGodotDefectsFixed } from '../src/engine/defects.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';
import { getPendingStratagemWindow, hasPendingStratagemWindow } from '../src/engine/windows/state.ts';

type Dict = { [key: string]: any };
const DUMP = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/y1-ri-deadlock-cf_g01-seq253.json.gz', import.meta.url))).toString('utf8')) as Dict;
const UNIT = 'U_WARBIKERS_C';
const files: Dict = {};
for (const f of ENGINE_DATA_FILES) files[f] = JSON.parse(readFileSync(GENERATED_DIR + f, 'utf8'));
const DATA = engineDataFromJson(files as never);

function session(fixed: boolean): { ctx: EngineContext; st: State } {
  const st = cloneValue(DUMP.before.state) as State;
  const rng = DUMP.before.rng as Dict;
  const ctx = createEngineContext(DATA, { initialState: st }, { seeds: new SeedSource({ testModeSeed: BigInt(rng.testModeSeed), counter: Number(rng.counter) }), seats: { isAi: () => false, networked: false } });
  return { ctx: fixed ? withGodotDefectsFixed(ctx, 'Y3-5') : ctx, st };
}
const riUses = (st: State, p: string): number => (((st as Dict).stratagem_manager.usage_history[p] ?? []) as Dict[]).filter((e) => /rapid_ingress/.test(String(e.stratagem_id)) && e.target_unit_id === UNIT).length;

test('the dump: P2 picked U_WARBIKERS_C for Rapid Ingress in R3 P1 Movement and its set-up is refused', () => {
  const { ctx, st } = session(false);
  assert.equal(Number(st.meta.phase), Phase.MOVEMENT);
  assert.equal(Number(st.meta.battle_round), 3);
  assert.equal(String(ml(st)._rapid_ingress_unit_id), UNIT);
  assert.equal(!!ml(st)._awaiting_rapid_ingress, false);
  assert.equal(Number(st.units[UNIT].status), UnitStatus.IN_RESERVES);
  assert.equal(movementPhase.validate(ctx, st, DUMP.aiAction as Action).valid, false, "the policy's set-up is refused");
});

test('Godot-faithful: no exit after USE, DECLINE refused (GODOT DEFECT Y3-5 copied)', () => {
  const { ctx, st } = session(false);
  const v = movementPhase.validate(ctx, st, { type: 'DECLINE_RAPID_INGRESS', player: 2 } as Action);
  assert.equal(v.valid, false);
  assert.match(String(v.errors?.[0] ?? ''), /Not awaiting Rapid Ingress decision/);
  assert.equal(dispatch(ctx, st, { type: 'DECLINE_RAPID_INGRESS', player: 2 } as Action).success, false);
  assert.equal(String(ml(st)._rapid_ingress_unit_id), UNIT, 'still picked');
});

test('Y3-5 fixed: DECLINE backs out: unit stays in reserves, CP refunded, the use no longer counts, the phase ends', () => {
  const { ctx, st } = session(true);
  const cp0 = Number(st.players['2'].cp);
  const uses0 = riUses(st, '2');
  assert.ok(uses0 >= 1, 'the use is recorded');
  assert.equal(movementPhase.validate(ctx, st, { type: 'DECLINE_RAPID_INGRESS', player: 2 } as Action).valid, true);
  const r = dispatch(ctx, st, { type: 'DECLINE_RAPID_INGRESS', player: 2 } as Action);
  assert.ok(r.success, `DECLINE: ${r.error}`);
  assert.equal(Number(st.units[UNIT].status), UnitStatus.IN_RESERVES, 'still in reserves');
  assert.equal(Number(st.players['2'].cp), cp0 + 1, 'the 1 CP comes back');
  assert.equal(riUses(st, '2'), uses0 - 1, 'the use is taken back');
  assert.ok(!(((st as Dict).stratagem_manager.active_effects ?? []) as Dict[]).some((e) => /rapid_ingress/.test(String(e.stratagem_id)) && e.target_unit_id === UNIT), 'no ingress effect left');
  // the movement_phase_end stratagem window (Fire Overwatch) opens next, as after a plain decline: declined here
  for (let i = 0; i < 4 && hasPendingStratagemWindow(st); i++) {
    const p = getPendingStratagemWindow(st) as Dict;
    assert.ok(dispatch(ctx, st, { type: 'DECLINE_WINDOW_STRATAGEM', player: Number(p.player) } as Action).success);
  }
  assert.notEqual(Number(st.meta.phase), Phase.MOVEMENT, 'the Movement phase is over (as after a plain decline)');
});

test('Y3-5 fixed: DECLINE stays refused when nothing is picked or awaited', () => {
  const { ctx, st } = session(true);
  const m = ml(st) as Dict;
  m._rapid_ingress_unit_id = '';
  assert.equal(movementPhase.validate(ctx, st, { type: 'DECLINE_RAPID_INGRESS', player: 2 } as Action).valid, false);
});
