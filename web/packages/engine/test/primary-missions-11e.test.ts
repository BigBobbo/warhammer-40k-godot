// Port of 40k/tests/test_primary_missions_11e.gd (56 checks in Godot): the
// 25-card disposition table, the official award pin, initialisation, Command /
// EOT / EOG scoring, caps, Round-5 switch, kill / hold_new / per_new rules,
// exclusive tiers, Death Trap / Gather Intel / Smoke and Mirrors evaluators,
// Sabotage, Vital Link, Punishment. Same fixture (the Godot autoload state,
// test/support/primary-fixture.ts), same calls in the same order, same
// asserted values. The last Godot check ("10e Take and Hold still scores 5
// VP/objective") exercises the 10e dispatch, which is not ported (plan §10.1,
// 11th edition only): it is listed in NOT_PORTABLE below, not asserted.
import { CARD_CTX } from './support/mission-cards.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { primaryCards, objectiveInEnemyTerritory11e } from '../src/missions/primary/index.ts';
import { objectiveDesignation, objectiveIdsByDesignation } from '../src/missions/objectives.ts';
import { Mgr, clearControl, findObjByZone, initialState, resetVp } from './support/primary-fixture.ts';
import { GODOT_LOGS, comparableLogs } from './support/primary-fixture.ts';

type O = { [k: string]: any };

/** Godot checks that exercise 10e code (plan §10.1): not ported. */
export const NOT_PORTABLE = ['10e Take and Hold still scores 5 VP/objective'];

function ruleSig(rule: O): string {
  const bits = [String(rule.when ?? '?'), String(rule.type ?? '?')];
  if ('min' in rule) bits.push(`min=${Math.trunc(rule.min)}`);
  if ('vp_per' in rule) bits.push(`per=${Math.trunc(rule.vp_per)}`);
  if ('vp' in rule) bits.push(`vp=${Math.trunc(rule.vp)}`);
  if ('rounds' in rule) bits.push(`r${Math.trunc(rule.rounds[0])}-${Math.trunc(rule.rounds[1])}`);
  if ('exclusive_group' in rule) bits.push('x');
  return bits.join('|');
}

