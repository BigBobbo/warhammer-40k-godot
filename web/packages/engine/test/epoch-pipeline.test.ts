// core/epoch.ts: no epoch-keyed cache is read or filled while the pipeline (dispatch /
// startPhase / endOfFrame) runs on a state, and leaving it bumps the epoch. That is what makes
// the caches exact although handlers write the live state directly (Godot's own direct writes,
// copied: damage.ts current_wounds / alive, hazardous, follow-ups, revives, ...). The audit
// (core/epoch-audit.ts) catches any direct write made OUTSIDE the pipeline after a cache read in
// the same epoch; the whole-game run of it is ai test/epoch-audit.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core/index.ts';
import {
  applyChanges,
  bumpStateEpoch,
  createContext,
  dispatch,
  enterPipeline,
  exitPipeline,
  installEpochAudit,
  isContentTracked,
  isTrackedState,
  PhaseRegistry,
  startPhase,
  stateEpoch,
  trackState,
  withEpochCaches,
} from '../src/core/index.ts';
import type { Action, EngineContext, PhaseHandler, ProcessResult, State, Tx } from '../src/core/index.ts';
import { checkLineOfSight, checkTargetVisibilityCore, createTargetingMemo } from '../src/rules/visibility.ts';
import { Phase } from '../src/state/schema.ts';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

const model = (id: string, x: number): Dict => ({ id, alive: true, base_mm: 32, position: { x, y: 100 }, wounds: 1, current_wounds: 1 });
function gameState(): State {
  return {
    meta: { phase: Phase.SHOOTING, active_player: 1, battle_round: 1, turn_number: 1, first_turn_player: 1, defender: 1, game_config: { player1_type: 'AI', player2_type: 'AI' } },
    players: { '1': { cp: 0, vp: 0 }, '2': { cp: 0, vp: 0 } },
    factions: {},
    units: {
      a: { id: 'a', owner: 1, status: 1, models: [model('a1', 100)], meta: { keywords: ['INFANTRY'] }, flags: {} },
      t: { id: 't', owner: 2, status: 1, models: [model('t1', 500)], meta: { keywords: ['INFANTRY'] }, flags: {} },
    },
    board: { terrain_features: [] },
    phase_log: [],
    history: [],
  } as State;
}
const vis = (s: Dict): boolean => checkTargetVisibilityCore(s.units.a, s.units.t, 12, false, 'gun', s, { memo: createTargetingMemo() }).visible;

function ctxWith(handler: Partial<PhaseHandler>): EngineContext {
  const handlers = Object.values(Phase).map((p) => ({
    phase: p,
    actionTypes: new Set(['ACT']),
    validate: () => ({ valid: true }),
    process: (): ProcessResult => ({ success: true, changes: [] }),
    ...(p === Phase.SHOOTING ? handler : {}),
  })) as PhaseHandler[];
  return createContext({ registry: new PhaseRegistry(handlers) });
}

test('pipeline: caches are off while a handler runs, and a direct write there is seen afterwards', () => {
  const s = gameState();
  trackState(s);
  assert.equal(isTrackedState(s), true);
  assert.equal(vis(s), true, 'cached verdict (target 10" away)');
  const seen: Dict[] = [];
  const ctx = ctxWith({
    process: (_c: EngineContext, st: State, _a: Action, _tx: Tx): ProcessResult => {
      seen.push({ trackedBefore: isTrackedState(st) });
      // A direct write, as damage.ts makes (no diff, no applier).
      (st as Dict).units.t.models[0].alive = false;
      seen.push({ visInside: vis(st) });
      return { success: true, changes: [] };
    },
  });
  const e0 = stateEpoch(s);
  const r = dispatch(ctx, s, { type: 'ACT', player: 1 });
  assert.equal(r.success, true);
  assert.deepEqual(seen, [{ trackedBefore: false }, { visInside: false }], 'no cache inside the pipeline');
  assert.ok(stateEpoch(s) > e0, 'leaving the pipeline bumps the epoch even with no batch applied');
  assert.equal(isTrackedState(s), true);
  assert.equal(vis(s), false, 'the direct write is seen after the pipeline');
});

