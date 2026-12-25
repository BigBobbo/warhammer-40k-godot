// Core pipeline, phase machine and turn order (src/core/) on crafted states.
// The end-to-end oracle is test/replay.test.ts (a whole Godot game in recorded
// mode); these cases cover branches that game does not reach. Expected values
// are from reading the Godot sources named in each test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cloneValue,
  completePhase,
  createContext,
  dispatch,
  nextPhase,
  orderedTurnEndingHooks,
  PhaseRegistry,
  runTurnEndingHooks,
  startPhase,
  Tx,
  undo,
} from '../src/core/index.ts';
import type { Action, EngineContext, PhaseHandler, PhaseStepResult, ProcessResult, State, TurnEndingHook } from '../src/core/index.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';

type Obj = { [key: string]: any };

function unit(owner: number, status: number, extra: Obj = {}): Obj {
  return { owner, status, flags: {}, meta: { keywords: [] }, models: [{ id: 'm1', alive: true }], ...extra };
}

function baseState(phase: number, units: Obj = {}): State {
  return {
    meta: { phase, active_player: 1, battle_round: 1, turn_number: 1, first_turn_player: 1, defender: 1, game_config: { player1_type: 'HUMAN', player2_type: 'AI' } },
    players: { '1': { cp: 0, vp: 0 }, '2': { cp: 0, vp: 0 } },
    factions: {},
    units,
    board: {},
    phase_log: [],
    history: [],
  };
}

interface FakeOpts {
  types?: string[];
  process?: (state: State, action: Action, tx: Tx) => ProcessResult;
  enter?: (state: State, tx: Tx) => PhaseStepResult | void;
  exit?: (state: State, tx: Tx) => PhaseStepResult | void;
  shouldComplete?: (state: State) => boolean;
  completionHold?: (state: State) => string | null;
  valid?: boolean;
}

function fake(phase: number, o: FakeOpts = {}): PhaseHandler {
  return {
    phase,
    actionTypes: new Set(o.types ?? ['ACT', 'DEPLOY_UNIT', 'END']),
    enter: o.enter ? (_c, s, tx) => o.enter!(s, tx) : undefined,
    exit: o.exit ? (_c, s, tx) => o.exit!(s, tx) : undefined,
    validate: () => (o.valid === false ? { valid: false, errors: ['nope'] } : { valid: true }),
    process: (_c, s, a, tx) => (o.process ? o.process(s, a, tx) : { success: true, changes: [] }),
    shouldComplete: o.shouldComplete ? (_c, s) => o.shouldComplete!(s) : undefined,
    completionHold: o.completionHold ? (_c, s) => o.completionHold!(s) : undefined,
  };
}

/** A registry with a plain handler for every phase, overridden where given. */
function ctxWith(overrides: PhaseHandler[] = [], extra: Partial<EngineContext> = {}): EngineContext {
  const by = new Map(overrides.map((h) => [h.phase, h]));
  const handlers = Object.values(Phase).map((p) => by.get(p) ?? fake(p));
  return createContext({ registry: new PhaseRegistry(handlers), ...extra });
}

const json = (v: unknown): string => JSON.stringify(v);

test('nextPhase is PhaseManager._get_next_phase', () => {
  const P = Phase;
  const table: [number, number][] = [
    [P.FORMATIONS, P.ROLL_OFF],
    [P.ROLL_OFF, P.DEPLOYMENT],
    [P.DEPLOYMENT, P.REDEPLOYMENT],
    [P.REDEPLOYMENT, P.FIRST_TURN_ROLLOFF],
    [P.FIRST_TURN_ROLLOFF, P.SCOUT],
    [P.SCOUT, P.COMMAND],
    [P.SCOUT_MOVES, P.COMMAND],
    [P.COMMAND, P.MOVEMENT],
    [P.MOVEMENT, P.SHOOTING],
    [P.SHOOTING, P.CHARGE],
    [P.CHARGE, P.FIGHT],
    [P.FIGHT, P.SCORING],
    [P.SCORING, P.COMMAND],
    [P.MORALE, P.COMMAND],
    [99, P.DEPLOYMENT],
  ];
  for (const [from, to] of table) assert.equal(nextPhase(from), to, `from ${from}`);
});

