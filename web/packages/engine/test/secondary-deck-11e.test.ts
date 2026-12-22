// Port of 40k/tests/test_secondary_deck_11e.gd (Godot: 102 passed, 0 failed,
// 2026-12-22). Same setup and asserted values, section by section; the TS
// autoload stand-ins are in test/support/smm-harness.ts.
//
// Not ported (7 checks), each for a reason outside this item:
//   - "10e deck has exactly 18 cards", "no edition-11 cards leak into the 10e
//     deck", "10e unchanged: hand capped at 2", "10e fixed dialog offers the 18
//     10e cards only", "10e fixed dialog has no 11e-only cards": 10th edition
//     (plan §10 decision 1: the 10e deck and draw rules are not ported).
//   - "11e fixed dialog offers exactly the 4 fixed-eligible cards": the UI
//     dialog (FixedMissionSelectionDialog.gd), Phase 5 (its eligibility source,
//     get_fixed_eligible_11e, is checked through setup_fixed_missions below).
//   - "all 18 deck cards have 11e instruction text": UI text
//     (get_mission_instructions), not in the ported card data (data/missions
//     header: the UI text helpers are not ported).
import { CARD_CTX } from './support/mission-cards.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as SMM from '../src/missions/secondary/index.ts';
import {
  awardSecondaryVp,
  checkAndReportUnitDestroyed,
  checkHighValueUnitDestroyed,
  countEnemyCharacterModelsDestroyed,
  countEnemyModelsDestroyedWithWounds,
  countEnemyUnitsDestroyed,
  createActiveMission,
  drawMissionsToHand,
  evaluateMissionConditions,
  handleWhenDrawn,
  initializeForGame,
  missionById,
  onTurnStart,
  setupFixedMissions,
  setupTacticalDeck,
  secondaryCards,
  TIMING_END_OF_EITHER_TURN,
  TIMING_END_OF_OPPONENT_TURN,
  TIMING_END_OF_YOUR_TURN,
  EFFECT_MANDATORY_SHUFFLE_BACK,
} from '../src/missions/secondary/index.ts';
import { SecondaryMissions } from '../src/data/missions/missions.ts';
import { autoloads, Checks } from './support/smm-harness.ts';

type Obj = { [k: string]: any };

const getScoring = (id: string): Obj => SecondaryMissions.getScoring(missionById(CARD_CTX, id));
const getWhenDrawn = (id: string): Obj => SecondaryMissions.getWhenDrawn(missionById(CARD_CTX, id));

/** _find_cond: a condition by check id (and optional extra key match). */
function findCond(scoring: Obj, check: string, extra: Obj = {}): Obj {
  for (const c of scoring.conditions ?? []) {
    if ((c.check ?? '') !== check) continue;
    let ok = true;
    for (const k of Object.keys(extra)) {
      if ((Object.hasOwn(c, k) ? c[k] : null) !== extra[k]) {
        ok = false;
        break;
      }
    }
    if (ok) return c;
  }
  return {};
}

