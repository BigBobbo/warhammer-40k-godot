// The engine debug API (window.__game, src/debug/index.ts; Phase 7). Driven like a
// browser automation would drive it: from a recorded Godot game's start, the API's
// own availableActions / validate / dispatch / hash reproduce Godot's recorded
// actions and state hashes; reads are deep copies; validate never writes; undo
// restores the hash; install puts it on a target (globalThis = window in a page).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { cloneValue, dispatch } from '../src/core/index.ts';
import { createGameDebug, installGameDebug } from '../src/debug/index.ts';
import { applyTokenLoadoutStamping, engineContextFor, fromBundle } from '../src/replay/index.ts';

type Obj = { [key: string]: any };

const BUNDLE = new URL('./fixtures/replay/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz', import.meta.url);
const bundle: Obj = JSON.parse(gunzipSync(readFileSync(BUNDLE)).toString('utf8'));

/** A page's set-up: the engine context and live state of a recorded game, with Godot's UI token stamping before each action. */
function setUp(): { api: ReturnType<typeof createGameDebug>; state: Obj } {
  const source = fromBundle(bundle, 'cf_g01');
  const ctx = engineContextFor(source);
  const state = cloneValue(source.initialState) as Obj;
  const api = createGameDebug({
    ctx, state,
    dispatch: (a) => {
      applyTokenLoadoutStamping(state);
      return dispatch(ctx, state, a);
    },
  });
  return { api, state };
}

/** The recorded action as a caller would send it (Godot's bookkeeping keys dropped). */
const sendable = (a: Obj): Obj => {
  const out: Obj = {};
  for (const k of Object.keys(a)) if (!['timestamp', '_log_text', '_replay_diffs'].includes(k)) out[k] = a[k];
  return out;
};

test('window.__game reproduces a recorded Godot game: availableActions lists, validate accepts, dispatch matches Godot\'s state hashes', () => {
  const { api } = setUp();
  assert.equal(api.version, 1);
  assert.equal(api.hash(), Number(bundle.initial_state_hash), 'the start hash = Godot\'s initial_state_hash');
  const p = api.phase();
  assert.deepEqual([p.phase, p.name, p.game_over], [1, 'DEPLOYMENT', false]);
  for (let i = 0; i < 12; i++) {
    const rec = bundle.actions[i];
    const action = sendable(rec.action);
    const avail = api.availableActions();
    assert.ok(Array.isArray(avail), `#${i}: availableActions ${JSON.stringify(avail)}`);
    // DeploymentPhase.get_available_actions never lists PLACE_IN_RESERVES (DeploymentPhase.gd:1411: an AI fallback kept in validate/process only).
    if (action.type !== 'PLACE_IN_RESERVES') assert.ok((avail as Obj[]).some((a) => a.type === action.type && (a.unit_id ?? a.actor_unit_id) === (action.unit_id ?? action.actor_unit_id)), `#${i}: ${action.type} ${action.unit_id} is listed`);
    else assert.ok(!(avail as Obj[]).some((a) => a.type === 'PLACE_IN_RESERVES'), `#${i}: PLACE_IN_RESERVES is never listed (Godot)`);
    assert.deepEqual(api.validate(action), { valid: true, errors: [] }, `#${i}: valid`);
    const r = api.dispatch(action);
    assert.ok(r.success, `#${i}: ${r.error ?? ''}`);
    assert.equal(r.hash, Number(rec.state_hash_after), `#${i} ${action.type}: hash = Godot's state_hash_after`);
    assert.equal(api.hash(), r.hash);
    assert.ok(r.change_count > 0 && r.changes.length === r.change_count);
  }
  const h = api.history();
  assert.equal(h.length, 12);
  assert.deepEqual(h.map((e) => e.hash_after), bundle.actions.slice(0, 12).map((a: Obj) => Number(a.state_hash_after)));
  assert.ok(h.every((e) => e.kind === 'dispatch' && e.success));
});

test('validate never writes; an invalid action is refused with its errors and no state change', () => {
  const { api } = setUp();
  const h0 = api.hash();
  const bad = { type: 'DEPLOY_UNIT', unit_id: 'U_NO_SUCH_UNIT', player: 1 };
  const v = api.validate(bad);
  assert.equal(v.valid, false);
  assert.ok(v.errors.length > 0, JSON.stringify(v));
  assert.equal(api.hash(), h0, 'validate: no state change');
  const unported = api.validate({ type: 'NOT_AN_ACTION' });
  assert.deepEqual([unported.valid, unported.failure], [false, 'unported_action']);
  const r = api.dispatch(bad);
  assert.deepEqual([r.success, r.failure, r.change_count], [false, 'invalid', 0]);
  assert.equal(api.hash(), h0, 'a refused dispatch: no state change');
});

test('reads are deep copies; undo restores the previous hash', () => {
  const { api, state } = setUp();
  const s = api.state();
  s.meta.phase = 99;
  (api.get('meta') as Obj).phase = 98;
  assert.equal(state.meta.phase, 1, 'mutating a returned copy does not touch the live state');
  assert.equal(api.get('meta.phase'), 1);
  assert.equal(api.get('units.no_such_unit.flags'), undefined);
  const firstUnit = Object.keys(state.units)[0];
  assert.deepEqual(api.get(`units.${firstUnit}.models.0`), JSON.parse(JSON.stringify(state.units[firstUnit].models[0])), 'array index paths');
  const h0 = api.hash();
  const r = api.dispatch(sendable(bundle.actions[0].action));
  assert.ok(r.success && api.hash() !== h0);
  assert.equal(api.undo(), true);
  assert.equal(api.hash(), h0, 'undo restores the state');
  assert.equal(api.undo(), false, 'nothing left to undo');
  assert.deepEqual(api.history().map((e) => e.kind), ['dispatch', 'undo']);
});

test('installGameDebug puts it on the target (window.__game in a page) and results are plain JSON', () => {
  const { api } = setUp();
  const target: Obj = {};
  installGameDebug(api, target);
  assert.equal(target.__game, api);
  installGameDebug(api);
  assert.equal((globalThis as Obj).__game, api, 'globalThis.__game');
  delete (globalThis as Obj).__game;
  const r = api.dispatch(sendable(bundle.actions[0].action));
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r, 'a dispatch result survives JSON (page.evaluate)');
  assert.deepEqual(JSON.parse(JSON.stringify(api.availableActions())), api.availableActions());
});

test('availableActions: an injected source wins; a phase with no source answers {error}', () => {
  const source = fromBundle(bundle, 'cf_g01');
  const ctx = engineContextFor(source);
  const state = cloneValue(source.initialState) as Obj;
  const api = createGameDebug({ ctx, state, availableActions: () => [{ type: 'X' }] });
  assert.deepEqual(api.availableActions(), [{ type: 'X' }]);
  // SHOOTING (8) has a source now (Y4's ShootingPhase handler availableActions): it answers the phase's list.
  const shooting = createGameDebug({ ctx, state: () => ({ ...state, meta: { ...state.meta, phase: 8 } }) }).availableActions();
  assert.ok(Array.isArray(shooting) && shooting.some((a) => a.type === 'END_SHOOTING'), JSON.stringify(shooting));
  // MORALE (12): no phase handler and no engine list.
  const bare = createGameDebug({ ctx, state: () => ({ ...state, meta: { ...state.meta, phase: 12 } }) });
  const out = bare.availableActions();
  assert.ok(!Array.isArray(out) && /no available-actions source for phase MORALE/.test(out.error), JSON.stringify(out));
});