test('pipeline: every pipeline entry point runs with caches off (dispatch, startPhase, endOfFrame when present)', () => {
  const entries: string[] = [];
  const handler: Partial<PhaseHandler> = {
    enter: (_c, st) => {
      entries.push(`enter:${isTrackedState(st)}`);
    },
    process: (_c, st) => {
      entries.push(`process:${isTrackedState(st)}`);
      return { success: true, changes: [] };
    },
    endOfFrame: (_c: EngineContext, st: State) => {
      entries.push(`endOfFrame:${isTrackedState(st)}`);
    },
  } as Partial<PhaseHandler>;
  const ctx = ctxWith(handler);
  const s = gameState();
  startPhase(ctx, s);
  dispatch(ctx, s, { type: 'ACT', player: 1 });
  // endOfFrame joins the pipeline in the integrated tree: it must be wrapped like the others.
  const eof = (core as Dict).endOfFrame as ((c: EngineContext, st: State) => unknown) | undefined;
  if (eof !== undefined) eof(ctx, s);
  assert.deepEqual(entries.filter((x) => x.endsWith(':true')), [], `an entry point ran with caches on: ${entries.join(', ')}`);
  assert.ok(entries.includes('enter:false') && entries.includes('process:false'));
  if (eof !== undefined) assert.ok(entries.includes('endOfFrame:false'));
  assert.equal(isTrackedState(s), true, 'tracked again once the pipeline returns');
});

test('pipeline depth: nested entries keep caches off until the outermost exit', () => {
  const s = gameState();
  trackState(s);
  enterPipeline(s);
  enterPipeline(s);
  exitPipeline(s);
  assert.equal(isTrackedState(s), false);
  exitPipeline(s);
  assert.equal(isTrackedState(s), true);
});

test('epoch audit: a direct write outside the pipeline after a cache read is reported; appliers, the pipeline and loadout stamps are not', () => {
  const s = gameState();
  trackState(s);
  const audit = installEpochAudit();
  try {
    // Applier writes: never reported.
    vis(s);
    applyChanges(s, [{ op: 'set', path: 'units.t.models.0.position.x', value: 520 }]);
    vis(s);
    // Pipeline direct writes: never reported (the caches are off there, and the exit bumps).
    const ctx = ctxWith({
      process: (_c: EngineContext, st: State): ProcessResult => {
        (st as Dict).units.t.models[0].current_wounds = 0;
        return { success: true, changes: [] };
      },
    });
    dispatch(ctx, s, { type: 'ACT', player: 1 });
    vis(s);
    // The lazy loadout stamp (AUDIT_UNREAD_KEYS): allowed.
    (s as Dict).units.a._loadout_version = 3;
    (s as Dict).units.a.models[0].ranged_loadout = ['gun'];
    bumpStateEpoch(s);
    assert.deepEqual(audit.failures.slice(), []); // (a copy: keeps audit.failures' type for the asserts below)
    // A direct write outside the pipeline, after a read in the same epoch: reported.
    vis(s);
    (s as Dict).units.t.models[0].alive = false;
    bumpStateEpoch(s);
    assert.equal(audit.failures.length, 1);
    assert.equal(audit.failures[0].kind, 'state');
    assert.equal(audit.failures[0].path, 'units.t.models[0].alive');
    // In-place terrain writes are reported even across epochs (the LoS table outlives them).
    vis(s);
    ((s as Dict).board.terrain_features as unknown[]).push({ id: 'w', type: 'ruins', polygon: [] });
    bumpStateEpoch(s);
    vis(s);
    audit.flush();
    assert.ok(audit.failures.some((f) => f.kind === 'terrain' && f.path.startsWith('[0][0]')), JSON.stringify(audit.failures));
    assert.ok(audit.stats.reads > 0 && audit.stats.epochsChecked > 0);
  } finally {
    audit.uninstall();
  }
});

