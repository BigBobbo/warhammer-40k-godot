// Setup phases (checklist 2.9): the asserts of the Godot tests listed in the
// 2.9 row, run through the engine pipeline (validate -> process -> apply ->
// completion) instead of calling the Godot phase methods directly:
//   unit/test_roll_off_phase.gd, test_two_rolloffs.gd,
//   test_t012_defender_deploys_first_pin.gd (live parts C/D),
//   test_iss067_scouts_11e.gd, test_iss068_infiltrators_11e.gd (11e parts),
//   unit/test_formations_phase.gd, unit/test_scout_moves.gd,
//   test_save_load_phase_restore.gd (behavioural part: Formations auto-completes
//   when both players already confirmed; phase_state survives a save round-trip).
// Source-text "pin" checks of those files and their 10e branches are not
// ported (plan §10.1: 11e only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, dispatch, PhaseRegistry, startPhase } from '../src/core/index.ts';
import type { Action, EngineContext, PhaseHandler, State } from '../src/core/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';
import { nextPhase } from '../src/core/phase-machine.ts';
import {
  deploymentPhase,
  firstTurnAvailableActions,
  firstTurnRollOffPhase,
  formationsAvailableActions,
  formationsPhase,
  redeploymentPhase,
  rollOffPhase,
  scoutPhase,
  SETUP_PHASE_HANDLERS,
  setupQueries as Q,
} from '../src/phases/setup/index.ts';

type Obj = { [k: string]: any };

function makeCtx(handlers: readonly PhaseHandler[] = SETUP_PHASE_HANDLERS, seed = 7): EngineContext {
  return createContext({ registry: new PhaseRegistry(handlers), seeds: new SeedSource({ testModeSeed: seed }) });
}

function baseState(phase: number, extra: Obj = {}): State {
  return {
    meta: { active_player: 1, turn_number: 1, battle_round: 1, phase, ...extra },
    units: {},
    board: { size: { width: 44, height: 60 }, deployment_zones: [], objectives: [], terrain: [], terrain_features: [] },
    players: { '1': { cp: 0, vp: 0 }, '2': { cp: 0, vp: 0 } },
    factions: {},
    phase_log: [],
    history: [],
  };
}

function enter(ctx: EngineContext, state: State): void {
  startPhase(ctx, state);
}

function act(ctx: EngineContext, state: State, action: Action) {
  return dispatch(ctx, state, action);
}

const pathValues = (changes: Obj[]): Obj => Object.fromEntries(changes.map((c) => [c.path, c.value]));
const completed = (r: { events: Array<{ type: string }> }): boolean => r.events.some((e) => e.type === 'phase_completed');

// ── roll-offs (unit/test_roll_off_phase.gd, test_two_rolloffs.gd) ───────

test('phase order: FORMATIONS -> ROLL_OFF -> DEPLOYMENT, REDEPLOYMENT -> FIRST_TURN_ROLLOFF -> SCOUT', () => {
  assert.equal(nextPhase(Phase.FORMATIONS), Phase.ROLL_OFF);
  assert.equal(nextPhase(Phase.ROLL_OFF), Phase.DEPLOYMENT);
  assert.equal(nextPhase(Phase.REDEPLOYMENT), Phase.FIRST_TURN_ROLLOFF);
  assert.equal(nextPhase(Phase.FIRST_TURN_ROLLOFF), Phase.SCOUT);
  assert.equal(Phase.FORMATIONS, 0);
  assert.equal(Phase.DEPLOYMENT, 1);
});

test('deployment roll-off: higher roll wins; choice first/second sets defender/attacker only', () => {
  for (const [choice, defender, attacker] of [['first', 1, 2], ['second', 2, 1]] as const) {
    const ctx = makeCtx([rollOffPhase]);
    const s = baseState(Phase.ROLL_OFF);
    enter(ctx, s);
    const roll = act(ctx, s, { type: 'ROLL_OFF_DEPLOYMENT', dice_roll: [5, 2] });
    assert.equal(roll.success, true);
    assert.equal(roll.result?.winner, 1);
    assert.equal(completed(roll), false, 'not complete before the choice');
    const r = act(ctx, s, { type: 'CHOOSE_DEPLOYMENT', choice });
    assert.equal(r.result?.defender, defender);
    assert.equal(r.result?.attacker, attacker);
    const pv = pathValues(r.batches.filter((b) => b.source === 'result').flatMap((b) => b.changes));
    assert.equal(pv['meta.defender'], defender);
    assert.equal(pv['meta.attacker'], attacker);
    assert.equal('meta.first_turn_player' in pv, false, 'deploy roll-off must NOT set first_turn_player');
    assert.equal(completed(r), true, 'complete after the choice');
    assert.equal(s.meta.phase, Phase.DEPLOYMENT);
  }
});