test('dispatch failures: no handler, unported action, invalid; none of them changes state', () => {
  const s = baseState(Phase.MOVEMENT);
  const before = json(s);
  const empty = createContext({ registry: new PhaseRegistry() });
  assert.equal(dispatch(empty, s, { type: 'ACT' }).failure, 'no_handler');
  const c = ctxWith([fake(Phase.MOVEMENT, { types: ['OTHER'] })]);
  assert.equal(dispatch(c, s, { type: 'ACT' }).failure, 'unported_action');
  const r = dispatch(ctxWith([fake(Phase.MOVEMENT, { valid: false })]), s, { type: 'ACT' });
  assert.equal(r.failure, 'invalid');
  assert.equal(r.error, 'nope');
  assert.equal(json(s), before);
});

test('a failed process keeps its mid-action writes (no rollback, as Godot) and reports them for undo', () => {
  const s = baseState(Phase.MOVEMENT);
  const before = cloneValue(s);
  const c = ctxWith([
    fake(Phase.MOVEMENT, {
      process: (_s, _a, tx) => {
        tx.apply('mid_action', [{ op: 'set', path: 'meta.x', value: 1 }]);
        return { success: false, error: 'boom' };
      },
    }),
  ]);
  const r = dispatch(c, s, { type: 'ACT' });
  assert.equal(r.failure, 'failed');
  assert.equal(s.meta.x, 1);
  assert.equal(s.phase_log.length, 0);
  undo(s, r);
  assert.equal(json(s), json(before));
});

test('a successful action: mid-action batch, result diffs, phase log (stripped, player filled), events, undo', () => {
  const s = baseState(Phase.MOVEMENT);
  const before = cloneValue(s);
  const c = ctxWith([
    fake(Phase.MOVEMENT, {
      process: (_s, _a, tx) => {
        tx.apply('mid_action', [{ op: 'set', path: 'meta.mid', value: true }]);
        return { success: true, changes: [{ op: 'set', path: 'players.1.cp', value: 5 }], log_text: 'did it', dice: [6] };
      },
    }),
  ]);
  const r = dispatch(c, s, { type: 'ACT', unit_id: 'U', _replay_diffs: [1], _ai_thinking_steps: [2] });
  assert.ok(r.success);
  assert.deepEqual(r.batches.map((b) => b.source), ['mid_action', 'result', 'phase_log']);
  assert.equal(s.players['1'].cp, 5);
  assert.deepEqual(r.result?.dice, [6]);
  assert.deepEqual(s.phase_log, [{ type: 'ACT', unit_id: 'U', player: 1, _log_text: 'did it' }]);
  assert.deepEqual(r.events, [{ type: 'action_taken', actionType: 'ACT', player: 1, phase: Phase.MOVEMENT }]);
  undo(s, r);
  assert.equal(json(s), json(before));
});

test('deployment alternation (TurnManager.check_deployment_alternation), incl. TITANIC skip and one side left', () => {
  const units = {
    A1: unit(1, UnitStatus.UNDEPLOYED, { meta: { keywords: ['TITANIC'] } }),
    A2: unit(1, UnitStatus.UNDEPLOYED),
    A3: unit(1, UnitStatus.UNDEPLOYED),
    B1: unit(2, UnitStatus.UNDEPLOYED),
    B2: unit(2, UnitStatus.UNDEPLOYED),
    B3: unit(2, UnitStatus.UNDEPLOYED, { attached_to: 'B2' }), // deploys with its bodyguard: not counted
  };
  const s = baseState(Phase.DEPLOYMENT, units);
  const deploy = (id: string): void => {
    const r = dispatch(ctxWith([fake(Phase.DEPLOYMENT, { process: () => ({ success: true, changes: [{ op: 'set', path: `units.${id}.status`, value: UnitStatus.DEPLOYED }] }) })]), s, {
      type: 'DEPLOY_UNIT',
      unit_id: id,
    });
    assert.ok(r.success, id);
  };
  deploy('A1'); // TITANIC by P1: P1 skips its next turn
  assert.equal(s.meta.active_player, 2);
  assert.deepEqual(s.phase_state.deployment.titanic_skips, { '1': 1 });
  deploy('B1'); // would pass to P1, but P1 skips: back to P2
  assert.equal(s.meta.active_player, 2);
  assert.deepEqual(s.phase_state.deployment.titanic_skips, { '1': 0 });
  deploy('B2'); // P2 has nothing left (B3 is attached): only P1 has units -> P1, skips cleared
  assert.equal(s.meta.active_player, 1);
  assert.deepEqual(s.phase_state.deployment.titanic_skips, {});
  deploy('A2');
  assert.equal(s.meta.active_player, 1);
});

