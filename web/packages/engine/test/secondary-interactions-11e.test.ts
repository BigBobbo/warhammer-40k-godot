// Port of 40k/tests/test_secondary_interactions_11e.gd (Godot: 53 passed,
// 0 failed, 2026-12-22). Same setup and asserted values, in order.
//
// Not ported (13 checks), each owned elsewhere:
//   - AIPlayer (packages/ai, sessions AI1-AI4): "AIPlayer wait-gate reports a
//     pending human interaction", "AI wait-gate releases", "AI chooser avoids
//     the drawer's closest marker; prefers its own", "AI beacon auto-pick
//     prefers the forward unit". (The "autoloads present" check covers the
//     manager / state half only.)
//   - "interaction_resolved signal fired (AI resumes)": the TS interactions
//     port emits no event on resolution (EngineEvent has no such kind; adding
//     one is a change to src/engine/events.ts, outside src/missions). The
//     resolved state itself is checked ("pending flag cleared").
//   - ShootingPhase (src/phases/shooting, session Y4): "forward unit gets a
//     Plunder option", "unit in home-half terrain gets NO Plunder option
//     (territory rule)", "PERFORM_SECONDARY_ACTION Plunder succeeds",
//     "plunder recorded with the terrain id", "once per turn: no second Plunder
//     option", "validator refuses a second Plunder this turn", "home objective
//     is NOT cleansable at 11e", "NML objective IS cleansable".
// STAND-IN (not the real flow): where Godot performs Plunder / the first
// Cleanse through ShootingPhase.process_action, this test records the exact
// action dict ShootingPhase._process_perform_secondary_action hands to
// on_action_completed (ShootingPhase.gd:2203-2226) with onActionCompleted, so
// the scoring checks that follow run on the same input.
import { CARD_CTX } from './support/mission-cards.ts';
import { test } from 'node:test';
import {
  autoAssignGuards,
  beaconEligibleUnits,
  countGuardedObjectives,
  createActiveMission,
  drawMissionsToHand,
  evaluateMissionConditions,
  initializeForGame,
  missionById,
  onActionCompleted,
  pendingGuardChoice,
  pendingInteractions,
  resolveBeaconUnit,
  resolveBurdenGuards,
  resolveTemptingTarget,
  scoreSecondaryMissionsForPlayer,
  setupTacticalDeck,
  unitEdgeDistanceTo,
} from '../src/missions/secondary/index.ts';
import { hasModelWithinRange } from '../src/missions/zones.ts';
import { posPx } from '../src/missions/util.ts';
import { GodotPackedVector2Array, GodotVector2 } from '../src/state/schema.ts';
import { autoloads, Checks, liveView, px } from './support/smm-harness.ts';

type Obj = { [k: string]: any };