test('deployment roll-off: a tie re-rolls and does not complete; only the winner may choose', () => {
  const ctx = makeCtx([rollOffPhase]);
  const s = baseState(Phase.ROLL_OFF);
  enter(ctx, s);
  const tie = act(ctx, s, { type: 'ROLL_OFF_DEPLOYMENT', dice_roll: [4, 4] });
  assert.equal(tie.result?.tied, true);
  assert.equal(completed(tie), false);
  assert.equal(act(ctx, s, { type: 'CHOOSE_DEPLOYMENT', choice: 'first' }).failure, 'invalid', 'no choice before a decisive roll');
  act(ctx, s, { type: 'ROLL_OFF_DEPLOYMENT', dice_roll: [1, 6] });
  const wrong = act(ctx, s, { type: 'CHOOSE_DEPLOYMENT', choice: 'first', player: 1 });
  assert.equal(wrong.failure, 'invalid');
  assert.match(wrong.error ?? '', /Only Player 2/);
});

test('first-turn roll-off: the winner takes the first turn, no choice, completes after confirm; tie re-rolls', () => {
  const ctx = makeCtx([firstTurnRollOffPhase]);
  const s = baseState(Phase.FIRST_TURN_ROLLOFF);
  enter(ctx, s);
  const r = act(ctx, s, { type: 'ROLL_OFF_FIRST_TURN', dice_roll: [3, 5] });
  assert.equal(r.result?.winner, 2);
  assert.equal(r.result?.first_turn_player, 2);
  const pv = pathValues(r.batches.filter((b) => b.source === 'result').flatMap((b) => b.changes));
  assert.equal(pv['meta.first_turn_player'], 2);
  assert.equal(pv['meta.active_player'], 2);
  assert.deepEqual(firstTurnAvailableActions(s).map((a) => a.type), ['CONFIRM_FIRST_TURN'], 'only an acknowledgement');
  assert.equal(completed(r), false);
  const c = act(ctx, s, { type: 'CONFIRM_FIRST_TURN' });
  assert.equal(completed(c), true);

  const s2 = baseState(Phase.FIRST_TURN_ROLLOFF);
  enter(ctx, s2);
  assert.equal(act(ctx, s2, { type: 'ROLL_OFF_FIRST_TURN', dice_roll: [4, 4] }).result?.tied, true);
});

test('roll-off RNG: built at phase entry from the test-seed counter, persists across actions and a save round-trip', () => {
  const ctx = makeCtx([firstTurnRollOffPhase], 1001);
  const s = baseState(Phase.FIRST_TURN_ROLLOFF);
  enter(ctx, s);
  assert.equal(ctx.seeds.counter, 1, 'make_rng() in _init ticks the counter once');
  // asym-1001: hash([1001, 1]) rolls P1 = 2, P2 = 6 (the recorded first-turn roll-off).
  const reloaded = JSON.parse(JSON.stringify(s)) as State;
  const r = act(ctx, reloaded, { type: 'ROLL_OFF_FIRST_TURN' });
  assert.deepEqual([r.result?.player1_roll, r.result?.player2_roll], [2, 6]);
  assert.equal(ctx.seeds.counter, 1, 'the persistent _rng draws without a new counter tick');
  // payload.rng_seed overrides the persistent stream (RNGService.new(seed)).
  const s3 = baseState(Phase.FIRST_TURN_ROLLOFF);
  enter(ctx, s3);
  const seeded = act(ctx, s3, { type: 'ROLL_OFF_FIRST_TURN', payload: { rng_seed: 42 } });
  assert.equal(typeof seeded.result?.player1_roll, 'number');
  assert.deepEqual(s3.phase_state.first_turn_roll_off._rng, JSON.parse(JSON.stringify(s3.phase_state.first_turn_roll_off._rng)));
});

// ── defender deploys first (test_t012 live parts C/D) ────────────────────

function unit(id: string, owner: number, status: number, extra: Obj = {}): Obj {
  return { id, owner, status, flags: {}, meta: { name: id, keywords: ['INFANTRY'], abilities: [], points: 100, ...(extra.meta ?? {}) }, models: extra.models ?? [{ id: 'm1', alive: true, base_mm: 32, position: null }], ...extra.unit };
}