test('SCOUT completion applies the roll-off first-turn player, then COMMAND starts (events, history commit)', () => {
  const s = baseState(Phase.SCOUT);
  s.meta.first_turn_player = 2;
  s.meta.active_player = 1;
  const c = ctxWith([fake(Phase.SCOUT, { shouldComplete: () => true })]);
  const r = dispatch(c, s, { type: 'END' });
  assert.equal(s.meta.phase, Phase.COMMAND);
  assert.equal(s.meta.active_player, 2);
  assert.deepEqual(s.phase_log, []);
  assert.deepEqual(s.history, [{ turn: 1, phase: Phase.SCOUT, actions: [{ type: 'END', player: 1 }] }]);
  assert.deepEqual(
    r.events.map((e) => e.type),
    ['action_taken', 'phase_completed', 'active_player_changed', 'battle_round_started', 'turn_started', 'phase_changed'],
  );
});

test('history is capped (oldest phase first out)', () => {
  const s = baseState(Phase.COMMAND);
  s.history = [{ turn: 1, phase: 1, actions: [] }, { turn: 1, phase: 2, actions: [] }];
  const c = ctxWith([fake(Phase.COMMAND, { shouldComplete: () => true })], { options: { maxHistoryEntries: 2 } });
  dispatch(c, s, { type: 'ACT' });
  assert.deepEqual(s.history.map((h: Obj) => h.phase), [2, Phase.COMMAND]);
});

test('phase exit: exit() writes, phase-scoped unit flags cleared; enter() writes', () => {
  const s = baseState(Phase.MOVEMENT, { U: unit(1, UnitStatus.DEPLOYED, { flags: { embarked_this_phase: true, keep: 1 } }) });
  const c = ctxWith([
    fake(Phase.MOVEMENT, { shouldComplete: () => true, exit: () => ({ changes: [{ op: 'set', path: 'meta.exited', value: Phase.MOVEMENT }] }) }),
    fake(Phase.SHOOTING, { enter: () => ({ changes: [{ op: 'set', path: 'meta.entered', value: Phase.SHOOTING }] }) }),
  ]);
  const r = dispatch(c, s, { type: 'ACT' });
  assert.deepEqual(s.units.U.flags, { keep: 1 });
  assert.equal(s.meta.exited, Phase.MOVEMENT);
  assert.equal(s.meta.entered, Phase.SHOOTING);
  assert.deepEqual(
    r.batches.map((b) => b.source),
    ['phase_log', 'phase_log', 'phase_exit', 'phase_exit', 'phase_transition', 'phase_enter'],
  );
});

test('completion on enter: deferred runs after the cascade; now is nested (inner phase_changed first)', () => {
  const order = (complete: 'now' | 'deferred'): number[] => {
    const s = baseState(Phase.DEPLOYMENT);
    const c = ctxWith([fake(Phase.DEPLOYMENT, { shouldComplete: () => true }), fake(Phase.REDEPLOYMENT, { enter: () => ({ complete }) })]);
    const r = dispatch(c, s, { type: 'ACT' });
    assert.equal(s.meta.phase, Phase.FIRST_TURN_ROLLOFF, complete);
    return r.events.filter((e) => e.type === 'phase_changed').map((e) => (e as { phase: number }).phase);
  };
  assert.deepEqual(order('deferred'), [Phase.REDEPLOYMENT, Phase.FIRST_TURN_ROLLOFF]);
  assert.deepEqual(order('now'), [Phase.FIRST_TURN_ROLLOFF, Phase.REDEPLOYMENT]);
});

