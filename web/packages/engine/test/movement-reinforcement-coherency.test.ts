// GODOT DEFECT Z3-6 (.llm/godot-defects-copied.md, fix plan §6): an 11e reserves arrival is never checked for unit
// coherency. MovementPhase._validate_place_reinforcement's 11e branch hands the set-up to IngressMove.validate_setup
// (6" edge band, 8" stand-off, the opponent's zone), which has no coherency test; the 10e branch's
// _check_models_coherency is never reached. Only Godot's UI Confirm stops an incoherent arrival, so an AI / network /
// scripted PLACE_REINFORCEMENT that breaks 03.03 UNIT COHERENCY is applied.
//   - faithful (Godot): the incoherent Deep Strike set-up validates and is applied;
//   - fixed (Z3-6, new games): refused with the coherency error; the coherent set-up still goes through.
// The Z1 g70 dump of movement-reinforcement-offboard.test.ts: R2, P2's Movement, Allarus Custodians (3 models) in
// Deep Strike reserves.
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
import { FIXED_DEFECT_IDS, withGodotDefectsFixed } from '../src/engine/defects.ts';
import { UnitStatus } from '../src/state/schema.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts
const DUMP = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/z1-ds-allarus-g70-seq70.json.gz', import.meta.url))).toString('utf8')) as Dict;
const UNIT = 'U_ALLARUS_CUSTODIANS_A';
const files: Dict = {};
for (const f of ENGINE_DATA_FILES) files[f] = JSON.parse(readFileSync(GENERATED_DIR + f, 'utf8'));
const DATA = engineDataFromJson(files as never);

function session(fixed: boolean): { ctx: EngineContext; st: State } {
  const st = cloneValue(DUMP.before.state) as State;
  const rng = DUMP.before.rng as Dict;
  const ctx = createEngineContext(DATA, { initialState: st }, { seeds: new SeedSource({ testModeSeed: BigInt(rng.testModeSeed), counter: Number(rng.counter) }), seats: { isAi: () => false, networked: false } });
  return { ctx: fixed ? withGodotDefectsFixed(ctx, 'Z3-6') : ctx, st };
}
const place = (pos: Array<[number, number]>, extra: Dict = {}): Action => ({ type: 'PLACE_REINFORCEMENT', player: 2, unit_id: UNIT, model_positions: pos.map(([x, y]) => ({ x, y })), model_rotations: pos.map(() => 0), ...extra }) as Action;
// 73 px = 1.8" apart: in coherency. The third model 7" from the second: no mate within 2".
const COHERENT: Array<[number, number]> = [[1237, 510], [1310, 510], [1383, 510]];
const SPLIT: Array<[number, number]> = [[1237, 510], [1310, 510], [1590, 510]];

test('Z3-6 is fixed in new games (FIXED_DEFECT_IDS)', () => {
  assert.ok(FIXED_DEFECT_IDS.includes('Z3-6'));
});

test('Godot-faithful: an incoherent 11e Deep Strike arrival validates and is applied (GODOT DEFECT Z3-6 copied)', () => {
  const { ctx, st } = session(false);
  assert.equal(movementPhase.validate(ctx, st, place(SPLIT)).valid, true, 'Godot: valid');
  const r = dispatch(ctx, st, place(SPLIT));
  assert.ok(r.success, `applied (${r.error})`);
  assert.equal(Number(st.units[UNIT].status), UnitStatus.DEPLOYED);
});

test('Z3-6 fixed: the incoherent arrival is refused (03.03); the coherent one still goes through', () => {
  const { ctx, st } = session(true);
  const v = movementPhase.validate(ctx, st, place(SPLIT));
  assert.equal(v.valid, false);
  assert.ok((v.errors ?? []).some((e: unknown) => /Unit coherency broken: \d model\(s\) out of coherency/.test(String(e))), JSON.stringify(v.errors));
  assert.equal(dispatch(ctx, st, place(SPLIT)).success, false);
  assert.equal(Number(st.units[UNIT].status), UnitStatus.IN_RESERVES, 'still in reserves');
  // a per-model check (the board placing one model at a time) is not a set-up: not checked
  assert.equal(movementPhase.validate(ctx, st, place(SPLIT, { per_model_check: true })).valid, true, 'per-model check');
  const ok = dispatch(ctx, st, place(COHERENT));
  assert.ok(ok.success, `coherent: ${ok.error}`);
  assert.equal(Number(st.units[UNIT].status), UnitStatus.DEPLOYED);
});

test('Z3-6 fixed: the coherent set-up gets the same verdict and result as faithful', () => {
  const f = session(false);
  const x = session(true);
  assert.deepEqual(movementPhase.validate(x.ctx, x.st, place(COHERENT)), movementPhase.validate(f.ctx, f.st, place(COHERENT)));
  dispatch(f.ctx, f.st, place(COHERENT));
  dispatch(x.ctx, x.st, place(COHERENT));
  assert.deepEqual(x.st.units[UNIT], f.st.units[UNIT]);
});
