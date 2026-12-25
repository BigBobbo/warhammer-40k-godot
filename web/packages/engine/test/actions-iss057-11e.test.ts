// Port of 40k/tests/test_iss057_actions_11e.gd (25 checks in Godot): the 11e
// ACTIONS system (16.00-16.01) through the rulebook's example action (Deploy
// Device): every eligibility gate, the shoot / charge locks on start, the
// unit keyword filter, the once-per-turn use limit, movement cancelling the
// action, completion at the trigger, battle-shock blocking completion, the
// lock consumers (ShootingTypes / the charge move type) and PhaseManager's
// end-of-turn completion hook.
//
// Godot -> TS mapping:
//  * ActionsManager's static registry -> an ActionRegistry passed to the calls
//    (clear_registry / register_action on it).
//  * `_use_counts` is state here (mission_manager.action_use_counts, returned
//    by startAction as a diff in `changes`). Godot bumps its static counter
//    without touching the board the test passes, so the port applies ONLY that
//    counter diff to the test board after each start (the board's unit flags
//    stay untouched, as in Godot).
//  * `GameConstants.edition = 10` -> NOT PORTABLE: the engine is 11th edition
//    only (plan §10.1; EngineContext.edition is the literal 11). The check
//    "actions are 11e-only" is listed in NOT_PORTABLE, not asserted.
//  * PhaseManager._complete_actions_11e on GameState -> completeActions11e on
//    a state (the fixture's autoload state, as the Godot test uses the live one).
import { MISSION_CARDS } from './support/mission-cards.ts';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/engine/index.ts';
import { PhaseRegistry, applyStateChanges } from '../src/core/index.ts';
import { Tx } from '../src/core/tx.ts';
import { ActionRegistry, canStartAction, completeActions, completeActions11e, definitionsFor, getStartableActions, initializeDispositions11e, missionActionDefinitions, onUnitMoved, startAction } from '../src/missions/primary/index.ts';
import type { StartActionResult } from '../src/missions/primary/index.ts';
import { availableShootingTypes } from '../src/rules/shootingtypes/index.ts';
import { getMoveType } from '../src/rules/movetypes/index.ts';
import type { MoveEnv } from '../src/rules/movetypes/index.ts';
import { engagementDeps } from '../src/rules/targeting-deps.ts';
import { createTargetingMemo } from '../src/rules/visibility.ts';
import { targetingDeps } from './support/targeting-deps.ts';
import { GODOT_LOGS, comparableLogs, initialState } from './support/primary-fixture.ts';

type O = { [k: string]: any };

/** Godot checks that exercise 10e code (plan §10.1): not ported. */
export const NOT_PORTABLE = ['actions are 11e-only'];

function board(): O {
  return {
    units: {
      U_INF: {
        id: 'U_INF',
        owner: 1,
        flags: {},
        meta: { keywords: ['INFANTRY'], stats: { objective_control: 2 } },
        models: [{ id: 'm0', alive: true, base_mm: 32, base_type: 'circular', position: { x: 500, y: 500 } }],
      },
      U_TITAN: {
        id: 'U_TITAN',
        owner: 1,
        flags: {},
        meta: { keywords: ['TITANIC', 'VEHICLE'], stats: { objective_control: 8 } },
        models: [{ id: 't0', alive: true, base_mm: 160, base_type: 'circular', position: { x: 1000, y: 1000 } }],
      },
      U_FOE: {
        id: 'U_FOE',
        owner: 2,
        flags: {},
        meta: { keywords: ['INFANTRY'], stats: { objective_control: 1 } },
        models: [{ id: 'e0', alive: true, base_mm: 32, base_type: 'circular', position: { x: 2000, y: 2000 } }],
      },
    },
    meta: {},
  };
}

/** Godot's static `_use_counts` bump: apply only the counter diff of a start to the test board. */
function bumpUseCounter(b: O, r: StartActionResult): void {
  applyStateChanges(b, r.changes.filter((c) => c.path.startsWith('mission_manager.action_use_counts.')));
}