test('entering a phase sets the seat: FORMATIONS -> P1, DEPLOYMENT -> defender first, ROLL_OFF -> first human seat', () => {
  const s = baseState(Phase.FORMATIONS);
  s.meta.active_player = 2;
  startPhase(ctxWith(), s);
  assert.equal(s.meta.active_player, 1);

  const d = baseState(Phase.DEPLOYMENT, { A: unit(1, UnitStatus.UNDEPLOYED), B: unit(2, UnitStatus.UNDEPLOYED) });
  d.meta.defender = 2;
  startPhase(ctxWith(), d);
  assert.equal(d.meta.active_player, 2);

  const r = baseState(Phase.ROLL_OFF);
  r.meta.game_config = { player1_type: 'AI', player2_type: 'HUMAN' };
  startPhase(createContext({ registry: ctxWith().registry, seats: { isAi: (p) => p === 1, networked: false } }), r);
  assert.equal(r.meta.active_player, 2);
});

test('completion holds: plan editor at DEPLOYMENT, and a handler hold (stratagem window)', () => {
  const s = baseState(Phase.DEPLOYMENT);
  s.meta.game_config.plan_editor = true;
  const r = dispatch(ctxWith([fake(Phase.DEPLOYMENT, { shouldComplete: () => true })]), s, { type: 'ACT' });
  assert.equal(s.meta.phase, Phase.DEPLOYMENT);
  assert.ok(r.events.some((e) => e.type === 'phase_completion_held'));
  const m = baseState(Phase.MOVEMENT);
  dispatch(ctxWith([fake(Phase.MOVEMENT, { shouldComplete: () => true, completionHold: () => 'stratagem_window' })]), m, { type: 'ACT' });
  assert.equal(m.meta.phase, Phase.MOVEMENT);
});

test('game end: SCORING completion after round 5 ends the game once; later actions are not logged', () => {
  const s = baseState(Phase.SCORING);
  s.meta.battle_round = 6;
  s.players['2'].vp = 40;
  s.players['1'].vp = 12;
  const c = ctxWith([fake(Phase.SCORING, { shouldComplete: () => true })]);
  const r = dispatch(c, s, { type: 'END' });
  assert.equal(s.meta.phase, Phase.SCORING);
  assert.equal(s.meta.game_ended, true);
  assert.equal(s.meta.winner, 2);
  assert.equal(s.phase_state.core.game_end_handled, true);
  assert.ok(r.events.some((e) => e.type === 'game_ended'));
  const r2 = dispatch(c, s, { type: 'END' });
  assert.ok(r2.success);
  assert.equal(s.phase_log.length, 0, 'action_taken is skipped once the game ended');
  assert.ok(!r2.events.some((e) => e.type === 'game_ended'));
});

test('ScoringPhase-style game end inside the action: meta.game_ended is set by the result, the action is still logged', () => {
  const s = baseState(Phase.SCORING);
  s.meta.battle_round = 5;
  const c = ctxWith([
    fake(Phase.SCORING, {
      types: ['END_SCORING'],
      process: () => ({ success: true, changes: [{ op: 'set', path: 'meta.game_ended', value: true }, { op: 'set', path: 'meta.winner', value: 1 }] }),
      shouldComplete: () => true,
    }),
  ]);
  const r = dispatch(c, s, { type: 'END_SCORING' });
  assert.ok(r.success);
  assert.equal(r.events[0].type, 'action_taken');
  assert.equal(s.meta.winner, 1, 'core does not overwrite the phase winner');
  assert.equal(s.phase_state.core.game_end_handled, true);
});

test('a whole cascade undoes exactly (key order included)', () => {
  const s = baseState(Phase.FIGHT, { U: unit(1, UnitStatus.DEPLOYED, { flags: { embarked_this_phase: true } }) });
  const before = cloneValue(s);
  const c = ctxWith([fake(Phase.FIGHT, { shouldComplete: () => true }), fake(Phase.SCORING, { enter: () => ({ changes: [{ op: 'set', path: 'meta.scored', value: 1 }] }) })]);
  const r = dispatch(c, s, { type: 'ACT' });
  assert.equal(s.meta.phase, Phase.SCORING);
  undo(s, r);
  assert.equal(json(s), json(before));
});