test('deployment start seats meta.defender (t012 C/D)', () => {
  for (const defender of [2, 1]) {
    const ctx = makeCtx([deploymentPhase]);
    const s = baseState(Phase.DEPLOYMENT, { defender, attacker: 3 - defender, active_player: 3 - defender });
    s.units = { U_P1_UNIT: unit('U_P1_UNIT', 1, UnitStatus.UNDEPLOYED), U_P2_UNIT: unit('U_P2_UNIT', 2, UnitStatus.UNDEPLOYED) };
    enter(ctx, s);
    assert.equal(s.meta.active_player, defender);
  }
});

// ── Infiltrators 11e (test_iss068) ───────────────────────────────────────

test('iss068: Infiltrators need more than 8" from enemy models (11e 24.20)', () => {
  const mk = (): State => {
    const s = baseState(Phase.DEPLOYMENT, { defender: 1 });
    s.board.deployment_zones = [
      { player: 1, poly: [{ x: 0, y: 0 }, { x: 44, y: 0 }, { x: 44, y: 14 }, { x: 0, y: 14 }] },
      { player: 2, poly: [{ x: 0, y: 46 }, { x: 44, y: 46 }, { x: 44, y: 60 }, { x: 0, y: 60 }] },
    ];
    s.units = {
      U_INF: unit('U_INF', 1, UnitStatus.UNDEPLOYED, { meta: { name: 'Infiltrators', keywords: ['INFANTRY'], abilities: [{ name: 'Infiltrators' }] }, models: [{ id: 'm0', alive: true, base_mm: 32, base_type: 'circular', position: null }] }),
      U_E: unit('U_E', 2, UnitStatus.DEPLOYED, { models: [{ id: 'e0', alive: true, base_mm: 32, base_type: 'circular', position: { x: 1000, y: 400 } }] }),
    };
    return s;
  };
  const ctx = makeCtx([deploymentPhase]);
  const ok = mk();
  enter(ctx, ok);
  const r85 = act(ctx, ok, { type: 'DEPLOY_UNIT', unit_id: 'U_INF', model_positions: [{ x: 610, y: 400 }], model_rotations: [0] });
  assert.equal(r85.success, true, r85.error);
  const bad = mk();
  enter(ctx, bad);
  const r75 = act(ctx, bad, { type: 'DEPLOY_UNIT', unit_id: 'U_INF', model_positions: [{ x: 650, y: 400 }], model_rotations: [0] });
  assert.equal(r75.failure, 'invalid');
  assert.match(r75.error ?? '', /Infiltrators must be >8" from enemy models \(7\.\d"\)/);
});

// ── Scouts 11e (test_iss067) + unit/test_scout_moves ────────────────────

function scoutState(): State {
  const s = baseState(Phase.SCOUT);
  s.board.deployment_zones = [
    { player: 1, poly: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 60 }, { x: 0, y: 60 }] },
    { player: 2, poly: [{ x: 24, y: 0 }, { x: 44, y: 0 }, { x: 44, y: 60 }, { x: 24, y: 60 }] },
  ];
  s.units = {
    U_S: unit('U_S', 1, UnitStatus.DEPLOYED, { meta: { name: 'Scouts', keywords: ['INFANTRY'], abilities: [{ name: 'Scouts 6"' }] }, models: [{ id: 'm0', alive: true, base_mm: 32, base_type: 'circular', position: { x: 400, y: 400 } }] }),
    U_E: unit('U_E', 2, UnitStatus.DEPLOYED, { models: [{ id: 'e0', alive: true, base_mm: 32, base_type: 'circular', position: { x: 1000, y: 400 } }] }),
    U_R: unit('U_R', 1, UnitStatus.IN_RESERVES, { meta: { name: 'ReserveScouts', keywords: ['INFANTRY'], abilities: [{ name: 'Scouts 6"' }] }, unit: { reserve_type: 'strategic_reserves' }, models: [{ id: 'r0', alive: true, base_mm: 32, base_type: 'circular', position: null }] }),
  };
  return s;
}