test('test_iss057_actions_11e (24 of 25 Godot checks; the 10e one is not portable)', () => {
  const results: { label: string; ok: boolean; detail: string }[] = [];
  const check = (label: string, cond: boolean, detail: unknown = ''): void => {
    results.push({ label, ok: cond, detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
  };
  const logs: string[] = [];
  const push = (m: string): void => {
    logs.push(m);
  };
  const ctx = createContext({ data: { missionCards: MISSION_CARDS }, registry: new PhaseRegistry(), logger: { debug: push, info: push, warn: push, error: push } });
  const reg = new ActionRegistry();
  reg.clearRegistry();
  reg.registerAction({ id: 'deploy_device', name: 'Deploy Device', starts: 'shooting', units: { keywords: ['INFANTRY'] }, use_limit: 'once_per_turn', completes: 'end_of_turn', effect: 'set_up_marker' });

  // -- 16.01 eligibility gates --
  check('eligible infantry can start', canStartAction(ctx, 'U_INF', board()).eligible);
  let b = board();
  b.units.U_INF.flags.battle_shocked = true;
  check('battle-shocked cannot start', !canStartAction(ctx, 'U_INF', b).eligible);
  b = board();
  b.units.U_INF.meta.stats.objective_control = 0;
  check('OC 0 cannot start', !canStartAction(ctx, 'U_INF', b).eligible);
  b = board();
  b.units.U_INF.flags.advanced = true;
  check('advanced this turn cannot start', !canStartAction(ctx, 'U_INF', b).eligible);
  b = board();
  b.units.U_FOE.models[0].position = { x: 530, y: 500 };
  check('engaged cannot start', !canStartAction(ctx, 'U_INF', b).eligible);
  b.units.U_FOE.models[0].position = { x: 1030, y: 1000 };
  check('TITANIC can start while engaged', canStartAction(ctx, 'U_TITAN', b).eligible);
  b = board();
  b.units.U_INF.meta.keywords = ['AIRCRAFT'];
  b.units.U_INF.meta.stats.objective_control = 2;
  check('AIRCRAFT cannot start', !canStartAction(ctx, 'U_INF', b).eligible);

  // -- starting: locks + unit filter + use limit --
  b = board();
  const r = startAction(ctx, 'U_INF', 'deploy_device', b, 1, 2, reg);
  check('start succeeds with diffs', r.success && r.changes.length >= 3, r);
  bumpUseCounter(b, r);
  let lockedShoot = false;
  let lockedCharge = false;
  for (const c of r.changes) {
    if (String(c.path).includes('cannot_shoot')) lockedShoot = true;
    if (String(c.path).includes('cannot_charge')) lockedCharge = true;
  }
  check('starting locks shooting and charging until end of turn', lockedShoot && lockedCharge);
  const rt = startAction(ctx, 'U_TITAN', 'deploy_device', b, 1, 2, reg);
  check('unit keyword filter enforced (TITANIC lacks INFANTRY)', !rt.success, rt);
  let r2 = startAction(ctx, 'U_INF', 'deploy_device', b, 1, 2, reg);
  check('once-per-turn use limit enforced', !r2.success, r2);
  r2 = startAction(ctx, 'U_INF', 'deploy_device', b, 1, 3, reg);
  check('a new turn resets the limit', r2.success);
  bumpUseCounter(b, r2);
  reg.registerAction({ id: 'titan_task', name: 'T', starts: 'shooting', units: { keywords: ['TITANIC'] }, use_limit: '', completes: 'end_of_turn', effect: 'x' });
  const rtitan = startAction(ctx, 'U_TITAN', 'titan_task', board(), 1, 2, reg);
  let titanShootLocked = false;
  for (const c of rtitan.changes) if (String(c.path).includes('cannot_shoot')) titanShootLocked = true;
  check('TITANIC units may still shoot while performing an action', rtitan.success && !titanShootLocked);

  // -- movement cancels (except pile-in/consolidation) --
  const performing = { flags: { performing_action: 'deploy_device' } };
  check('a normal move cancels the action', onUnitMoved('U_INF', performing, 'normal').length > 0);
  check('pile-in does NOT cancel', onUnitMoved('U_INF', performing, 'pile_in').length === 0);
  check('consolidation does NOT cancel', onUnitMoved('U_INF', performing, 'consolidation').length === 0);

  // -- completion at the trigger --
  b = board();
  b.units.U_INF.flags.performing_action = 'deploy_device';
  let done = completeActions(b, 'end_of_turn', reg);
  check('action completes at end of turn with its effect', done.completed.length === 1 && done.completed[0].effect === 'set_up_marker', done);
  b.units.U_INF.flags.performing_action = 'deploy_device';
  b.units.U_INF.flags.battle_shocked = true;
  done = completeActions(b, 'end_of_turn', reg);
  check('battle-shock prevents completion (01.07)', done.completed.length === 0 && done.changes.length > 0, done);

  // -- step 2: lock consumers + end-of-turn hook --
  const d = targetingDeps();
  const lb = board();
  lb.units.U_INF.meta.weapons = [{ name: 'Rifle', type: 'Ranged', range: '24', attacks: '2', ballistic_skill: '3', strength: '4', ap: '0', damage: '1', special_rules: '' }];
  lb.units.U_INF.flags.cannot_shoot = true;
  check('cannot_shoot lock: no shooting type selectable', availableShootingTypes('U_INF', lb, d).length === 0, availableShootingTypes('U_INF', lb, d));
  delete lb.units.U_INF.flags.cannot_shoot;
  check('lock cleared: normal shooting selectable again', JSON.stringify(availableShootingTypes('U_INF', lb, d)) === JSON.stringify(['normal']));
  const cb = board();
  cb.units.U_FOE.models[0].position = { x: 700, y: 500 };
  cb.units.U_INF.flags.cannot_charge = true;
  const env: MoveEnv = { ctx, state: cb, eng: engagementDeps({ memo: createTargetingMemo() }) };
  check('cannot_charge lock: charge template refuses', !getMoveType('charge')!.eligible(env, 'U_INF', cb).eligible);
  delete cb.units.U_INF.flags.cannot_charge;
  check('lock cleared: charge eligible again', getMoveType('charge')!.eligible(env, 'U_INF', cb).eligible);
  const gsState = initialState();
  check('PhaseManager + GameState present', gsState !== null);
  gsState.units.U_HOOK_TEST = {
    id: 'U_HOOK_TEST',
    owner: 1,
    flags: { performing_action: 'deploy_device' },
    meta: { keywords: ['INFANTRY'], stats: {} },
    models: [{ id: 'm0', alive: true, base_mm: 32, base_type: 'circular', position: { x: 600, y: 600 } }],
  };
  completeActions11e(ctx, gsState, new Tx(gsState), 1, reg);
  const hf = gsState.units.U_HOOK_TEST.flags;
  check('turn_ending hook completed the action through the diff pipeline', (hf.performing_action ?? 'x') === '' && (hf.action_completed ?? '') === 'deploy_device', hf);
  delete gsState.units.U_HOOK_TEST;
  reg.clearRegistry();

  assert.deepEqual(comparableLogs(logs), GODOT_LOGS.test_iss057_actions_11e);
  const failed = results.filter((x) => !x.ok);
  assert.deepEqual(failed, [], failed.map((f) => `FAIL: ${f.label} -- ${f.detail}`).join('\n'));
  assert.equal(results.length + NOT_PORTABLE.length, 25, 'every Godot check is ported or listed as not portable');
});

test('derived registry: hold_position only when no card registers a mission action; mission actions survive a load (R9)', () => {
  const ctx = createContext({ data: { missionCards: MISSION_CARDS }, registry: new PhaseRegistry() });
  const state = initialState();
  // the fixture's cards (TH vs TH: Battlefield Dominance) register nothing -> _ensure_defaults' Hold Position
  assert.deepEqual(definitionsFor(state).map(([id]) => id), ['hold_position']);
  initializeDispositions11e(ctx, state, new Tx(state), 'priority_assets', 'priority_assets');
  assert.deepEqual(definitionsFor(state).map(([id]) => id), ['mission_sabotage_p1', 'mission_sabotage_p2']);
  // a save/load (a fresh process reading the dump) keeps them: derived from state, not registered
  const loaded = structuredClone(state);
  assert.deepEqual(missionActionDefinitions(loaded).map((x) => x.id), ['mission_sabotage_p1', 'mission_sabotage_p2']);
});


describe('fixed: PM1 (no placeholder HOLD POSITION action)', () => {
  // Godot registers hold_position as a placeholder "usable ... before a mission pack is provided" (ActionsManager.gd:35-50);
  // 11e 16.01: "The actions players can use can be found in other publications such as mission packs"
  // (docs/rules/40k_11th_edition_core_rules.txt:2792-2796) and no 11e source defines HOLD POSITION. Fixed: only the
  // mission cards' actions exist (the board's meta.rules_profile, godotDefectOn).
  const fixed = (s: O): O => {
    s.meta = { ...(s.meta ?? {}), rules_profile: { fixed: ['PM1'] } };
    return s;
  };
  test('a game whose cards register no action has none: no START_ACTION is offered', () => {
    const ctx = createContext({ data: { missionCards: MISSION_CARDS }, registry: new PhaseRegistry() });
    // the eligible INFANTRY unit of this file's board (no mission card registers anything there), faithful: Godot's
    // Hold Position is startable — so the fixed check below is not vacuous
    assert.deepEqual(getStartableActions(ctx, 'U_INF', board(), 1, 1).map((a) => a.id), ['hold_position'], 'faithful: Hold Position');
    assert.deepEqual(definitionsFor(fixed(initialState())).map(([id]) => id), [], 'fixed: no definitions without card actions');
    assert.deepEqual(getStartableActions(ctx, 'U_INF', fixed(board()), 1, 1), [], 'fixed: nothing to start (no START_ACTION)');
  });
  test('a game whose cards register actions offers only those', () => {
    const ctx = createContext({ data: { missionCards: MISSION_CARDS }, registry: new PhaseRegistry() });
    const state = fixed(initialState());
    initializeDispositions11e(ctx, state, new Tx(state), 'priority_assets', 'priority_assets');
    assert.deepEqual(definitionsFor(state).map(([id]) => id), ['mission_sabotage_p1', 'mission_sabotage_p2']);
    const offered = new Set(Object.keys(state.units ?? {}).flatMap((uid) => getStartableActions(ctx, uid, state, 1, 1).map((a) => a.id)));
    assert.ok(!offered.has('hold_position'), `offered: ${[...offered].join(', ')}`);
  });
});