const EXPECTED_AWARDS: { [id: string]: string[] } = {
  battlefield_dominance: ['eot|hold_more|vp=2|r1-2', 'command|per_objective|per=3|r2-5', 'command|per_objective|per=2|r2-5'],
  immovable_object: ['eot|hold_central|vp=3', 'command|per_objective|per=5|r2-5'],
  purge_and_secure: ['eot|destroyed_started_on_objective|vp=3|x', 'command|per_objective|per=4|r2-5', 'eot|hold_new|vp=3|r2-5'],
  inescapable_dominion: ['eot|hold_min|min=3|vp=4', 'command|hold_min|min=2|vp=5|r2-5', 'command|hold_more|vp=4|r2-5', 'eog|hold_enemy_home|vp=5'],
  determined_acquisition: ['eot|per_new_objective|per=2', 'command|per_objective|per=3|r2-5', 'command|per_objective|per=3|r2-5'],
  unstoppable_force: ['eot|destroyed_min|min=1|vp=3', 'command|per_objective|per=4|r2-5', 'eot|hold_new|vp=3|r2-5', 'eog|hold_central|vp=5'],
  meatgrinder: ['eot|destroyed_min|min=1|vp=3', 'command|hold_min|min=1|vp=4|r2-5', 'eot|killed_more_than_opponent_last_turn|vp=5|r2-5', 'eot|hold_enemy_home|vp=5|r2-5'],
  punishment: ['eot_any|condemned_left|vp=5', 'command|hold_min|min=1|vp=4|r2-5', 'command|hold_more|vp=5|r2-5', 'eog|hold_enemy_home|vp=8'],
  consecrate: ['eot|consecrated_count|vp=3|x', 'eot|consecrated_count|vp=6|x', 'command|hold_min|min=1|vp=4|r2-5', 'command|hold_more|vp=4|r2-5', 'eog|consecrated_enemy_home|vp=5'],
  destroyers_wrath: ['eot|destroyed_min|min=1|vp=3', 'command|hold_min|min=1|vp=4|r2-5', 'command|hold_more|vp=6|r2-5', 'eot|killed_more_than_opponent_last_turn|vp=4|r2-5'],
  reconnaissance_sweep: ['eot|quarters|min=3|vp=3|x', 'eot|quarters|min=4|vp=6|x', 'eot|destroyed_per_unit|per=1', 'command|hold_min|min=1|vp=3|r2-5'],
  triangulation: ['command|hold_min|min=1|vp=4|r2-5', 'eot|triangulated_count|vp=3|r2-5|x', 'eot|triangulated_count|vp=6|r2-5|x', 'eot|triangulated_count|vp=10|r2-5|x', 'eog|hold_min|min=4|vp=10'],
  gather_intel: ['eot|hold_central|vp=6|r1-1', 'command|hold_min|min=1|vp=4|r2-5', 'eot|intel_tokens_placed|per=7|r2-5', 'eog|operation_markers_min|min=3|vp=5', 'eog|intel_token_on_enemy_home|vp=5'],
  search_and_scour: ['eot|hold_central|vp=3', 'eot|destroyed_in_terrain_area|vp=2', 'command|per_objective|per=4|r2-5', 'eog|no_enemy_wholly_in_my_dz|vp=5'],
  surveil_the_foe: ['eot|action|vp=4', 'command|hold_min|min=1|vp=4|r2-5', 'command|hold_more|vp=4|r2-5', 'eot|no_enemy_markers|vp=5|r2-5'],
  secure_asset: ['eot|hold_min|min=1|vp=4', 'eot|destroyed_near_central|vp=2', 'command|hold_min|min=1|vp=4|r2-5', 'command|hold_min|min=3|vp=4|r2-5'],
  vital_link: ['eot|central_operation_markers|vp=2', 'command|hold_min|min=1|vp=4|r2-5', 'command|hold_central|vp=4|r2-5', 'eog|hold_enemy_home|vp=10'],
  vanguard_operation: ['eot|vanguard_terrain_area|vp=4', 'eot|destroyed_min|min=1|vp=2', 'command|hold_min|min=1|vp=4|r2-5', 'eog|hold_enemy_home|vp=10'],
  sabotage: ['eot|sabotage_per_objective|per=3', 'command|hold_min|min=1|vp=4|r2-5'],
  extract_relic: ['eot|sensor_sweep_vp|vp=4', 'eot|destroyed_started_on_objective|vp=3', 'eot|relic_final_marker|vp=4', 'command|hold_min|min=1|vp=4|r2-5', 'eog|relic_final_marker|vp=5'],
  death_trap: ['eot|trapped_score|per=2', 'eot|destroyed_in_terrain_area|vp=3', 'command|hold_min|min=1|vp=4|r2-5'],
  delaying_action: ['eot|destroyed_per_unit|per=2', 'command|hold_min|min=1|vp=4|r2-5', 'eot|hold_central_plus_nml|vp=3|r2-5'],
  outmanoeuvre: ['eot|hold_enemy_home|vp=10', 'eot|per_objective|per=4|r1-1', 'command|per_objective|per=5|r2-3', 'eot|per_objective|per=6|r4-5'],
  smoke_and_mirrors: ['eot|decoyed_score|per=2', 'command|hold_min|min=1|vp=4|r2-5', 'eog|decoyed_total_eog|min=4|vp=10'],
  locate_and_deny: ['eot|destroyed_started_on_objective|vp=4', 'eot|relic_final_marker|vp=4', 'command|hold_min|min=1|vp=4|r2-5', 'eog|relic_final_marker|vp=5'],
};