test('iss067: scout move ends more than 8" from enemies; wholly-in-DZ eligibility; reserve Scouts set up in the DZ', () => {
  const ctx = makeCtx([scoutPhase]);
  const s = scoutState();
  enter(ctx, s);
  // (A) Godot sets active_scout_moves directly with a 12" allowance.
  s.phase_state.scout.active_scout_moves.U_S = { scout_distance: 12.0, staged_positions: {} };
  const v = (dest: Obj) => scoutPhase.validate(ctx, s, { type: 'SET_SCOUT_MODEL_DEST', unit_id: 'U_S', model_id: 'm0', destination: dest });
  assert.equal(v({ x: 610, y: 400 }).valid, true, '~8.5" from the enemy is allowed');
  assert.equal(v({ x: 650, y: 400 }).valid, false, '~7.5" is rejected');
  // (B)
  delete s.phase_state.scout.active_scout_moves.U_S;
  assert.equal(scoutPhase.validate(ctx, s, { type: 'BEGIN_SCOUT_MOVE', unit_id: 'U_S' }).valid, true);
  s.units.U_S.models[0].position = { x: 1200, y: 400 };
  const out = scoutPhase.validate(ctx, s, { type: 'BEGIN_SCOUT_MOVE', unit_id: 'U_S' });
  assert.equal(out.valid, false);
  assert.match(String(out.errors), /deployment zone/);
  s.units.U_S.models[0].position = { x: 400, y: 400 };
  // (C)
  assert.deepEqual(s.phase_state.scout.scout_reserve_units_pending['1'], ['U_R']);
  assert.equal(scoutPhase.validate(ctx, s, { type: 'SCOUT_RESERVES_DEPLOY', unit_id: 'U_R', model_positions: [[300, 600]] }).valid, true);
  const cOut = scoutPhase.validate(ctx, s, { type: 'SCOUT_RESERVES_DEPLOY', unit_id: 'U_R', model_positions: [[1200, 400]] });
  assert.equal(cOut.valid, false);
  assert.match(String(cOut.errors), /deployment zone/);
  const proc = act(ctx, s, { type: 'SCOUT_RESERVES_DEPLOY', unit_id: 'U_R', model_positions: [[300, 600]] });
  assert.equal(proc.success, true);
  assert.equal(s.units.U_R.status, UnitStatus.DEPLOYED);
  assert.deepEqual(s.units.U_R.models[0].position, { x: 300, y: 600 });
  assert.equal(s.phase_state.scout.scout_reserve_units_pending['1'].includes('U_R'), false);
});

test('scout moves: queries (unit_has_scout, distance parsing, transport inheritance)', () => {
  const ctx = makeCtx();
  const s = scoutState();
  assert.equal(Q.unitHasScout(ctx, s, 'U_S'), true);
  assert.equal(Q.unitHasScout(ctx, s, 'U_E'), false);
  assert.equal(Q.unitHasScout(ctx, s, 'nope'), false);
  assert.equal(Q.scoutDistanceFromAbilities([{ name: 'Scouts', value: 9 }]), 9);
  assert.equal(Q.scoutDistanceFromAbilities([{ name: 'Scout 6"' }]), 6);
  assert.equal(Q.scoutDistanceFromAbilities([{ name: 'Scouts 9"' }]), 9);
  assert.equal(Q.scoutDistanceFromAbilities([{ name: 'Scouts 7"' }]), 7, 'plural "Scouts" parses the distance');
  assert.equal(Q.scoutDistanceFromAbilities(['Scout 8"']), 8, 'string ability format');
  assert.equal(Q.scoutDistanceFromAbilities([{ name: 'Scouts', parameter: '5"' }]), 5);
  assert.equal(Q.scoutDistanceFromAbilities([{ name: 'Core', description: 'Scouts 7": this unit can...' }]), 7, 'mis-tagged entry falls back to the description');
  assert.equal(Q.scoutDistanceFromAbilities([{ name: 'Scouts' }]), 6, 'default 6"');
  assert.equal(Q.scoutDistance(ctx, s, 'U_E'), 0);
  assert.deepEqual(Q.scoutUnitsForPlayer(ctx, s, 1), ['U_S'], 'reserves excluded');
  // transport inheritance
  s.units.T = unit('T', 1, UnitStatus.DEPLOYED, { unit: { transport_data: { capacity: 10, embarked_units: ['U_S'] } } });
  assert.equal(Q.unitHasScout(ctx, s, 'T'), true);
  assert.equal(Q.scoutDistance(ctx, s, 'T'), 6);
  s.units.T.transport_data.embarked_units = ['U_S', 'U_E'];
  assert.equal(Q.unitHasScout(ctx, s, 'T'), false, 'mixed embarked units: no inheritance');
  s.units.T.transport_data.embarked_units = [];
  assert.equal(Q.unitHasScout(ctx, s, 'T'), false);
});