test('test_secondary_interactions_11e (40 of 53 checks; see header)', () => {
  const { gs, w } = autoloads();
  const C = new Checks();
  const check = C.check.bind(C);
  const ps = (p: number): Obj => w.d.player_state[String(p)];
  const control = (): Obj => gs.mission_manager.objective_control_state;

  function mkUnit(unitId: string, owner: number, pos: { x: number; y: number }, count = 3, keywords: string[] = ['INFANTRY'], oc = 2): void {
    const models = Array.from({ length: count }, (_, i) => ({ id: `m${i}`, alive: true, wounds: 2, current_wounds: 2, base_mm: 32, base_type: 'circular', position: { x: pos.x + i * 25, y: pos.y } }));
    gs.units[unitId] = { id: unitId, owner, status: 2, flags: {}, meta: { name: unitId, keywords, points: 100, stats: { objective_control: oc } }, models };
  }
  const V = (x: number, y: number) => new GodotVector2(x, y);

  check('autoloads present', typeof gs.meta === 'object' && typeof gs.mission_manager === 'object' && typeof w.d === 'object');

  gs.meta.active_player = 2;
  gs.meta.battle_round = 2;
  gs.meta.game_config = { player1_type: 'HUMAN', player2_type: 'AI' };
  gs.board.size = { width: 44, height: 60 };
  gs.board.objectives = [
    { id: 'obj_home_p1', zone: 'player1', position: V(px(22), px(5)) },
    { id: 'obj_home_p2', zone: 'player2', position: V(px(22), px(55)) },
    { id: 'obj_nml_1', zone: 'no_mans_land', position: V(px(10), px(30)) },
    { id: 'obj_nml_2', zone: 'no_mans_land', position: V(px(34), px(30)) },
    { id: 'obj_nml_3', zone: 'no_mans_land', position: V(px(22), px(30)) },
  ];
  gs.board.deployment_zones = [
    { player: 1, poly: [{ x: 0, y: 0 }, { x: 44, y: 0 }, { x: 44, y: 12 }, { x: 0, y: 12 }] },
    { player: 2, poly: [{ x: 0, y: 48 }, { x: 44, y: 48 }, { x: 44, y: 60 }, { x: 0, y: 60 }] },
  ];
  gs.units = {};

  // -- A Tempting Target: human opponent keeps the pick --
  initializeForGame(w);
  setupTacticalDeck(w, 2);
  const state2 = ps(2);
  state2.deck = ['a_tempting_target'];
  state2.active = [];
  const drawn = drawMissionsToHand(w, 2, 1);
  check('AI P2 drew A Tempting Target', drawn.length === 1 && drawn[0].id === 'a_tempting_target', drawn);
  const att: Obj = state2.active.length > 0 ? state2.active[0] : {};
  check('card is pending interaction (NOT auto-resolved by AIPlayer)', att.pending_interaction === true, att);
  check('no tempting_target_id was set behind the human\'s back', String(att.mission_data?.tempting_target_id ?? '') === '');
  const pendings = pendingInteractions(liveView(gs, w));
  check('pending interaction exposed for the dialog/AI gate', pendings.length === 1 && pendings[0].mission_id === 'a_tempting_target', pendings);
  check('responder is the human opponent P1', pendings.length === 1 && pendings[0].responder === 1, pendings);
  resolveTemptingTarget(w, 2, 'obj_nml_2');
  check('resolution stores the human\'s objective pick', String(att.mission_data?.tempting_target_id ?? '') === 'obj_nml_2');
  check('pending flag cleared', (att.pending_interaction ?? true) === false);

  // -- A Tempting Target: AI opponent picks (packages/ai; setup kept) --
  mkUnit('U_P1_NEAR', 1, V(px(10), px(26)));
  mkUnit('U_P2_NEAR', 2, V(px(34), px(33)));
  control().obj_nml_2 = 2;
  delete control().obj_nml_2;

  // -- Beacon: drawer designates; scoring tracks ONLY that unit --
  initializeForGame(w);
  setupTacticalDeck(w, 1);
  gs.meta.active_player = 1;
  let state1 = ps(1);
  state1.deck = ['beacon'];
  state1.active = [];
  gs.units = {};
  mkUnit('U_BEACON_FWD', 1, V(px(22), px(40)));
  mkUnit('U_HOME', 1, V(px(22), px(5)));
  drawMissionsToHand(w, 1, 1);
  const bcn: Obj = state1.active.length > 0 ? state1.active[0] : {};
  check('beacon drawn pending designation', bcn.pending_interaction === true, bcn);
  const eligible = beaconEligibleUnits(gs, 1);
  check('both friendly units eligible for designation', eligible.length === 2, eligible);
  resolveBeaconUnit(w, 1, 'U_HOME');
  check('designation stored', String(bcn.mission_data?.beacon_unit_id ?? '') === 'U_HOME');
  check('beacon flag set for the token badge', gs.units.U_HOME.flags?.beacon === true);
  let bcnVp = evaluateMissionConditions(w, 1, bcn);
  check('designated-at-home beacon scores 0 (forward NON-beacon unit ignored)', bcnVp === 0, bcnVp);
  bcn.mission_data.beacon_unit_id = 'U_BEACON_FWD';
  bcnVp = evaluateMissionConditions(w, 1, bcn);
  check('designated forward beacon scores the 5 VP tier', bcnVp === 5, bcnVp);
  for (const m of gs.units.U_BEACON_FWD.models) m.alive = false;
  bcnVp = evaluateMissionConditions(w, 1, bcn);
  check('destroyed beacon unit scores 0', bcnVp === 0, bcnVp);
  for (const m of gs.units.U_BEACON_FWD.models) m.alive = true;

  // -- Burden of Trust: guards auto-assign + guarded scoring --
  initializeForGame(w);
  setupTacticalDeck(w, 1);
  state1 = ps(1);
  state1.deck = ['burden_of_trust'];
  state1.active = [];
  gs.units = {};
  mkUnit('U_G1', 1, V(px(10), px(30)));
  mkUnit('U_G2', 1, V(px(34), px(30)));
  for (const k of Object.keys(control())) delete control()[k];
  control().obj_nml_1 = 1;
  control().obj_nml_2 = 1;
  drawMissionsToHand(w, 1, 1);
  const bot: Obj = state1.active.length > 0 ? state1.active[0] : {};
  check('burden of trust drawn active (no blocking interaction)', bot.id === 'burden_of_trust' && !(bot.pending_interaction ?? true), bot);
  const guards: Obj = bot.mission_data?.guards ?? {};
  check('guards auto-assigned to both in-range objectives', Object.keys(guards).length === 2 && (guards.obj_nml_1 ?? '') !== '' && (guards.obj_nml_2 ?? '') !== '', guards);
  check('distinct units guard distinct objectives', guards.obj_nml_1 !== guards.obj_nml_2, guards);
  check('revision window pending for the human prompt', bot.mission_data?.guards_prompt_pending === true);
  const pendingChoice = pendingGuardChoice(liveView(gs, w), 1);
  const pcObjectives: Obj[] = pendingChoice.objectives ?? [];
  check('pending guard choice exposes EVERY objective, not just in-range ones', pcObjectives.length === 5, pcObjectives.length);
  const nml1Ids = new Set<string>();
  let g1InRange = false;
  let g2InRange = false;
  for (const o of pcObjectives) {
    if (String(o.objective_id ?? '') !== 'obj_nml_1') continue;
    for (const e of o.eligible ?? []) {
      nml1Ids.add(String(e.unit_id ?? ''));
      if (e.unit_id === 'U_G1') g1InRange = !!e.in_range;
      if (e.unit_id === 'U_G2') g2InRange = !!e.in_range;
    }
  }
  check('every friendly unit is eligible for an objective regardless of range', nml1Ids.has('U_G1') && nml1Ids.has('U_G2'), [...nml1Ids]);
  check('in_range flag marks the unit on obj_nml_1 (U_G1) but not the far unit (U_G2)', g1InRange && !g2InRange, `g1=${g1InRange} g2=${g2InRange}`);
  let countGuarded = countGuardedObjectives(w, 1, {}, bot);
  check('both guarded objectives count while controlled + in range', countGuarded === 2, countGuarded);
  for (const m of gs.units[guards.obj_nml_1].models) m.alive = false;
  countGuarded = countGuardedObjectives(w, 1, {}, bot);
  check('dead guard drops its objective from the count', countGuarded === 1, countGuarded);
  control().obj_nml_2 = 2;
  countGuarded = countGuardedObjectives(w, 1, {}, bot);
  check('lost control drops the objective from the count', countGuarded === 0, countGuarded);
  control().obj_nml_2 = 1;
  const resGuards = resolveBurdenGuards(w, 1, { obj_nml_1: 'U_G2', obj_nml_2: 'U_G2' });
  check('duplicate guard collapsed to one objective', Object.keys(resGuards.guards ?? {}).length === 1, resGuards);
  check('guard prompt closed after resolution', (bot.mission_data?.guards_prompt_pending ?? true) === false);

  // -- Burden of Trust: auto picks fall back to the CLOSEST units --
  const unitsBefore = gs.units;
  const boardObjectives: Obj[] = gs.board.objectives ?? [];
  check('board exposes objectives to guard', boardObjectives.length >= 3, boardObjectives.length);
  const posOf = (p: unknown): { x: number; y: number } => posPx(p) ?? { x: 0, y: 0 };
  let minObjY = Infinity;
  for (const bo of boardObjectives) minObjY = Math.min(minObjY, posOf(bo.position).y);
  const backY = Math.max(px(0.5), minObjY - px(6.0));
  gs.units = {};
  mkUnit('U_FAR_A', 1, V(px(4), backY));
  mkUnit('U_FAR_B', 1, V(px(20), backY));
  mkUnit('U_FAR_C', 1, V(px(38), backY));
  mkUnit('U_ENEMY', 2, V(px(20), px(58)));
  let anyInRange = false;
  for (const bo of boardObjectives) {
    const bpos = posOf(bo.position);
    for (const uid of ['U_FAR_A', 'U_FAR_B', 'U_FAR_C']) if (hasModelWithinRange(gs.units[uid], bpos, px(3.0) + px(0.787))) anyInRange = true;
  }
  check('test setup: no unit is within control range of any objective', !anyInRange);
  autoAssignGuards(w, 1, bot as never);
  const farGuards: Obj = bot.mission_data?.guards ?? {};
  check('out-of-range auto picks are no longer empty (Keep Auto Picks does something)', Object.keys(farGuards).length === 3, farGuards);
  const farUsed = new Set<string>(Object.values(farGuards).map(String));
  check('each auto pick is a distinct friendly unit', farUsed.size === 3, farGuards);
  check('only the player\'s own units are auto-picked', !farUsed.has('U_ENEMY'), farGuards);
  let closestOk = true;
  let closestDetail = '';
  for (const objId of Object.keys(farGuards)) {
    let markerPos: unknown = null;
    for (const bo of boardObjectives) if (String(bo.id ?? '') === objId) markerPos = bo.position ?? null;
    if (markerPos === null) continue;
    const mp = posOf(markerPos);
    const pickedDist = unitEdgeDistanceTo(gs.units[String(farGuards[objId])], mp);
    for (const otherId of ['U_FAR_A', 'U_FAR_B', 'U_FAR_C']) {
      if (farUsed.has(otherId) && otherId !== String(farGuards[objId])) continue;
      const otherDist = unitEdgeDistanceTo(gs.units[otherId], mp);
      if (otherDist < pickedDist - 0.01) {
        closestOk = false;
        closestDetail = `${objId} picked ${farGuards[objId]} but ${otherId} is closer`;
      }
    }
  }
  check('every auto pick is the closest available unit to its objective', closestOk, closestDetail);
  const firstObjPos = posOf(boardObjectives[0].position);
  gs.units.U_FAR_A.models[0].position = { x: firstObjPos.x, y: firstObjPos.y };
  autoAssignGuards(w, 1, bot as never);
  const mixedGuards: Obj = bot.mission_data?.guards ?? {};
  check('a unit standing on a marker guards that marker', String(mixedGuards[String(boardObjectives[0].id ?? '')] ?? '') === 'U_FAR_A', mixedGuards);
  gs.units = unitsBefore;
  bot.mission_data.guards = { obj_nml_1: 'U_G1', obj_nml_2: 'U_G2' };
  bot.mission_data.guards_prompt_pending = false;

  // -- Final-round clause: active player scores opp-turn cards at game end --
  gs.meta.active_player = 1;
  gs.meta.battle_round = 5;
  control().obj_nml_2 = 1;
  for (const m of gs.units.U_G1.models) m.alive = true;
  bot.mission_data.guards = { obj_nml_1: 'U_G1', obj_nml_2: 'U_G2' };
  control().obj_nml_1 = 1;
  const normal = scoreSecondaryMissionsForPlayer(w, 1, false);
  check('no opp-turn scoring on your own turn without the clause call', !normal.some((r) => r.mission_id === 'burden_of_trust'), normal);
  const finalResults = scoreSecondaryMissionsForPlayer(w, 1, true);
  let foundBot = false;
  let botVp = 0;
  for (const r of finalResults) {
    if (r.mission_id === 'burden_of_trust') {
      foundBot = true;
      botVp = r.vp_earned;
    }
  }
  check('final-turn call scores Burden of Trust for the active player', foundBot, finalResults);
  check('2 guarded objectives = 4 VP', botVp === 4, botVp);

  // -- Plunder: scoring of the completed action (ShootingPhase part not ported) --
  gs.meta.active_player = 1;
  gs.meta.battle_round = 2;
  initializeForGame(w);
  setupTacticalDeck(w, 1);
  state1 = ps(1);
  state1.deck = [];
  state1.active = [createActiveMission(missionById(CARD_CTX, 'plunder'))];
  gs.units = {};
  mkUnit('U_RAIDER', 1, V(px(22), px(43)));
  mkUnit('U_STAYHOME', 1, V(px(22), px(5)));
  const poly = (pts: Array<[number, number]>) => new GodotPackedVector2Array(pts.map(([x, y]) => V(px(x), px(y))));
  gs.board.terrain_features = [
    { id: 'ruins_fwd', type: 'ruins', polygon: poly([[18, 40], [28, 40], [28, 46], [18, 46]]) },
    { id: 'ruins_home', type: 'ruins', polygon: poly([[18, 2], [28, 2], [28, 8], [18, 8]]) },
  ];
  // STAND-IN for shooting_phase.process_action(PERFORM_SECONDARY_ACTION Plunder by U_RAIDER)
  onActionCompleted(w, 1, { action_name: 'Plunder', completed: true, unit_id: 'U_RAIDER', location: 'terrain', terrain_id: 'ruins_fwd' });
  mkUnit('U_RAIDER2', 1, V(px(24), px(43)));
  const plVp = evaluateMissionConditions(w, 1, state1.active[0]);
  check('completed Plunder scores 5 VP', plVp === 5, plVp);

  // -- Cleanse (11e): non-home only, distinct objectives, control gate --
  initializeForGame(w);
  setupTacticalDeck(w, 1);
  state1 = ps(1);
  state1.deck = [];
  state1.active = [createActiveMission(missionById(CARD_CTX, 'cleanse'))];
  gs.units = {};
  mkUnit('U_CL_HOME', 1, V(px(22), px(5)));
  mkUnit('U_CL_NML', 1, V(px(10), px(30)));
  mkUnit('U_CL_NML2', 1, V(px(10.5), px(30.5)));
  for (const k of Object.keys(control())) delete control()[k];
  control().obj_nml_1 = 1;
  // STAND-IN for shooting_phase.process_action(PERFORM_SECONDARY_ACTION Cleanse by U_CL_NML)
  onActionCompleted(w, 1, { action_name: 'Cleanse', completed: true, unit_id: 'U_CL_NML', location: 'objective', objective_id: 'obj_nml_1' });
  onActionCompleted(w, 1, { action_name: 'Cleanse', completed: true, unit_id: 'U_CL_NML2', objective_id: 'obj_nml_1' });
  const cl = state1.active[0];
  let clVp = evaluateMissionConditions(w, 1, cl);
  check('duplicate-objective cleanses count once (2 VP tier)', clVp === 2, clVp);
  control().obj_nml_1 = 2;
  clVp = evaluateMissionConditions(w, 1, cl);
  check('cleanse does not complete if the objective is lost', clVp === 0, clVp);

  if (C.passed !== 40) throw new Error(`expected 40 ported checks, ran ${C.passed}`);
});