const EXPECTED_APPROX = ['purge_and_secure', 'gather_intel', 'search_and_scour', 'surveil_the_foe', 'secure_asset', 'vital_link', 'vanguard_operation', 'extract_relic', 'death_trap', 'locate_and_deny'];

test('test_primary_missions_11e (55 of 56 Godot checks; the 10e one is not portable)', () => {
  const results: { label: string; ok: boolean; detail: string }[] = [];
  const check = (label: string, cond: boolean, detail: unknown = ''): void => {
    results.push({ label, ok: cond, detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
  };
  const state = initialState();
  const mgr = new Mgr(state);
  const gs = { state };
  const pvp = (pk = '1'): number => Math.trunc(gs.state.players[pk].primary_vp);
  check('autoloads present', mgr !== null && gs !== null);

  // -- pairing table --
  const cards = primaryCards(CARD_CTX).getAllCards();
  check('25 primary mission cards', cards.length === 25, String(cards.length));
  const ids: O = {};
  let complete = true;
  for (const own of primaryCards(CARD_CTX).DISPOSITIONS) {
    for (const opp of primaryCards(CARD_CTX).DISPOSITIONS) {
      const card = primaryCards(CARD_CTX).getCard(own, opp);
      if (Object.keys(card).length === 0) complete = false;
      else ids[card.id] = true;
    }
  }
  check('all 25 disposition pairings resolve', complete);
  check('all card ids unique', Object.keys(ids).length === 25, String(Object.keys(ids).length));
  check('TH vs TH is Battlefield Dominance', (primaryCards(CARD_CTX).getCard('take_and_hold', 'take_and_hold').id ?? '') === 'battlefield_dominance');
  check('DI vs PF is Delaying Action', (primaryCards(CARD_CTX).getCard('disruption', 'purge_the_foe').id ?? '') === 'delaying_action');

  // -- official award table pin --
  let tableOk = true;
  for (const cid of Object.keys(EXPECTED_AWARDS)) {
    const card = primaryCards(CARD_CTX).getCardById(cid);
    const sigs = (card.rules ?? []).map(ruleSig);
    if (JSON.stringify(sigs) !== JSON.stringify(EXPECTED_AWARDS[cid])) tableOk = false;
  }
  check('all 25 cards carry the official award rows', tableOk);
  let flagsOk = true;
  for (const card of cards) {
    const flagged = card.approximate ?? false;
    if (flagged !== EXPECTED_APPROX.includes(String(card.id ?? ''))) flagsOk = false;
  }
  check('approximate flags only on cards with engine stand-ins', flagsOk);

  // -- disposition initialization --
  mgr.initializeDispositions11e('take_and_hold', 'disruption');
  check('P1 (TH vs DI) plays Determined Acquisition', (mgr.getPrimaryMissionForPlayer(1).id ?? '') === 'determined_acquisition');
  check('P2 (DI vs TH) plays Death Trap', (mgr.getPrimaryMissionForPlayer(2).id ?? '') === 'death_trap');
  check('dispositions stored in meta', (gs.state.meta.dispositions_11e?.['1'] ?? '') === 'take_and_hold');
  mgr.initializeDispositions11e('bogus', 'priority_assets');
  check('unknown disposition falls back to take_and_hold', (mgr.getPrimaryMissionForPlayer(1).id ?? '') === 'inescapable_dominion');

  // -- command scoring: Battlefield Dominance --
  mgr.initializeDispositions11e('take_and_hold', 'take_and_hold');
  const home1 = findObjByZone(state, 'player1');
  const home2 = findObjByZone(state, 'player2');
  const nml = findObjByZone(state, 'no_mans_land');
  check('board has home + NML objectives', home1 !== '' && home2 !== '' && nml !== '');
  gs.state.meta.battle_round = 2;
  gs.state.meta.active_player = 1;
  resetVp(mgr);
  clearControl(mgr);
  mgr.put(['objective_control_state', home1], 1);
  mgr.put(['objective_control_state', nml], 1);
  mgr.scorePrimaryObjectives();
  check('R2 command: 3x2 objectives + 2x1 home-held bonus = 8 VP', pvp() === 8, String(pvp()));
  mgr.scorePrimaryEot11e(1);
  check('R2 EOT adds the majority award (total 10)', pvp() === 10, String(pvp()));
  resetVp(mgr);
  mgr.put(['objective_control_state', home1], 0);
  mgr.scorePrimaryObjectives();
  check('home objective lost: bonus row off (3 VP)', pvp() === 3, String(pvp()));
  mgr.put(['objective_control_state', home1], 1);

  // -- caps: 15/turn and 45 total --
  resetVp(mgr);
  mgr.awardPrimaryVp11e(1, 12, 'test', 'command');
  mgr.awardPrimaryVp11e(1, 9, 'test', 'command');
  check('second award clipped to the 15/turn window', pvp() === 15, String(pvp()));
  mgr.onTurnStart11e(1);
  check('turn window resets on turn start', Math.trunc(mgr.mm.primary_vp_this_turn['1']) === 0);
  gs.state.players['1'].primary_vp = 44;
  mgr.awardPrimaryVp11e(1, 10, 'test', 'command');
  check('45 total cap respected', pvp() === 45, String(pvp()));

  // -- Round 5: command scoring switches to end of turn --
  mgr.initializeDispositions11e('take_and_hold', 'take_and_hold');
  gs.state.meta.battle_round = 5;
  resetVp(mgr);
  clearControl(mgr);
  mgr.put(['objective_control_state', home1], 1);
  mgr.put(['objective_control_state', nml], 1);
  mgr.scorePrimaryObjectives();
  check('R5 Command phase awards nothing', pvp() === 0, String(pvp()));
  mgr.scorePrimaryEot11e(1);
  check('R5 EOT scores the command conditions (3x2 + 2x1 = 8 VP)', pvp() === 8, String(pvp()));

  // -- EOT kill conditions: Delaying Action --
  mgr.initializeDispositions11e('disruption', 'purge_the_foe');
  gs.state.meta.battle_round = 3;
  resetVp(mgr);
  mgr.put(['kills_per_round', '3'], { '1': 2, '2': 0 });
  mgr.put(['kills_this_round'], { '1': 0, '2': 0 });
  clearControl(mgr);
  mgr.scorePrimaryEot11e(1);
  check('EOT: 2 VP per destroyed unit x2 = 4 VP', pvp() === 4, String(pvp()));
  mgr.put(['kills_per_round'], {});

  // -- hold_new: Unstoppable Force --
  mgr.initializeDispositions11e('purge_the_foe', 'take_and_hold');
  gs.state.meta.battle_round = 2;
  gs.state.meta.active_player = 1;
  resetVp(mgr);
  mgr.put(['kills_this_round'], { '1': 0, '2': 0 });
  mgr.put(['kills_per_round'], {});
  clearControl(mgr);
  mgr.put(['control_at_turn_start', '1'], []);
  mgr.put(['objective_control_state', nml], 1);
  mgr.scorePrimaryObjectives();
  check('command: 4 VP per non-home objective x1 = 4 VP', pvp() === 4, String(pvp()));
  mgr.scorePrimaryEot11e(1);
  check('EOT adds 3 VP for the newly captured objective (total 7)', pvp() === 7, String(pvp()));
  resetVp(mgr);
  mgr.put(['control_at_turn_start', '1'], [nml]);
  mgr.scorePrimaryObjectives();
  mgr.scorePrimaryEot11e(1);
  check('already-held objective: per-objective hold only (4 VP)', pvp() === 4, String(pvp()));

  // -- per_new_objective: Determined Acquisition --
  mgr.initializeDispositions11e('take_and_hold', 'disruption');
  gs.state.meta.battle_round = 2;
  gs.state.meta.active_player = 1;
  resetVp(mgr);
  clearControl(mgr);
  mgr.put(['control_at_turn_start', '1'], []);
  mgr.put(['objective_control_state', home1], 1);
  mgr.put(['objective_control_state', nml], 1);
  mgr.scorePrimaryObjectives();
  check('command: 3 VP per controlled objective x2 = 6 VP', pvp() === 6, String(pvp()));
  mgr.scorePrimaryEot11e(1);
  check('EOT: 2 VP per objective newly controlled this turn x2 (total 10)', pvp() === 10, String(pvp()));
  resetVp(mgr);
  mgr.put(['control_at_turn_start', '1'], [home1, nml]);
  mgr.scorePrimaryObjectives();
  mgr.scorePrimaryEot11e(1);
  check('no new captures: command row only (6 VP)', pvp() === 6, String(pvp()));

  // -- EOG conditions: enemy home (Inescapable Dominion) --
  mgr.initializeDispositions11e('take_and_hold', 'priority_assets');
  gs.state.meta.battle_round = 5;
  resetVp(mgr);
  clearControl(mgr);
  mgr.put(['objective_control_state', home2], 1);
  mgr.scorePrimaryEog11e();
  check('EOG: 5 VP for holding the enemy home objective', pvp() === 5, String(pvp()));
  mgr.scorePrimaryEog11e();
  check('EOG scoring is idempotent', pvp() === 5, String(pvp()));

  // -- Outmanoeuvre escalation --
  mgr.initializeDispositions11e('disruption', 'disruption');
  clearControl(mgr);
  mgr.put(['objective_control_state', nml], 1);
  gs.state.meta.battle_round = 1;
  gs.state.meta.active_player = 1;
  resetVp(mgr);
  mgr.scorePrimaryObjectives();
  check('R1 command: nothing (the R1 rate pays at EOT)', pvp() === 0, String(pvp()));
  mgr.scorePrimaryEot11e(1);
  check('R1 EOT: 4 VP per non-home objective', pvp() === 4, String(pvp()));
  gs.state.meta.battle_round = 2;
  resetVp(mgr);
  mgr.scorePrimaryObjectives();
  check('R2 command: 5 VP per non-home objective', pvp() === 5, String(pvp()));
  gs.state.meta.battle_round = 4;
  resetVp(mgr);
  mgr.scorePrimaryObjectives();
  mgr.scorePrimaryEot11e(1);
  check('R4: rate escalates to 6 VP at EOT (command row closed)', pvp() === 6, String(pvp()));
  gs.state.meta.battle_round = 5;
  resetVp(mgr);
  mgr.scorePrimaryObjectives();
  mgr.scorePrimaryEot11e(1);
  check('R5 EOT still pays the 6 VP rate', pvp() === 6, String(pvp()));

  // -- objective designations --
  check('home objectives designated', objectiveDesignation(state, home1) === 'home' && objectiveDesignation(state, home2) === 'home');
  const centrals = objectiveIdsByDesignation(state, 'central');
  const expansions = objectiveIdsByDesignation(state, 'expansion');
  check('exactly one central objective', centrals.length === 1, centrals);
  check('remaining NML objectives are expansions', expansions.length === 2, expansions);

  // -- Triangulation tiers 3/6/10 (exclusive) --
  mgr.initializeDispositions11e('reconnaissance', 'purge_the_foe');
  gs.state.meta.battle_round = 2;
  gs.state.meta.active_player = 1;
  resetVp(mgr);
  mgr.put(['kills_this_round'], { '1': 0, '2': 0 });
  mgr.put(['kills_per_round'], {});
  clearControl(mgr);
  mgr.put(['objective_control_state', nml], 1);
  mgr.scorePrimaryEot11e(1);
  check('Triangulate auto-marks the controlled objective', JSON.stringify(mgr.mm.primary_state_11e['1'].triangulated) === JSON.stringify([nml]), mgr.mm.primary_state_11e['1'].triangulated);
  check('1 triangulated objective scores 3 VP at EOT', pvp() === 3, String(pvp()));
  resetVp(mgr);
  mgr.put(['primary_state_11e', '1', 'triangulated'], [nml, home1, home2]);
  mgr.scorePrimaryEot11e(1);
  check('3+ triangulated: only the best tier pays (10 VP, not 19)', pvp() === 10, String(pvp()));
  resetVp(mgr);
  mgr.put(['eog_primary_scored'], false);
  for (const id of Object.keys(mgr.mm.objective_control_state)) mgr.put(['objective_control_state', id], 1);
  mgr.scorePrimaryEog11e();
  check('EOG: holding 4+ objectives pays 10 VP', pvp() === 10, String(pvp()));

  // -- exclusive tiers: Consecrate 3/6 --
  mgr.initializeDispositions11e('purge_the_foe', 'reconnaissance');
  gs.state.meta.battle_round = 3;
  gs.state.meta.active_player = 1;
  resetVp(mgr);
  mgr.put(['kills_this_round'], { '1': 0, '2': 0 });
  mgr.put(['kills_per_round'], {});
  clearControl(mgr);
  mgr.put(['primary_state_11e', '1', 'consecrated'], ['obj_a']);
  mgr.scorePrimaryEot11e(1);
  check('1-2 consecrated objectives pay the 3 VP tier', pvp() === 3, String(pvp()));
  resetVp(mgr);
  mgr.put(['primary_state_11e', '1', 'consecrated'], ['obj_a', 'obj_b', 'obj_c']);
  mgr.scorePrimaryEot11e(1);
  check('3+ consecrated: only the 6 VP tier pays (not 9)', pvp() === 6, String(pvp()));

  // -- Death Trap: trapped_score pays per terrain trapped THIS TURN --
  mgr.initializeDispositions11e('disruption', 'take_and_hold');
  mgr.put(['primary_state_11e', '1', 'trapped'], ['T_OLD', 'T_NEW']);
  mgr.put(['primary_state_11e', '1', 'trapped_this_turn'], ['T_NEW']);
  const dtRule = { type: 'trapped_score', vp_per: 2, objective_bonus: 3 };
  check('only this turn\'s trap pays (2 VP)', Math.trunc(mgr.evaluatePrimaryRule11e(1, dtRule, 2)) === 2, String(mgr.evaluatePrimaryRule11e(1, dtRule, 2)));
  mgr.unset(['primary_state_11e', '1', 'trapped_this_turn']);
  check('legacy saves without the per-turn key fall back to all traps (4 VP)', Math.trunc(mgr.evaluatePrimaryRule11e(1, dtRule, 2)) === 4, String(mgr.evaluatePrimaryRule11e(1, dtRule, 2)));

  // -- Gather Intel: EOG operation-marker awards --
  mgr.initializeDispositions11e('reconnaissance', 'reconnaissance');
  const omRule = { type: 'operation_markers_min', min: 3, vp: 5 };
  const ehRule = { type: 'intel_token_on_enemy_home', vp: 5 };
  mgr.put(['primary_state_11e', '1', 'intel_tokens'], [nml]);
  check('fewer than 3 markers score 0', Math.trunc(mgr.evaluatePrimaryRule11e(1, omRule, 5)) === 0);
  check('no token near the opponent\'s home scores 0', Math.trunc(mgr.evaluatePrimaryRule11e(1, ehRule, 5)) === 0);
  mgr.put(['primary_state_11e', '1', 'intel_tokens'], [nml, home1, home2]);
  check('3+ markers on the battlefield pay 5 VP at EOG', Math.trunc(mgr.evaluatePrimaryRule11e(1, omRule, 5)) === 5);
  check('a marker at the opponent\'s home objective pays 5 VP at EOG', Math.trunc(mgr.evaluatePrimaryRule11e(1, ehRule, 5)) === 5);

  // -- Smoke and Mirrors --
  mgr.initializeDispositions11e('disruption', 'reconnaissance');
  mgr.put(['primary_state_11e', '1', 'decoyed_ever'], [nml]);
  mgr.put(['primary_state_11e', '1', 'decoyed'], []);
  const smRule = { type: 'decoyed_score', vp_per: 2, enemy_territory_bonus: 2 };
  const smExpected = 2 + (objectiveInEnemyTerritory11e(state, nml, 1) ? 2 : 0);
  check('decoyed_score reads the never-clearing tag (decoyed_ever)', Math.trunc(mgr.evaluatePrimaryRule11e(1, smRule, 2)) === smExpected, `${mgr.evaluatePrimaryRule11e(1, smRule, 2)} vs ${smExpected}`);

  // -- Sabotage per-objective + territory bonus --
  mgr.initializeDispositions11e('priority_assets', 'priority_assets');
  gs.state.meta.battle_round = 2;
  gs.state.meta.active_player = 1;
  resetVp(mgr);
  clearControl(mgr);
  mgr.put(['objective_control_state', nml], 1);
  const centralId = objectiveIdsByDesignation(state, 'central')[0] as string;
  mgr.put(['objective_control_state', centralId], 1);
  mgr.scorePrimaryEot11e(1);
  const sabIds = [nml];
  if (centralId !== nml) sabIds.push(centralId);
  let expectedSab = 0;
  for (const oid of sabIds) {
    expectedSab += 3;
    if (objectiveInEnemyTerritory11e(state, oid, 1)) expectedSab += 2;
  }
  check('Sabotage: 3 VP per non-home + 2 territory/central bonus', pvp() === expectedSab, `${pvp()} vs ${expectedSab}`);

  // -- Vital Link operation markers --
  mgr.initializeDispositions11e('priority_assets', 'purge_the_foe');
  resetVp(mgr);
  clearControl(mgr);
  mgr.put(['objective_control_state', centralId], 1);
  mgr.scorePrimaryEot11e(1);
  const vl1 = pvp();
  mgr.scorePrimaryEot11e(1);
  const vl2 = pvp() - vl1;
  check('Vital Link escalates: 2nd sweep scores 1 more than the 1st', vl2 === vl1 + 1, `first ${vl1} then ${vl2}`);

  // -- Punishment condemned-left --
  mgr.initializeDispositions11e('purge_the_foe', 'disruption');
  resetVp(mgr);
  gs.state.units.U_COND = {
    id: 'U_COND',
    owner: 2,
    meta: { name: 'Runner', keywords: [], stats: { objective_control: 1 } },
    models: [{ id: 'm1', alive: true, wounds: 1, current_wounds: 1, base_mm: 32, base_type: 'circular', position: { x: gs.state.board.objectives[0].position.x, y: gs.state.board.objectives[0].position.y } }],
  };
  mgr.onTurnStart11e(1);
  check('enemy unit on an objective is auto-condemned', mgr.mm.primary_state_11e['1'].condemned.includes('U_COND'), mgr.mm.primary_state_11e['1'].condemned);
  gs.state.units.U_COND.models[0].alive = false;
  mgr.scorePrimaryEot11e(1);
  check('condemned unit leaving the battlefield scores 5 VP', pvp() >= 5, String(pvp()));
  delete gs.state.units.U_COND;

  // Godot's log of the same run, line for line (every pick, marker, label and VP award)
  assert.deepEqual(comparableLogs(mgr.logs), GODOT_LOGS.test_primary_missions_11e);

  const failed = results.filter((r) => !r.ok);
  assert.deepEqual(failed, [], failed.map((f) => `FAIL: ${f.label} -- ${f.detail}`).join('\n'));
  assert.equal(results.length + NOT_PORTABLE.length, 56, 'every Godot check is ported or listed as not portable');
});