test('test_secondary_deck_11e (95 of 102 checks; see header)', () => {
  const { gs, w } = autoloads();
  const C = new Checks();
  const check = C.check.bind(C);
  const ps = (p: number): Obj => w.d.player_state[String(p)];

  /** _kill_enemy_unit: a dead enemy (P2) unit reported destroyed. */
  function killEnemyUnit(unitId: string, woundsPerModel: number[], keywords: string[] = []): void {
    const models = woundsPerModel.map((wv, i) => ({ id: `m${i}`, alive: false, wounds: wv, current_wounds: 0, base_mm: 32, base_type: 'circular', position: { x: 500 + i * 30, y: 500 } }));
    gs.units[unitId] = { id: unitId, owner: 2, status: 2, meta: { name: unitId, keywords, points: 100, stats: {} }, models };
    checkAndReportUnitDestroyed(w, unitId);
  }

  check('autoloads present', typeof SMM.scoreSecondaryMissionsForPlayer === 'function' && typeof gs.meta === 'object' && typeof gs.mission_manager === 'object');

  // -- deck composition --
  const deck = secondaryCards(CARD_CTX).getMissionIdsForDeck11e();
  check('11e tactical deck has 18 cards', deck.length === 18, deck);
  for (const nid of ['a_grievous_blow', 'forward_position', 'burden_of_trust', 'centre_ground', 'beacon', 'outflank', 'plunder']) {
    check(`new card ${nid} present with data`, deck.includes(nid) && Object.keys(missionById(CARD_CTX, nid)).length > 0);
  }
  for (const gone of ['area_denial', 'extend_battle_lines', 'storm_hostile_objective', 'cull_the_horde', 'marked_for_death', 'establish_locus', 'deploy_teleport_homer']) {
    check(`retired 10e card ${gone} absent`, !deck.includes(gone));
  }
  for (const exact of ['forward_position', 'centre_ground', 'outflank', 'plunder', 'a_grievous_blow']) {
    check(`official card ${exact} not flagged approximate`, !(missionById(CARD_CTX, exact).approximate ?? false));
  }
  check('beacon keeps approximate flag (territory approximation only)', !!(missionById(CARD_CTX, 'beacon').approximate ?? false));
  check('burden_of_trust no longer approximate (real guard selection)', !(missionById(CARD_CTX, 'burden_of_trust').approximate ?? false));
  check('beacon when-drawn requires drawer unit designation', (getWhenDrawn('beacon').condition ?? '') === 'drawer_selects_unit');

  // -- official award data pins (11e) --
  const bel = getScoring('behind_enemy_lines');
  const belC = findCond(bel, 'units_wholly_in_opponent_deployment_zone');
  check('behind_enemy_lines: 3 VP per unit, max 5', (bel.conditions ?? []).length === 1 && !!belC.per_count && belC.vp === 3 && belC.vp_max === 5, bel);
  const np = getScoring('no_prisoners');
  const npC = findCond(np, 'enemy_units_destroyed_this_turn');
  check('no_prisoners: either turn, 2 VP per kill, max 5', np.when === TIMING_END_OF_EITHER_TURN && !!npC.per_count && npC.vp === 2 && npC.vp_max === 5, np);
  const owf = getScoring('overwhelming_force');
  const owfC = findCond(owf, 'enemy_units_destroyed_near_objective_this_turn');
  check('overwhelming_force: 3 VP per kill near objective, max 5', owfC.vp === 3 && owfC.vp_max === 5 && owf.when === TIMING_END_OF_EITHER_TURN, owf);
  const bid = getScoring('bring_it_down');
  const bidF = findCond(bid, 'enemy_models_wounds_10_plus_destroyed_this_turn', { mode: 'fixed' });
  const bidT = findCond(bid, 'enemy_models_wounds_10_plus_destroyed_this_turn', { mode: 'tactical' });
  check('bring_it_down fixed: 4 VP per W10+ model, uncapped', bidF.vp === 4 && !Object.hasOwn(bidF, 'vp_max'), bidF);
  check('bring_it_down tactical: 5 VP per W10+ model, max 5', bidT.vp === 5 && bidT.vp_max === 5, bidT);
  check('bring_it_down 11e when-drawn: replace if no 10+W enemy', (getWhenDrawn('bring_it_down').condition ?? '') === 'no_enemy_model_wounds_10_plus');
  const asn = getScoring('assassination');
  const asnBase = findCond(asn, 'enemy_character_models_destroyed_this_turn', { mode: 'fixed' });
  const asnBonus = findCond(asn, 'enemy_character_models_destroyed_this_turn', { cumulative: true });
  const asnTac = findCond(asn, 'character_models_destroyed_this_turn', { mode: 'tactical' });
  check('assassination fixed: 3 VP per CHARACTER model', asnBase.vp === 3 && !!asnBase.per_count, asnBase);
  check('assassination fixed bonus: cumulative 1 VP per W4+ CHARACTER', asnBonus.vp === 1 && (asnBonus.params?.min_wounds ?? 0) === 4, asnBonus);
  check('assassination tactical: flat 5 VP', asnTac.vp === 5, asnTac);
  const agb = getScoring('a_grievous_blow');
  const agbF = findCond(agb, 'enemy_units_13_plus_destroyed_this_turn', { mode: 'fixed' });
  const agbT = findCond(agb, 'enemy_units_13_plus_destroyed_this_turn', { mode: 'tactical' });
  check('a_grievous_blow fixed 4 / tactical 5 (max 5)', agbF.vp === 4 && !Object.hasOwn(agbF, 'vp_max') && agbT.vp === 5 && agbT.vp_max === 5, agb);
  check('a_grievous_blow when-drawn: replace if no 13+ model enemy unit', (getWhenDrawn('a_grievous_blow').condition ?? '') === 'no_enemy_unit_13_plus_models');
  const eng = getScoring('engage_on_all_fronts');
  const cnt = (c: Obj): unknown => c.params?.count ?? 0;
  check(
    'engage_on_all_fronts: fixed 2(3q)/4(4q), tactical 3(3q)/5(4q)',
    cnt(findCond(eng, 'presence_in_table_quarters', { mode: 'fixed', vp: 2 })) === 3 &&
      cnt(findCond(eng, 'presence_in_table_quarters', { mode: 'fixed', vp: 4 })) === 4 &&
      cnt(findCond(eng, 'presence_in_table_quarters', { mode: 'tactical', vp: 3 })) === 3 &&
      cnt(findCond(eng, 'presence_in_table_quarters', { mode: 'tactical', vp: 5 })) === 4,
    eng,
  );
  const dom = getScoring('display_of_might');
  check(
    'display_of_might: 2 VP your turn / 5 VP opponent turn',
    findCond(dom, 'more_units_wholly_in_no_mans_land_than_opponent', { timing: 'your_turn' }).vp === 2 &&
      findCond(dom, 'more_units_wholly_in_no_mans_land_than_opponent', { timing: 'opponent_turn' }).vp === 5 &&
      dom.when === TIMING_END_OF_EITHER_TURN,
    dom,
  );
  const bot = getScoring('burden_of_trust');
  const botC = findCond(bot, 'guarded_objectives');
  check('burden_of_trust: end of opponent turn, 2 VP per objective, max 5', bot.when === TIMING_END_OF_OPPONENT_TURN && botC.vp === 2 && botC.vp_max === 5, bot);
  const ds = getScoring('defend_stronghold');
  const dsHome = findCond(ds, 'control_objectives_in_own_deployment_zone');
  const dsBonus = findCond(ds, 'no_enemy_units_wholly_in_own_deployment_zone');
  check('defend_stronghold: opp turn r2+, 3 VP home + cumulative 2 VP', ds.when === TIMING_END_OF_OPPONENT_TURN && ds.min_round === 2 && dsHome.vp === 3 && dsBonus.vp === 2 && !!dsBonus.cumulative, ds);
  check('defend_stronghold 11e when-drawn: redraw round 1', (getWhenDrawn('defend_stronghold').condition ?? '') === 'first_battle_round');
  const fp = getScoring('forward_position');
  check(
    'forward_position: flat 5 VP, redraw round 1',
    findCond(fp, 'holds_enemy_home_objective').vp === 5 && getWhenDrawn('forward_position').condition === 'first_battle_round' && getWhenDrawn('forward_position').effect === EFFECT_MANDATORY_SHUFFLE_BACK,
    fp,
  );
  const cg = getScoring('centre_ground');
  const cg3 = findCond(cg, 'units_within_center_no_enemies_within', { vp: 3 });
  const cg5 = findCond(cg, 'units_within_center_no_enemies_within', { vp: 5 });
  check(
    'centre_ground: 3" friendly; tiers no-enemy-3"=3VP / no-enemy-6"=5VP',
    cg3.params?.friendly_range === 3.0 && cg3.params?.enemy_range === 3.0 && cg5.params?.friendly_range === 3.0 && cg5.params?.enemy_range === 6.0,
    cg,
  );
  const ofl = getScoring('outflank');
  check('outflank: 3 VP (edge, outside territory) / 5 VP (opposite edges)', !!findCond(ofl, 'units_near_board_edges', { vp: 3 }).params?.outside_own_territory && !!findCond(ofl, 'units_near_board_edges', { vp: 5 }).params?.opposite_edges, ofl);
  const bcn = getScoring('beacon');
  check('beacon: opp turn, 3 VP outside DZ / 5 VP outside territory', bcn.when === TIMING_END_OF_OPPONENT_TURN && findCond(bcn, 'unit_outside_own_dz').vp === 3 && findCond(bcn, 'unit_outside_own_territory').vp === 5, bcn);
  const pl = getScoring('plunder');
  check('plunder: flat 5 VP on Plunder action completed', findCond(pl, 'action_completed_this_turn').vp === 5, pl);
  check('plunder <-> cleanse mutual redraw wired', getWhenDrawn('plunder').details?.mission_id === 'cleanse' && getWhenDrawn('cleanse').details?.mission_id === 'plunder');
  const snml = getScoring('secure_no_mans_land');
  check(
    'secure_no_mans_land: single 5 VP tier at 2+ NML objectives',
    (snml.conditions ?? []).length === 1 && findCond(snml, 'control_objectives_in_no_mans_land').vp === 5 && findCond(snml, 'control_objectives_in_no_mans_land').params?.count === 2,
    snml,
  );
  const att = getScoring('a_tempting_target');
  check('a_tempting_target: end of YOUR turn at 11e', att.when === TIMING_END_OF_YOUR_TURN, att);

  // -- draw rules: 2/turn, no hand limit (11e) --
  initializeForGame(w);
  setupTacticalDeck(w, 1);
  const st = ps(1);
  check('deck built with 18 cards at e11', st.deck.length === 18, st.deck.length);
  drawMissionsToHand(w, 1);
  check('first draw: 2 cards in hand', st.active.length === 2, st.active.length);
  drawMissionsToHand(w, 1);
  check('second draw: hand grows to 4 (no hand limit)', st.active.length === 4, st.active.length);

  // -- fixed eligibility (11e) --
  initializeForGame(w);
  const bad = setupFixedMissions(w, 1, ['no_prisoners', 'assassination']);
  check('11e fixed: non-eligible card rejected', !(bad.success ?? true), bad);
  const good = setupFixedMissions(w, 1, ['assassination', 'a_grievous_blow']);
  check('11e fixed: two fixed-eligible cards accepted', good.success ?? false, good);

  // -- caps: 15/turn and 45 total (11e) --
  initializeForGame(w);
  setupTacticalDeck(w, 1);
  const award1 = awardSecondaryVp(w, 1, 14, 'test_a');
  const award2 = awardSecondaryVp(w, 1, 5, 'test_b');
  check('14 VP awarded freely', award1 === 14, award1);
  check('next 5 VP clipped to 1 by the 15/turn cap', award2 === 1, award2);
  onTurnStart(w, 1);
  const s1 = ps(1);
  check('turn window resets on turn start', Number(s1.secondary_vp_this_turn ?? -1) === 0);
  for (let t = 0; t < 2; t++) {
    awardSecondaryVp(w, 1, 15, 'test_c');
    onTurnStart(w, 1);
  }
  const finalAward = awardSecondaryVp(w, 1, 15, 'test_d');
  check('45 total cap: nothing awarded beyond it', finalAward === 0, finalAward);
  onTurnStart(w, 1);
  const overCap = awardSecondaryVp(w, 1, 5, 'test_e');
  check('fresh turn window does not bypass the total cap', overCap === 0, overCap);
  check('secondary_vp settled at exactly 45', s1.secondary_vp === 45, s1.secondary_vp);

  // -- official kill scoring (fixed vs tactical) --
  gs.meta.active_player = 1;
  gs.meta.battle_round = 2;
  initializeForGame(w);
  setupTacticalDeck(w, 1);
  w.d.units_destroyed_this_turn.length = 0;
  killEnemyUnit('U_TITAN', [12, 12], ['VEHICLE', 'TITANIC']);
  killEnemyUnit('U_CHAR_A', [5], ['CHARACTER']);
  killEnemyUnit('U_CHAR_B', [3], ['CHARACTER']);
  const horde = Array.from({ length: 13 }, () => 1);
  killEnemyUnit('U_HORDE_A', horde, ['INFANTRY']);
  killEnemyUnit('U_HORDE_B', horde, ['INFANTRY']);
  const mBid = createActiveMission(missionById(CARD_CTX, 'bring_it_down'));
  const mAsn = createActiveMission(missionById(CARD_CTX, 'assassination'));
  const mAgb = createActiveMission(missionById(CARD_CTX, 'a_grievous_blow'));
  const mNp = createActiveMission(missionById(CARD_CTX, 'no_prisoners'));
  check('tactical bring_it_down: 2x W12 models -> 10 clamped to 5', evaluateMissionConditions(w, 1, mBid) === 5, evaluateMissionConditions(w, 1, mBid));
  check('tactical assassination: flat 5 when 1+ CHARACTER died', evaluateMissionConditions(w, 1, mAsn) === 5);
  check('tactical a_grievous_blow: 2 hordes -> 10 clamped to 5', evaluateMissionConditions(w, 1, mAgb) === 5);
  check('tactical no_prisoners: 5 kills -> 10 clamped to vp_max 5', evaluateMissionConditions(w, 1, mNp) === 5);
  ps(1).mode = 'fixed';
  check('fixed bring_it_down: 4 VP x 2 W12 models = 8 (uncapped)', evaluateMissionConditions(w, 1, mBid) === 8, evaluateMissionConditions(w, 1, mBid));
  check('fixed assassination: 3x2 CHARACTERs + 1 (W4+) = 7', evaluateMissionConditions(w, 1, mAsn) === 7, evaluateMissionConditions(w, 1, mAsn));
  check('fixed a_grievous_blow: 4 VP x 2 hordes = 8 (uncapped)', evaluateMissionConditions(w, 1, mAgb) === 8);
  ps(1).mode = 'tactical';
  check('count W10+ models destroyed == 2', countEnemyModelsDestroyedWithWounds(w, 1, 10) === 2);
  check('count CHARACTER models destroyed == 2', countEnemyCharacterModelsDestroyed(w, 1, {}) === 2);
  check('count CHARACTER W4+ models destroyed == 1', countEnemyCharacterModelsDestroyed(w, 1, { min_wounds: 4 }) === 1);
  check('count 13+ strong units destroyed == 2', countEnemyUnitsDestroyed(w, 1, { min_models: 13 }) === 2);
  check('own losses never counted', countEnemyUnitsDestroyed(w, 2, {}) === 0);

  // -- per-condition timing + cumulative + tactical cap --
  const fakeTimed = {
    id: 'fake_timed',
    name: 'FakeTimed',
    scoring: {
      when: TIMING_END_OF_EITHER_TURN,
      conditions: [
        { check: 'enemy_unit_destroyed', params: {}, vp: 2, timing: 'your_turn' },
        { check: 'enemy_unit_destroyed', params: {}, vp: 5, timing: 'opponent_turn' },
      ],
    },
  };
  gs.meta.active_player = 1;
  check('timing gate: your-turn row scores on your turn (2 VP)', evaluateMissionConditions(w, 1, fakeTimed) === 2);
  gs.meta.active_player = 2;
  check('timing gate: opponent-turn row scores on their turn (5 VP)', evaluateMissionConditions(w, 1, fakeTimed) === 5);
  gs.meta.active_player = 1;
  const fakeCum = {
    id: 'fake_cum',
    name: 'FakeCum',
    scoring: {
      when: TIMING_END_OF_EITHER_TURN,
      conditions: [
        { check: 'enemy_unit_destroyed', params: {}, vp: 3 },
        { check: 'enemy_unit_destroyed', params: {}, vp: 2, cumulative: true },
      ],
    },
  };
  check('cumulative row sums with base (3+2=5)', evaluateMissionConditions(w, 1, fakeCum) === 5);
  const fakeBig = { id: 'fake_big', name: 'FakeBig', scoring: { when: TIMING_END_OF_EITHER_TURN, conditions: [{ check: 'enemy_units_destroyed_this_turn', per_count: true, params: {}, vp: 3 }] } };
  check('11e tactical per-scoring cap clips 15 -> 5', evaluateMissionConditions(w, 1, fakeBig) === 5);
  ps(1).mode = 'fixed';
  check('fixed mode is not clipped by the tactical cap', evaluateMissionConditions(w, 1, fakeBig) === 15);
  ps(1).mode = 'tactical';

  // -- objective-based official scoring --
  const savedObjectives = gs.board.objectives ?? [];
  const savedControl = gs.mission_manager.objective_control_state;
  gs.board.objectives = [
    { id: 'obj_home_p1', zone: 'player1', position: { x: 200, y: 200 } },
    { id: 'obj_home_p2', zone: 'player2', position: { x: 2000, y: 2000 } },
    { id: 'obj_nml_1', zone: 'no_mans_land', position: { x: 900, y: 900 } },
    { id: 'obj_nml_2', zone: 'no_mans_land', position: { x: 1200, y: 900 } },
  ];
  gs.mission_manager.objective_control_state = { obj_home_p1: 1, obj_nml_1: 1, obj_nml_2: 1, obj_home_p2: 2 };
  const mSnml = createActiveMission(missionById(CARD_CTX, 'secure_no_mans_land'));
  check('secure_no_mans_land: 2 NML objectives -> 5 VP', evaluateMissionConditions(w, 1, mSnml) === 5);
  const mBot = createActiveMission(missionById(CARD_CTX, 'burden_of_trust'));
  check('burden_of_trust: 3 guarded objectives -> 6 clamped to 5', evaluateMissionConditions(w, 1, mBot) === 5, SMM.countGuardedObjectives(w, 1, {}));
  gs.mission_manager.objective_control_state = { obj_home_p1: 1, obj_nml_1: 1 };
  check('burden_of_trust: 2 guarded objectives -> 4 VP', evaluateMissionConditions(w, 1, mBot) === 4);
  const mDs = createActiveMission(missionById(CARD_CTX, 'defend_stronghold'));
  check('defend_stronghold: home held + clear DZ -> 3+2=5', evaluateMissionConditions(w, 1, mDs) === 5, evaluateMissionConditions(w, 1, mDs));
  const mFp = createActiveMission(missionById(CARD_CTX, 'forward_position'));
  gs.mission_manager.objective_control_state = { obj_home_p2: 1 };
  check('forward_position: opponent home held -> 5 VP', evaluateMissionConditions(w, 1, mFp) === 5);
  gs.mission_manager.objective_control_state = savedControl;
  gs.board.objectives = savedObjectives;

  // -- when-drawn deck operations (11e) --
  gs.meta.battle_round = 2;
  initializeForGame(w);
  setupTacticalDeck(w, 1);
  let bidWd = handleWhenDrawn(w, 1, missionById(CARD_CTX, 'bring_it_down'));
  check('bring_it_down replaced when opponent lacks 10+W models', bidWd.action === 'discard_and_draw', bidWd);
  let agbWd = handleWhenDrawn(w, 1, missionById(CARD_CTX, 'a_grievous_blow'));
  check('a_grievous_blow replaced when opponent lacks 13+ model units', agbWd.action === 'discard_and_draw', agbWd);
  gs.units.U_LIVE_TANK = {
    id: 'U_LIVE_TANK',
    owner: 2,
    status: 2,
    meta: { name: 'LiveTank', keywords: ['VEHICLE'], points: 150, stats: {} },
    models: [{ id: 'm1', alive: true, wounds: 11, current_wounds: 11, base_mm: 100, base_type: 'circular', position: { x: 600, y: 600 } }],
  };
  gs.units.U_LIVE_HORDE = {
    id: 'U_LIVE_HORDE',
    owner: 2,
    status: 2,
    meta: { name: 'LiveHorde', keywords: ['INFANTRY'], points: 120, stats: {} },
    models: Array.from({ length: 13 }, (_, i) => ({ id: `m${i}`, alive: true, wounds: 1, current_wounds: 1, base_mm: 25, base_type: 'circular', position: { x: 700 + i * 26, y: 700 } })),
  };
  bidWd = handleWhenDrawn(w, 1, missionById(CARD_CTX, 'bring_it_down'));
  check('bring_it_down kept when a 10+W enemy model exists', bidWd.action === 'add_to_active', bidWd);
  agbWd = handleWhenDrawn(w, 1, missionById(CARD_CTX, 'a_grievous_blow'));
  check('a_grievous_blow kept when a 13+ model enemy unit exists', agbWd.action === 'add_to_active', agbWd);
  let plWd = handleWhenDrawn(w, 1, missionById(CARD_CTX, 'plunder'));
  check('plunder kept when cleanse is not active', plWd.action === 'add_to_active', plWd);
  ps(1).active.push(createActiveMission(missionById(CARD_CTX, 'cleanse')));
  plWd = handleWhenDrawn(w, 1, missionById(CARD_CTX, 'plunder'));
  check('plunder shuffled back while cleanse is active', plWd.action === 'shuffle_back', plWd);
  let clWd = handleWhenDrawn(w, 1, missionById(CARD_CTX, 'cleanse'));
  check('cleanse kept when plunder is not active', clWd.action === 'add_to_active', clWd);
  ps(1).active.push(createActiveMission(missionById(CARD_CTX, 'plunder')));
  clWd = handleWhenDrawn(w, 1, missionById(CARD_CTX, 'cleanse'));
  check('cleanse shuffled back while plunder is active', clWd.action === 'shuffle_back', clWd);
  gs.meta.battle_round = 1;
  for (const redrawId of ['behind_enemy_lines', 'forward_position', 'defend_stronghold']) {
    const wd = handleWhenDrawn(w, 1, missionById(CARD_CTX, redrawId));
    check(`${redrawId} shuffled back in round 1`, wd.action === 'shuffle_back', wd);
  }
  gs.meta.battle_round = 2;

  // -- legacy checker retained --
  gs.units.U_HV = {
    id: 'U_HV',
    owner: 2,
    meta: { name: 'BigThing', keywords: ['VEHICLE'], points: 180, stats: {} },
    models: [{ id: 'm1', alive: false, wounds: 12, current_wounds: 0, base_mm: 100, base_type: 'circular', position: { x: 500, y: 500 } }],
  };
  w.d.units_destroyed_this_turn.length = 0;
  checkAndReportUnitDestroyed(w, 'U_HV');
  check('high-value kill detected (180 pts / 12W model)', checkHighValueUnitDestroyed(w, 1, { min_points: 100, min_wounds: 10 }));
  check('high-value threshold respected', !checkHighValueUnitDestroyed(w, 1, { min_points: 500, min_wounds: 20 }));
  check('destroyed record carries per-model wounds', JSON.stringify(w.d.units_destroyed_this_turn[0].model_wounds ?? []) === '[12]');

  assert.equal(C.passed, 95);
});
