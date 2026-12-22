// rules/targeting.ts getEligibleTargets runs as a READ-ONLY region (core/epoch.ts withEpochCaches):
// inside the pipeline its epoch caches (weapon profiles, visibility) are on for the query, between
// an entry and an exit bump. A direct write the pipeline made before the query (as damage.ts makes)
// must never meet an answer cached before it, and the query itself must write nothing the caches
// read (the epoch audit checks every epoch opened inside).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { targetingDeps } from './support/targeting-deps.ts';
import * as T from '../src/rules/targeting.ts';
import { createContext, dispatch, installEpochAudit, isTrackedState, PhaseRegistry, stateEpoch, trackState } from '../src/core/index.ts';
import type { EngineContext, PhaseHandler, ProcessResult, State } from '../src/core/index.ts';
import { Phase } from '../src/state/schema.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

const lm = (id: string, x: number, y: number): Obj => ({ id, alive: true, wounds: 2, current_wounds: 2, base_mm: 32, base_type: 'circular', position: { x, y } });
const shooter = (models: Obj[]): Obj => ({ id: 'U_CUST', owner: 1, status: 1, flags: {}, models, meta: { name: 'Custodian Guard', display_name: 'Custodian Guard', keywords: ['INFANTRY'], stats: {}, weapons: [{ id: 'spear_bolt', name: 'Guardian spear', type: 'Ranged', range: '24', attacks: '2', ballistic_skill: '2', strength: '4', ap: '-1', damage: '2' }], abilities: [] } });
const orks = (id: string, models: Obj[]): Obj => ({ id, owner: 2, status: 1, flags: {}, models, meta: { name: 'Stormboyz', display_name: 'Stormboyz', keywords: ['INFANTRY'], stats: { toughness: 5, save: 5 }, weapons: [], abilities: [] } });

function gameState(): State {
  return {
    meta: { phase: Phase.SHOOTING, active_player: 1, battle_round: 1, turn_number: 1, first_turn_player: 1, defender: 1, game_config: { player1_type: 'AI', player2_type: 'AI' } },
    players: { '1': { cp: 0, vp: 0 }, '2': { cp: 0, vp: 0 } },
    factions: {},
    units: {
      U_CUST: shooter([lm('s1', 400, 2000), lm('s2', 400, 2045)]),
      U_NEAR: orks('U_NEAR', [lm('n1', 400, 1400), lm('n2', 400, 1355)]),
      U_OTHER: orks('U_OTHER', [lm('o1', 900, 1500)]),
    },
    board: { terrain_features: [] },
    terrain_features: [],
    phase_log: [],
    history: [],
  } as unknown as State;
}

function ctxWith(process: PhaseHandler['process']): EngineContext {
  const handlers = Object.values(Phase).map((p) => ({
    phase: p,
    actionTypes: new Set(['ACT']),
    validate: () => ({ valid: true }),
    process: (): ProcessResult => ({ success: true, changes: [] }),
    ...(p === Phase.SHOOTING ? { process } : {}),
  })) as PhaseHandler[];
  return createContext({ registry: new PhaseRegistry(handlers) });
}

const keys = (r: object): string[] => Object.keys(r);

test('getEligibleTargets in a dispatch after a direct write: a fresh epoch (no answer cached before is reused), caches off again after, nothing written inside', () => {
  const d = targetingDeps();
  const s = gameState();
  trackState(s);
  // Outside the pipeline: the caches fill at this epoch.
  assert.deepEqual(keys(T.getEligibleTargets('U_CUST', s as Obj, d)), ['U_NEAR', 'U_OTHER']);
  const audit = installEpochAudit();
  const seen: Obj[] = [];
  try {
    const ctx = ctxWith((_c: EngineContext, st: State): ProcessResult => {
      // Direct writes, as damage / moves make inside a handler (no diff, no applier, no bump).
      for (const m of (st as Obj).units.U_NEAR.models) m.position = { x: 400, y: 100 }; // now 47" away
      (st as Obj).units.U_OTHER.models[0].alive = false;
      const e0 = stateEpoch(st);
      const first = keys(T.getEligibleTargets('U_CUST', st as Obj, d));
      const again = keys(T.getEligibleTargets('U_CUST', st as Obj, d));
      const fresh = keys(T.getEligibleTargets('U_CUST', structuredClone(st) as Obj, d)); // untracked copy: no cache at all
      seen.push({ first, again, fresh, bumped: stateEpoch(st) > e0, trackedAfter: isTrackedState(st) });
      return { success: true, changes: [] };
    });
    dispatch(ctx, s, { type: 'ACT', player: 1 });
    audit.flush();
  } finally {
    audit.uninstall();
  }
  assert.deepEqual(seen, [{ first: [], again: [], fresh: [], bumped: true, trackedAfter: false }]);
  assert.deepEqual(audit.failures, [], 'the query wrote nothing a cache reads');
  assert.ok(audit.stats.reads > 0, `the region read the caches: ${JSON.stringify(audit.stats)}`);
});

test('getEligibleTargets with a separate visibility board: both boards are lifted for the query, and the answer equals the uncached one', () => {
  const d = targetingDeps();
  const s = gameState();
  trackState(s);
  const seen: Obj[] = [];
  const ctx = ctxWith((_c: EngineContext, st: State): ProcessResult => {
    // Snap shooting's shape: a derived copy for targeting, the live board for visibility.
    const copy = structuredClone(st) as Obj;
    const scoped = T.getEligibleTargets('U_CUST', copy, d, false, null, false, { visibilityBoard: st as Obj });
    const plain = T.getEligibleTargets('U_CUST', structuredClone(st) as Obj, d);
    seen.push({ scoped, plain, trackedAfter: isTrackedState(st) });
    return { success: true, changes: [] };
  });
  dispatch(ctx, s, { type: 'ACT', player: 1 });
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].scoped, seen[0].plain);
  assert.equal(seen[0].trackedAfter, false);
});