test('scout moves: begin / stage / confirm / skip, player switch and completion', () => {
  const ctx = makeCtx([scoutPhase]);
  const s = scoutState();
  s.units.U_E.meta.abilities = [{ name: 'Scouts 6"' }];
  s.units.U_E.models[0].position = { x: 1400, y: 400 };
  delete s.units.U_R;
  enter(ctx, s);
  assert.equal(scoutPhase.validate(ctx, s, { type: 'BEGIN_SCOUT_MOVE', unit_id: 'U_E' }).valid, false, 'wrong player');
  assert.equal(act(ctx, s, { type: 'BEGIN_SCOUT_MOVE', unit_id: 'U_S' }).success, true);
  assert.equal(s.phase_state.scout.active_scout_moves.U_S.scout_distance, 6);
  const far = scoutPhase.validate(ctx, s, { type: 'SET_SCOUT_MODEL_DEST', unit_id: 'U_S', model_id: 'm0', destination: { x: 400, y: 700 } });
  assert.equal(far.valid, false, 'exceeds 6"');
  assert.match(String(far.errors), /exceeds max distance/);
  assert.equal(act(ctx, s, { type: 'SET_SCOUT_MODEL_DEST', unit_id: 'U_S', model_id: 'm0', destination: { x: 400, y: 600 } }).success, true);
  const c = act(ctx, s, { type: 'CONFIRM_SCOUT_MOVE', unit_id: 'U_S' });
  assert.equal(c.success, true, c.error);
  assert.deepEqual(s.units.U_S.models[0].position, { x: 400, y: 600 });
  assert.equal(s.meta.active_player, 2, 'P1 done -> P2 scouts');
  assert.equal(completed(c), false);
  const k = act(ctx, s, { type: 'SKIP_SCOUT_MOVE', unit_id: 'U_E' });
  assert.equal(completed(k), true, 'phase completes when nothing is pending');
});

test('scout: no Scout units -> the phase completes by itself (call_deferred)', () => {
  const ctx = makeCtx([scoutPhase]);
  const s = scoutState();
  s.units.U_S.meta.abilities = [];
  s.units.U_R.meta.abilities = [];
  const r = startPhase(ctx, s);
  assert.equal(completed(r), true);
  assert.equal(s.meta.phase, Phase.COMMAND);
});

// ── Formations (unit/test_formations_phase.gd) ──────────────────────────

function formationsState(includeCharacters = true, includeTransports = true): State {
  const s = baseState(Phase.FORMATIONS);
  s.factions = { '1': { name: 'Space Marines', points: 1000 }, '2': { name: 'Orks', points: 1000 } };
  const models = (n: number, base = 32): Obj[] => Array.from({ length: n }, (_, i) => ({ id: `m${i + 1}`, wounds: 2, current_wounds: 2, base_mm: base, position: null, alive: true }));
  const mk = (id: string, owner: number, meta: Obj, n: number, base = 32, extra: Obj = {}): Obj => ({ id, squad_id: id, owner, status: UnitStatus.UNDEPLOYED, meta, models: models(n, base), ...extra });
  s.units.intercessors_a = mk('intercessors_a', 1, { name: 'Intercessor Squad A', keywords: ['INFANTRY', 'PRIMARIS', 'IMPERIUM'], points: 90 }, 5);
  s.units.intercessors_b = mk('intercessors_b', 1, { name: 'Intercessor Squad B', keywords: ['INFANTRY', 'PRIMARIS', 'IMPERIUM'], points: 90 }, 5);
  if (includeCharacters) s.units.captain_a = mk('captain_a', 1, { name: 'Captain', keywords: ['CHARACTER', 'INFANTRY', 'PRIMARIS', 'IMPERIUM'], leader_data: { can_lead: ['INFANTRY', 'PRIMARIS'] }, points: 80 }, 1, 40);
  if (includeTransports) s.units.impulsor_a = mk('impulsor_a', 1, { name: 'Impulsor', keywords: ['VEHICLE', 'TRANSPORT', 'IMPERIUM'], points: 115 }, 1, 100, { transport_data: { capacity: 6, capacity_keywords: ['INFANTRY'], embarked_units: [], current_capacity_used: 0 } });
  s.units.assault_a = mk('assault_a', 1, { name: 'Assault Intercessors', keywords: ['INFANTRY', 'PRIMARIS', 'IMPERIUM'], abilities: [{ name: 'Deep Strike', type: 'Core' }], points: 80 }, 5);
  s.units.boyz_a = mk('boyz_a', 2, { name: 'Boyz', keywords: ['INFANTRY', 'ORKS'], points: 90 }, 3);
  s.units.boyz_b = mk('boyz_b', 2, { name: 'Boyz B', keywords: ['INFANTRY', 'ORKS'], points: 90 }, 3);
  return s;
}

