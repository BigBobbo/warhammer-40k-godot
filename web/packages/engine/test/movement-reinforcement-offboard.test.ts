// GODOT DEFECT Z3-8 (.llm/godot-defects-copied.md): an 11e reserves arrival is never tested against the battlefield
// edge for the bodyguard. MovementPhase._collect_arrival_groups turns check_board_bounds on for attached CHARACTERS only,
// and IngressMove.validate_setup has no on-board test (only the Strategic Reserves 6" band implies one), so a Deep
// Strike set-up partly or wholly off the table is accepted. Godot live check on this dump (Z1 g70 h2-desktop seq 70:
// R2, P2's Movement, Allarus Custodians in Deep Strike reserves; .llm/evidence/z1-arrival-clicks/godot/
// result-ds-offboard.json): on_board, one_off and all_off all validate, and the all-off PLACE_REINFORCEMENT is applied
// (status DEPLOYED, y = -800). Faithful = that. Z3-8 fixed: any model off the battlefield is refused.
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
import { withGodotDefectsFixed } from '../src/engine/defects.ts';
import { UnitStatus } from '../src/state/schema.ts';

type Dict = { [key: string]: any };
const DUMP = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/z1-ds-allarus-g70-seq70.json.gz', import.meta.url))).toString('utf8')) as Dict;
const UNIT = 'U_ALLARUS_CUSTODIANS_A';
const files: Dict = {};
for (const f of ENGINE_DATA_FILES) files[f] = JSON.parse(readFileSync(GENERATED_DIR + f, 'utf8'));
const DATA = engineDataFromJson(files as never);

function session(fixed: boolean): { ctx: EngineContext; st: State } {
  const st = cloneValue(DUMP.before.state) as State;
  const rng = DUMP.before.rng as Dict;
  const ctx = createEngineContext(DATA, { initialState: st }, { seeds: new SeedSource({ testModeSeed: BigInt(rng.testModeSeed), counter: Number(rng.counter) }), seats: { isAi: () => false, networked: false } });
  return { ctx: fixed ? withGodotDefectsFixed(ctx, 'Z3-8') : ctx, st };
}
const place = (pos: Array<[number, number]>): Action => ({ type: 'PLACE_REINFORCEMENT', player: 2, unit_id: UNIT, model_positions: pos.map(([x, y]) => ({ x, y })), model_rotations: pos.map(() => 0) }) as Action;
const CASES: { [k: string]: Array<[number, number]> } = {
  on_board: [[1237, 510], [1310, 510], [1383, 510]],
  one_off: [[1237, 510], [1310, 510], [-200, 510]],
  all_off: [[1237, -800], [1310, -800], [1383, -800]],
};

test('Godot-faithful: Deep Strike set-ups off the battlefield validate, as in Godot (GODOT DEFECT Z3-8 copied)', () => {
  const { ctx, st } = session(false);
  for (const [k, pos] of Object.entries(CASES)) assert.equal(movementPhase.validate(ctx, st, place(pos)).valid, true, `${k} (Godot: valid)`);
  const r = dispatch(ctx, st, place(CASES.all_off));
  assert.ok(r.success, `the all-off set-up is applied (${r.error})`);
  assert.equal(Number(st.units[UNIT].status), UnitStatus.DEPLOYED);
  assert.equal(Number((st.units[UNIT].models as Dict[])[0].position.y), -800);
});

test('Z3-8 fixed: a model off the battlefield is refused; the on-board set-up still goes through', () => {
  const { ctx, st } = session(true);
  for (const k of ['one_off', 'all_off']) {
    const v = movementPhase.validate(ctx, st, place(CASES[k]));
    assert.equal(v.valid, false, k);
    assert.ok((v.errors ?? []).some((e: unknown) => /cannot be set up off the battlefield/.test(String(e))), `${k}: ${JSON.stringify(v.errors)}`);
  }
  assert.equal(dispatch(ctx, st, place(CASES.all_off)).success, false);
  assert.equal(Number(st.units[UNIT].status), UnitStatus.IN_RESERVES, 'still in reserves');
  assert.equal(movementPhase.validate(ctx, st, place(CASES.on_board)).valid, true, 'on the board: valid');
  const r = dispatch(ctx, st, place(CASES.on_board));
  assert.ok(r.success, `on-board set-up: ${r.error}`);
  assert.equal(Number(st.units[UNIT].status), UnitStatus.DEPLOYED);
});