test('End-of-Turn hooks run non-mission first, then registration order (ISS-038)', () => {
  const ran: string[] = [];
  const h = (name: string, missionRule: boolean): TurnEndingHook => ({ name, missionRule, run: (_c, _s, p) => void ran.push(`${name}:${p}`) });
  const hooks = [h('m1', true), h('a', false), h('m2', true), h('b', false)];
  assert.deepEqual(orderedTurnEndingHooks(hooks).map((x) => x.name), ['a', 'b', 'm1', 'm2']);
  const s = baseState(Phase.SCORING);
  const tx = new Tx(s);
  runTurnEndingHooks(createContext({ registry: new PhaseRegistry(), turnEndingHooks: hooks }), s, tx, 2);
  assert.deepEqual(ran, ['a:2', 'b:2', 'm1:2', 'm2:2']);
  assert.equal(tx.events[0].type, 'phase_signal');
});

test('completePhase is a no-op once the game end ran', () => {
  const s = baseState(Phase.COMMAND);
  s.phase_state = { core: { game_end_handled: true } };
  const tx = new Tx(s);
  completePhase(ctxWith(), s, tx);
  assert.equal(s.meta.phase, Phase.COMMAND);
  assert.equal(tx.batches.length, 0);
});

test('phase_completed listeners (CoreHooks.onPhaseCompleted) run after TurnManager and before the transition', () => {
  // SCOUT completion: TurnManager seats the first-turn player, then MissionManager
  // (autoload order), then PhaseManager advances to COMMAND.
  const s = baseState(Phase.SCOUT);
  s.meta.first_turn_player = 2;
  const seen: Array<[number, number, number]> = [];
  const c = ctxWith([fake(Phase.SCOUT, { shouldComplete: () => true })], {
    hooks: {
      onPhaseCompleted: (_c, st, phase) => {
        seen.push([phase, Number(st.meta.active_player), Number(st.meta.phase)]);
        return [{ op: 'set', path: 'mission_manager.checked', value: phase }];
      },
    },
  });
  const r = dispatch(c, s, { type: 'ACT' });
  assert.ok(r.success);
  assert.deepEqual(seen, [[Phase.SCOUT, 2, Phase.SCOUT]], 'seat already applied, phase not yet left');
  const sources = r.batches.map((b) => b.source);
  const at = sources.indexOf('phase_completed');
  assert.ok(sources.indexOf('turn_order') !== -1 && sources.indexOf('turn_order') < at, sources.join());
  assert.ok(at < sources.indexOf('phase_transition'), sources.join());
  assert.equal(s.mission_manager.checked, Phase.SCOUT);
  assert.equal(s.meta.phase, Phase.COMMAND);
});

test('phase_completed listeners also run on the game-end SCORING emit (PhaseManager._handle_game_end)', () => {
  const s = baseState(Phase.SCORING);
  s.meta.battle_round = 6;
  const seen: number[] = [];
  const c = ctxWith([fake(Phase.SCORING, { shouldComplete: () => true })], {
    hooks: { onPhaseCompleted: (_c, st, phase) => void seen.push(phase, Number(st.meta.game_ended)) },
  });
  dispatch(c, s, { type: 'END' });
  assert.deepEqual(seen, [Phase.SCORING, 1], 'after meta.game_ended');
});

test('turn_ending listeners (CoreHooks.onTurnEnding) run after every End-of-Turn hook', () => {
  const ran: string[] = [];
  const s = baseState(Phase.SCORING);
  const tx = new Tx(s);
  const hooks: TurnEndingHook[] = [{ name: 'm', missionRule: true, run: () => void ran.push('hook') }];
  const c = createContext({
    registry: new PhaseRegistry(),
    turnEndingHooks: hooks,
    hooks: { onTurnEnding: (_c, _s, p) => (ran.push(`listener:${p}`), [{ op: 'set', path: 'meta.x', value: p }]) },
  });
  runTurnEndingHooks(c, s, tx, 2);
  assert.deepEqual(ran, ['hook', 'listener:2']);
  assert.equal(s.meta.x, 2);
  assert.equal(tx.batches.at(-1)?.source, 'turn_ending');
});