function formations(includeCharacters = true, includeTransports = true): { ctx: EngineContext; s: State } {
  const ctx = makeCtx([formationsPhase]);
  const s = formationsState(includeCharacters, includeTransports);
  enter(ctx, s);
  return { ctx, s };
}

const fv = (ctx: EngineContext, s: State, a: Action) => formationsPhase.validate(ctx, s, a);
const pf = (s: State, p: number): Obj => s.phase_state.formations.player_formations[String(p)];

test('formations: GameState helpers', () => {
  const { ctx, s } = formations();
  assert.deepEqual(Q.charactersForPlayer(ctx, s, 1), ['captain_a']);
  assert.deepEqual(Q.charactersForPlayer(ctx, s, 2), []);
  assert.deepEqual(Q.transportsForPlayer(s, 1), ['impulsor_a']);
  assert.deepEqual(Q.transportsForPlayer(s, 2), []);
  const eligible = Q.eligibleBodyguardsForCharacter(ctx, s, 'captain_a');
  assert.ok(eligible.includes('intercessors_a') && eligible.includes('intercessors_b'));
  assert.equal(eligible.includes('captain_a'), false);
  assert.equal(Q.formationsDeclared(s), false);
});

test('formations: validation of declarations', () => {
  const { ctx, s } = formations();
  assert.equal(fv(ctx, s, { type: 'DECLARE_LEADER_ATTACHMENT', character_id: 'captain_a', bodyguard_id: 'intercessors_a', player: 1 }).valid, true);
  assert.equal(fv(ctx, s, { type: 'DECLARE_LEADER_ATTACHMENT', character_id: 'captain_a', bodyguard_id: 'intercessors_a', player: 2 }).valid, false, 'wrong player');
  assert.equal(fv(ctx, s, { type: 'DECLARE_LEADER_ATTACHMENT', character_id: 'intercessors_a', bodyguard_id: 'intercessors_b', player: 1 }).valid, false, 'not a CHARACTER');
  assert.equal(fv(ctx, s, { type: 'DECLARE_TRANSPORT_EMBARKATION', transport_id: 'impulsor_a', unit_ids: ['intercessors_a'], player: 1 }).valid, true);
  assert.equal(fv(ctx, s, { type: 'DECLARE_TRANSPORT_EMBARKATION', transport_id: 'impulsor_a', unit_ids: ['intercessors_a', 'intercessors_b'], player: 1 }).valid, false, 'over capacity');
  assert.equal(fv(ctx, s, { type: 'DECLARE_RESERVES', unit_id: 'assault_a', reserve_type: 'deep_strike', player: 1 }).valid, true);
  assert.equal(fv(ctx, s, { type: 'DECLARE_RESERVES', unit_id: 'intercessors_a', reserve_type: 'strategic_reserves', player: 1 }).valid, true);
  assert.equal(fv(ctx, s, { type: 'DECLARE_RESERVES', unit_id: 'intercessors_a', reserve_type: 'deep_strike', player: 1 }).valid, false, 'no Deep Strike');
  assert.equal(fv(ctx, s, { type: 'CONFIRM_FORMATIONS', player: 1 }).valid, true);
});

test('formations: declare / undeclare are stored in phase_state', () => {
  const { ctx, s } = formations();
  assert.equal(act(ctx, s, { type: 'DECLARE_LEADER_ATTACHMENT', character_id: 'captain_a', bodyguard_id: 'intercessors_a', player: 1 }).success, true);
  assert.equal(pf(s, 1).leader_attachments.captain_a, 'intercessors_a');
  assert.equal(fv(ctx, s, { type: 'DECLARE_LEADER_ATTACHMENT', character_id: 'captain_a', bodyguard_id: 'intercessors_b', player: 1 }).valid, false, 'declared twice');
  act(ctx, s, { type: 'UNDECLARE_LEADER_ATTACHMENT', character_id: 'captain_a', player: 1 });
  assert.deepEqual(pf(s, 1).leader_attachments, {});
  act(ctx, s, { type: 'DECLARE_TRANSPORT_EMBARKATION', transport_id: 'impulsor_a', unit_ids: ['intercessors_a'], player: 1 });
  assert.deepEqual(pf(s, 1).transport_embarkations.impulsor_a, ['intercessors_a']);
  assert.equal(fv(ctx, s, { type: 'DECLARE_RESERVES', unit_id: 'intercessors_a', reserve_type: 'strategic_reserves', player: 1 }).valid, false, 'embarked units cannot go to reserves');
  act(ctx, s, { type: 'DECLARE_RESERVES', unit_id: 'assault_a', reserve_type: 'deep_strike', player: 1 });
  assert.equal(pf(s, 1).reserves.length, 1);
  assert.deepEqual([pf(s, 1).reserves[0].unit_id, pf(s, 1).reserves[0].reserve_type], ['assault_a', 'deep_strike']);
  act(ctx, s, { type: 'UNDECLARE_RESERVES', unit_id: 'assault_a', player: 1 });
  assert.equal(pf(s, 1).reserves.length, 0);
});