test('withEpochCaches: a declared read-only region inside the pipeline has the caches on, between two epoch bumps; the audit checks it writes nothing', () => {
  const s = gameState();
  trackState(s);
  assert.equal(vis(s), true, 'cached before the pipeline');
  const audit = installEpochAudit();
  const seen: Dict[] = [];
  try {
    const ctx = ctxWith({
      process: (_c: EngineContext, st: State): ProcessResult => {
        (st as Dict).units.t.models[0].alive = false; // a direct write, as damage.ts makes
        const e0 = stateEpoch(st);
        seen.push({
          region: withEpochCaches(st, () => ({ tracked: isTrackedState(st), bumped: stateEpoch(st) > e0, vis: vis(st), again: vis(st) })),
          after: { tracked: isTrackedState(st), bumped: stateEpoch(st) > e0 + 1 },
        });
        // A region that writes (not read-only): the audit reports it at the exit bump.
        withEpochCaches(st, () => {
          vis(st);
          (st as Dict).units.t.models[0].position.x = 900;
        });
        return { success: true, changes: [] };
      },
    });
    dispatch(ctx, s, { type: 'ACT', player: 1 });
    audit.flush();
  } finally {
    audit.uninstall();
  }
  assert.deepEqual(seen, [{ region: { tracked: true, bumped: true, vis: false, again: false }, after: { tracked: false, bumped: true } }], 'fresh epoch: the earlier verdict is not reused; caches off again after');
  assert.equal(audit.failures.length, 1, JSON.stringify(audit.failures));
  assert.equal(audit.failures[0].path, 'units.t.models[0].position.x');
  // Outside the pipeline it is just fn().
  const e = stateEpoch(s);
  assert.equal(withEpochCaches(s, () => isTrackedState(s)), true);
  assert.equal(stateEpoch(s), e);
});

test('content-keyed caches (shared LoS table, prepared terrain) stay on inside the pipeline and see direct geometry writes', () => {
  const s = gameState() as Dict;
  // A wall between x = 280 and 320 (y 0-400): a target at (500, 100) is hidden from (100, 100); at (500, 900) it is not.
  s.board.terrain_features = [{ id: 'wall', type: 'ruins', height_category: 'tall', traits: ['dense'], polygon: [{ x: 280, y: 0 }, { x: 320, y: 0 }, { x: 320, y: 400 }, { x: 280, y: 400 }], walls: [] }];
  trackState(s);
  const los = (st: Dict): boolean => checkLineOfSight(st.units.a.models[0], st.units.t.models[0], st, { memo: createTargetingMemo() });
  const fresh = (st: Dict): boolean => los(structuredClone(st));
  const before = los(s);
  assert.equal(before, fresh(s));
  const seen: Dict[] = [];
  const ctx = ctxWith({
    process: (_c: EngineContext, st: State): ProcessResult => {
      const sd = st as Dict;
      seen.push({ inPipeline: !isTrackedState(st) && isContentTracked(st), los: los(sd), fresh: fresh(sd) });
      sd.units.t.models[0].position = { x: 500, y: 900 }; // direct write: a new geometry key
      seen.push({ los: los(sd), fresh: fresh(sd) });
      sd.units.t.models[0].position = { x: 500, y: 100 };
      seen.push({ los: los(sd), fresh: fresh(sd) });
      return { success: true, changes: [] };
    },
  });
  dispatch(ctx, s as State, { type: 'ACT', player: 1 });
  assert.equal(seen[0].inPipeline, true);
  for (const r of seen) assert.equal(r.los, r.fresh, JSON.stringify(seen));
  assert.notEqual(seen[1].los, seen[2].los, `the wall matters in this layout: ${JSON.stringify(seen)}`);
});