test('formations: confirm flow, no edits after confirming, build on both confirms, completion', () => {
  const { ctx, s } = formations();
  act(ctx, s, { type: 'DECLARE_LEADER_ATTACHMENT', character_id: 'captain_a', bodyguard_id: 'intercessors_a', player: 1 });
  act(ctx, s, { type: 'DECLARE_RESERVES', unit_id: 'assault_a', reserve_type: 'deep_strike', player: 1 });
  const c1 = act(ctx, s, { type: 'CONFIRM_FORMATIONS', player: 1 });
  assert.equal(c1.success, true);
  assert.equal(s.phase_state.formations.players_confirmed['1'], true);
  assert.equal(s.phase_state.formations.players_confirmed['2'], false);
  assert.equal(s.meta.active_player, 2);
  assert.equal(s.units.captain_a.meta.is_warlord, true, 'the only CHARACTER is auto-designated Warlord');
  assert.equal(fv(ctx, s, { type: 'CONFIRM_FORMATIONS', player: 1 }).valid, false, 'double confirm');
  assert.equal(fv(ctx, s, { type: 'UNDECLARE_LEADER_ATTACHMENT', character_id: 'captain_a', player: 1 }).valid, false, 'no edits after confirming');
  const c2 = act(ctx, s, { type: 'CONFIRM_FORMATIONS', player: 2 });
  assert.equal(c2.success, true);
  assert.equal(s.units.captain_a.attached_to, 'intercessors_a');
  assert.deepEqual(s.units.intercessors_a.attachment_data.attached_characters, ['captain_a']);
  assert.equal(s.units.assault_a.status, UnitStatus.IN_RESERVES);
  assert.equal(s.units.assault_a.reserve_type, 'deep_strike');
  assert.equal(s.meta.formations_declared, true);
  assert.equal(s.meta.formations['1'].leader_attachments.captain_a, 'intercessors_a');
  assert.equal(completed(c2), true);
  assert.equal(s.meta.phase, Phase.ROLL_OFF);
});

test('formations: available actions offer leader options and confirm', () => {
  const { ctx, s } = formations();
  const types = formationsAvailableActions(ctx, s).map((a) => a.type);
  assert.ok(types.includes('DECLARE_LEADER_ATTACHMENT'));
  assert.ok(types.includes('DECLARE_TRANSPORT_EMBARKATION'));
  assert.ok(types.includes('CONFIRM_FORMATIONS'));
});

test('formations: warlord designation rules', () => {
  // single CHARACTER: auto-designation is valid
  let { ctx, s } = formations();
  assert.equal(fv(ctx, s, { type: 'CONFIRM_FORMATIONS', player: 1 }).valid, true);
  // two CHARACTERs, none designated -> invalid; designated -> valid
  ({ ctx, s } = formations());
  s.units.captain_b = { ...JSON.parse(JSON.stringify(s.units.captain_a)), id: 'captain_b', meta: { ...s.units.captain_a.meta, name: 'Captain B' } };
  const none = fv(ctx, s, { type: 'CONFIRM_FORMATIONS', player: 1 });
  assert.equal(none.valid, false);
  assert.match(String(none.errors), /no Warlord designated/);
  assert.deepEqual(formationsAvailableActions(ctx, s).filter((a) => a.type === 'DESIGNATE_WARLORD').map((a) => a.unit_id), ['captain_a', 'captain_b']);
  assert.equal(act(ctx, s, { type: 'DESIGNATE_WARLORD', unit_id: 'captain_a', player: 1 }).success, true);
  assert.equal(s.units.captain_a.meta.is_warlord, true);
  assert.equal(s.units.captain_b.meta.is_warlord, false);
  assert.equal(fv(ctx, s, { type: 'CONFIRM_FORMATIONS', player: 1 }).valid, true);
  act(ctx, s, { type: 'DESIGNATE_WARLORD', unit_id: 'captain_b', player: 1 });
  assert.deepEqual([s.units.captain_a.meta.is_warlord, s.units.captain_b.meta.is_warlord], [false, true], 'designation clears the previous Warlord');
  s.units.captain_a.meta.is_warlord = true;
  assert.match(String(fv(ctx, s, { type: 'CONFIRM_FORMATIONS', player: 1 }).errors), /multiple warlords/);
  assert.equal(fv(ctx, s, { type: 'DESIGNATE_WARLORD', unit_id: 'intercessors_a', player: 1 }).valid, false, 'non-CHARACTER');
  // no CHARACTERs: warlord not applicable
  ({ ctx, s } = formations(false));
  assert.equal(fv(ctx, s, { type: 'CONFIRM_FORMATIONS', player: 1 }).valid, true);
});

test('formations: both players already confirmed (loaded save) -> completes by itself (save_load_phase_restore)', () => {
  const ctx = makeCtx([formationsPhase]);
  const s = formationsState();
  s.meta.formations_p1_confirmed = true;
  s.meta.formations_p2_confirmed = true;
  const r = startPhase(ctx, s);
  assert.equal(completed(r), true);
  assert.equal(s.meta.phase, Phase.ROLL_OFF);
});

test('formations: two characters on one bodyguard: 11e one LEADER + one SUPPORT (attachment_role via src/rules/attachments.ts)', () => {
  const { ctx, s } = formations();
  s.units.captain_b = { ...JSON.parse(JSON.stringify(s.units.captain_a)), id: 'captain_b' };
  act(ctx, s, { type: 'DECLARE_LEADER_ATTACHMENT', character_id: 'captain_a', bodyguard_id: 'intercessors_a', player: 1 });
  // FormationsPhase.gd:242-246: both are leaders -> the second is refused.
  const second = fv(ctx, s, { type: 'DECLARE_LEADER_ATTACHMENT', character_id: 'captain_b', bodyguard_id: 'intercessors_a', player: 1 });
  assert.equal(second.valid, false);
  assert.deepEqual(second.errors, ['Bodyguard already has a leader unit attached: captain_a']);
  // A SUPPORT character takes the other slot.
  s.units.captain_b.meta = { ...s.units.captain_b.meta, abilities: [...(s.units.captain_b.meta.abilities ?? []), { name: 'Support' }] };
  assert.equal(fv(ctx, s, { type: 'DECLARE_LEADER_ATTACHMENT', character_id: 'captain_b', bodyguard_id: 'intercessors_a', player: 1 }).valid, true);
});

// ── Redeployment ─────────────────────────────────────────────────────────

test('redeployment: no redeploy units -> completes after the cascade; a redeploy unit is offered to its player', () => {
  const ctx = makeCtx([redeploymentPhase]);
  const s = baseState(Phase.REDEPLOYMENT);
  s.units = { A: unit('A', 1, UnitStatus.DEPLOYED, { models: [{ id: 'm1', alive: true, base_mm: 32, position: { x: 100, y: 100 } }] }) };
  assert.equal(completed(startPhase(ctx, s)), true);
  const s2 = baseState(Phase.REDEPLOYMENT);
  s2.units = { A: unit('A', 2, UnitStatus.DEPLOYED, { meta: { name: 'A', keywords: ['INFANTRY'], abilities: [{ name: 'Phantasm' }] }, models: [{ id: 'm1', alive: true, base_mm: 32, position: { x: 100, y: 100 } }] }) };
  const r = startPhase(ctx, s2);
  assert.equal(completed(r), false);
  assert.equal(s2.meta.active_player, 2, 'attacker (P1) has none: P2 resolves');
  assert.equal(act(ctx, s2, { type: 'BEGIN_REDEPLOY', unit_id: 'A' }).success, true);
  assert.equal(act(ctx, s2, { type: 'SET_REDEPLOY_MODEL_POS', unit_id: 'A', model_id: 'm1', destination: { x: 200, y: 150 } }).success, true);
  const c = act(ctx, s2, { type: 'CONFIRM_REDEPLOY', unit_id: 'A' });
  assert.deepEqual(s2.units.A.models[0].position, { x: 200, y: 150 });
  assert.equal(completed(c), true);
});
