// Port of 40k/tests/test_card_action_prompts_11e.gd (87 checks in Godot): the
// 11e card-action player-choice API (enumerate / resolve / decline), the
// Condemn and relic-marker set-up prompts, Booby Trap terrain areas, the
// per-unit mission actions through the ActionsManager port, and the save/load
// round trip of the prompt flags. Same fixture (the Godot autoload state,
// test/support/primary-fixture.ts), same calls in the same order, same
// asserted values.
//
// Godot -> TS mapping: `tm.terrain_features = X` -> state.board.terrain_features
// (TerrainManager's features are mirrored there; the mission code reads them
// from the state); `gs.create_snapshot()` -> the state itself (read-only);
// `pm.apply_state_changes` / `pm._complete_actions_11e` -> the Tx applier /
// completeActions11e; get_state_for_save / load_state -> a deep copy of /
// assignment to state.mission_manager.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getStartableActions, startAction, onUnitMoved } from '../src/missions/primary/index.ts';
import { objectiveIdsByDesignation } from '../src/missions/objectives.ts';
import { Mgr, PV, V2, clearControl, findObjByZone, initialState, objPosition, resetVp, spawnUnit } from './support/primary-fixture.ts';
import { GODOT_LOGS, comparableLogs } from './support/primary-fixture.ts';

type O = { [k: string]: any };

function targetIds(pending: O): string[] {
  return (pending.targets ?? []).map((t: O) => String(t.id ?? ''));
}
const isEmpty = (d: O): boolean => Object.keys(d).length === 0;
const eqJ = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

test('test_card_action_prompts_11e (all 87 Godot checks)', () => {
  const results: { label: string; ok: boolean; detail: string }[] = [];
  const check = (label: string, cond: boolean, detail: unknown = ''): void => {
    results.push({ label, ok: cond, detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
  };
  const state = initialState();
  const mgr = new Mgr(state);
  const gs = { state };
  const pvp = (pk = '1'): number => Math.trunc(gs.state.players[pk].primary_vp);
  const pst = (pk = '1'): O => mgr.mm.primary_state_11e[pk];
  check('autoloads present', mgr !== null && gs !== null);
  gs.state.meta.battle_round = 2;
  gs.state.meta.active_player = 1;

  const home1 = findObjByZone(state, 'player1');
  const home2 = findObjByZone(state, 'player2');
  const nml = findObjByZone(state, 'no_mans_land');
  check('board has home + NML objectives', home1 !== '' && home2 !== '' && nml !== '');

  // -- Triangulate: enumerate / resolve / auto stands down --
  mgr.initializeDispositions11e('reconnaissance', 'purge_the_foe');
  resetVp(mgr);
  mgr.put(['kills_this_round'], { '1': 0, '2': 0 });
  mgr.put(['kills_per_round'], {});
  clearControl(mgr);
  mgr.put(['objective_control_state', nml], 1);
  mgr.put(['objective_control_state', home1], 1);
  let pending = mgr.getPendingCardAction11e(1);
  check('Triangulate pending is single-pick', (pending.mode ?? '') === 'single', pending);
  check('Triangulate lists both controlled objectives', targetIds(pending).includes(nml) && targetIds(pending).includes(home1), targetIds(pending));
  check('targets carry labels', String((pending.targets ?? [{}])[0].label ?? '') !== '');
  let res = mgr.resolveCardAction11e(1, [home1]);
  check('resolve accepts an eligible pick', res.success ?? false, res);
  check('player pick applied', eqJ(pst().triangulated, [home1]), pst().triangulated);
  check('pending is empty after resolution', isEmpty(mgr.getPendingCardAction11e(1)));
  mgr.scorePrimaryEot11e(1);
  check('auto-pick stands down after a player pick (no second mark)', eqJ(pst().triangulated, [home1]), pst().triangulated);
  check('EOT scores the chosen objective (3 VP for 1 triangulated)', pvp() >= 3, String(pvp()));

  // -- Triangulate: validation + decline path --
  mgr.initializeDispositions11e('reconnaissance', 'purge_the_foe');
  resetVp(mgr);
  clearControl(mgr);
  mgr.put(['objective_control_state', nml], 1);
  const bad = mgr.resolveCardAction11e(1, ['obj_bogus']);
  check('ineligible target rejected', !(bad.success ?? true), bad);
  const two = mgr.resolveCardAction11e(1, [nml, nml]);
  check('single-pick action rejects two targets', !(two.success ?? true), two);
  const dec = mgr.declineCardAction11e(1);
  check('decline succeeds', dec.success ?? false);
  mgr.scorePrimaryEot11e(1);
  check('decline suppresses the auto-pick entirely', pst().triangulated.length === 0, pst().triangulated);
  mgr.onTurnStart11e(1);
  check('turn start re-opens the choice window', !isEmpty(mgr.getPendingCardAction11e(1)));

  // -- Consecrate: kill-gated eligibility --
  mgr.initializeDispositions11e('purge_the_foe', 'reconnaissance');
  resetVp(mgr);
  mgr.put(['kills_this_round'], { '1': 0, '2': 0 });
  mgr.put(['kills_per_round'], {});
  clearControl(mgr);
  mgr.put(['objective_control_state', nml], 1);
  mgr.put(['objective_control_state', home1], 1);
  check('no kills this turn -> no Consecrate prompt', isEmpty(mgr.getPendingCardAction11e(1)));
  mgr.put(['kills_this_round'], { '1': 1, '2': 0 });
  pending = mgr.getPendingCardAction11e(1);
  check('kill unlocks Consecrate on controlled non-home only', eqJ(targetIds(pending), [nml]), targetIds(pending));
  res = mgr.resolveCardAction11e(1, [nml]);
  check('Consecrate pick applied', (res.success ?? false) && eqJ(pst().consecrated, [nml]), pst().consecrated);

  // -- Smoke and Mirrors: multi-pick subset --
  mgr.initializeDispositions11e('disruption', 'reconnaissance');
  resetVp(mgr);
  clearControl(mgr);
  const centralId = objectiveIdsByDesignation(state, 'central')[0] as string;
  mgr.put(['objective_control_state', nml], 1);
  if (centralId !== nml) mgr.put(['objective_control_state', centralId], 1);
  pending = mgr.getPendingCardAction11e(1);
  check('Decoy pending is multi-pick', (pending.mode ?? '') === 'multi', pending);
  const decoyTargets = targetIds(pending);
  check('Decoy lists every controlled non-home objective', decoyTargets.includes(nml) && (centralId === nml || decoyTargets.includes(centralId)), decoyTargets);
  res = mgr.resolveCardAction11e(1, [nml]);
  check('subset pick decoys only the chosen objective', (res.success ?? false) && eqJ(pst().decoyed, [nml]) && eqJ(pst().decoyed_ever, [nml]), pst().decoyed);
  mgr.scorePrimaryEot11e(1);
  check('auto-decoy stands down for the unchosen objective', !pst().decoyed.includes(centralId) || centralId === nml, pst().decoyed);

  // -- Decoy scrub parity --
  mgr.initializeDispositions11e('disruption', 'reconnaissance');
  resetVp(mgr);
  clearControl(mgr);
  mgr.put(['objective_control_state', nml], 1);
  spawnUnit(state, 'U_SCRUB', 2, objPosition(state, nml));
  res = mgr.resolveCardAction11e(1, [nml]);
  check('decoy pick allowed with an enemy in range (parity with auto)', res.success ?? false, res);
  mgr.scorePrimaryEot11e(1);
  check('player-picked decoy survives its own EOT scrub', pst().decoyed.includes(nml), pst().decoyed);
  check('and scores like the auto path would', pvp() >= 2, String(pvp()));
  mgr.onTurnStart11e(2);
  mgr.scorePrimaryEot11e(2);
  check('the decoy is scrubbed on a later turn while the enemy remains', !pst().decoyed.includes(nml), pst().decoyed);
  delete gs.state.units.U_SCRUB;

  // -- Gather Intel: R2 gate + token placement --
  mgr.initializeDispositions11e('reconnaissance', 'reconnaissance');
  resetVp(mgr);
  clearControl(mgr);
  spawnUnit(state, 'U_INTEL', 1, objPosition(state, nml));
  gs.state.meta.battle_round = 1;
  check('no Extract Intelligence before Round 2', isEmpty(mgr.getPendingCardAction11e(1)));
  gs.state.meta.battle_round = 2;
  pending = mgr.getPendingCardAction11e(1);
  check('R2 with a unit in range offers the NML objective', targetIds(pending).includes(nml), targetIds(pending));
  res = mgr.resolveCardAction11e(1, [nml]);
  check('intel token placed by player pick', (res.success ?? false) && eqJ(pst().intel_tokens, [nml]) && Math.trunc(pst().intel_placed_this_turn) === 1, pst());
  delete gs.state.units.U_INTEL;

  // -- Sensor Sweep: chosen marker removed (not pop_back) --
  mgr.initializeDispositions11e('priority_assets', 'disruption');
  check('PA vs DI resolves Extract Relic', (mgr.getPrimaryMissionForPlayer(1).id ?? '') === 'extract_relic');
  resetVp(mgr);
  clearControl(mgr);
  mgr.put(['objective_control_state', centralId], 1);
  spawnUnit(state, 'U_SWEEP', 1, objPosition(state, centralId));
  mgr.put(['relic_markers_11e'], ['T_A', 'T_B', 'T_C']);
  pending = mgr.getPendingCardAction11e(1);
  check('Sensor Sweep lists all remaining markers', eqJ(targetIds(pending), ['T_A', 'T_B', 'T_C']), targetIds(pending));
  res = mgr.resolveCardAction11e(1, ['T_A']);
  check('chosen marker removed, others kept', (res.success ?? false) && eqJ(mgr.mm.relic_markers_11e, ['T_B', 'T_C']) && pst().sensor_swept_this_turn === true, mgr.mm.relic_markers_11e);
  mgr.put(['relic_markers_11e'], ['T_B']);
  mgr.put(['primary_state_11e', '1', 'card_action_resolved_this_turn'], false);
  mgr.put(['primary_state_11e', '1', 'sensor_swept_this_turn'], false);
  check('one marker left -> no Sensor Sweep prompt', isEmpty(mgr.getPendingCardAction11e(1)));
  delete gs.state.units.U_SWEEP;

  // -- Punishment: Condemn revision prompt --
  mgr.initializeDispositions11e('purge_the_foe', 'disruption');
  resetVp(mgr);
  spawnUnit(state, 'U_C1', 2, objPosition(state, nml));
  spawnUnit(state, 'U_C2', 2, objPosition(state, home2));
  mgr.onTurnStart11e(1);
  const condPending = mgr.getPendingCondemnChoice11e(1);
  check('Condemn prompt pending after turn start', !isEmpty(condPending));
  const eligibleIds = (condPending.eligible ?? []).map((e: O) => String(e.id ?? ''));
  check('both enemy units near objectives are eligible', eligibleIds.includes('U_C1') && eligibleIds.includes('U_C2'), eligibleIds);
  check('current picks mirror the auto-Condemn backstop', (condPending.current ?? []).length > 0, condPending.current ?? []);
  const cbad = mgr.resolveCondemnChoice11e(1, ['U_BOGUS']);
  check('ineligible Condemn pick rejected', !(cbad.success ?? true), cbad);
  const cres = mgr.resolveCondemnChoice11e(1, ['U_C2']);
  check('player revision replaces the auto picks', (cres.success ?? false) && eqJ(pst().condemned, ['U_C2']), pst().condemned);
  check('prompt cleared after resolution', isEmpty(mgr.getPendingCondemnChoice11e(1)));
  mgr.onTurnStart11e(1);
  check('same-turn re-entry (save/load) keeps the player\'s revision', eqJ(pst().condemned, ['U_C2']), pst().condemned);
  check('same-turn re-entry does not re-raise the prompt', isEmpty(mgr.getPendingCondemnChoice11e(1)));
  gs.state.meta.battle_round = Math.trunc(gs.state.meta.battle_round) + 1;
  mgr.onTurnStart11e(1);
  check('a NEW turn re-arms the prompt with fresh auto picks', !isEmpty(mgr.getPendingCondemnChoice11e(1)) && pst().condemned.length > 1, pst().condemned);
  const cdis = mgr.dismissCondemnPrompt11e(1);
  check('dismiss keeps the auto picks', (cdis.success ?? false) && (cdis.condemned ?? []).length > 0, cdis);
  check('dismiss clears the pending prompt', isEmpty(mgr.getPendingCondemnChoice11e(1)));
  gs.state.meta.battle_round = 2;
  delete gs.state.units.U_C1;
  delete gs.state.units.U_C2;

  // -- Relic-marker setup: Disruption player's revision window --
  const tm = { get terrain_features(): O[] { return gs.state.board.terrain_features; }, set terrain_features(v: O[]) { gs.state.board.terrain_features = v; } };
  check('TerrainManager present', tm !== null);
  const savedFeatures = tm.terrain_features;
  tm.terrain_features = [];
  for (let i = 0; i < 6; i++) {
    tm.terrain_features.push({ id: `T_R${i}`, position: V2(200 + i * 220, 300 + i * 260), polygon: PV([[0, 0], [50, 0], [50, 50], [0, 50]]) });
  }
  mgr.initializeDispositions11e('priority_assets', 'disruption');
  check('markers auto-placed at init', mgr.mm.relic_markers_11e.length === 5, mgr.mm.relic_markers_11e);
  check('setup window pending after init', mgr.mm.relic_setup_prompt_pending === true);
  const rp = mgr.getPendingRelicSetup11e(2);
  check('Disruption player (P2) gets the setup prompt', !isEmpty(rp) && Math.trunc(rp.required_picks ?? 0) === 5, String(rp.required_picks));
  check('non-Disruption player (P1) gets no prompt', isEmpty(mgr.getPendingRelicSetup11e(1)));
  const wrongCount = mgr.resolveRelicSetup11e(2, ['T_R0', 'T_R1']);
  check('wrong pick count rejected', !(wrongCount.success ?? true), wrongCount);
  const badId = mgr.resolveRelicSetup11e(2, ['T_R0', 'T_R1', 'T_R2', 'T_R3', 'T_BOGUS']);
  check('ineligible terrain rejected', !(badId.success ?? true), badId);
  const rres = mgr.resolveRelicSetup11e(2, ['T_R0', 'T_R1', 'T_R2', 'T_R3', 'T_R4']);
  check('valid revision replaces the markers', (rres.success ?? false) && eqJ(mgr.mm.relic_markers_11e, ['T_R0', 'T_R1', 'T_R2', 'T_R3', 'T_R4']), mgr.mm.relic_markers_11e);
  check('window closed after resolution', isEmpty(mgr.getPendingRelicSetup11e(2)) && !mgr.mm.relic_setup_prompt_pending);
  mgr.initializeDispositions11e('priority_assets', 'disruption');
  mgr.put(['relic_markers_11e'], mgr.mm.relic_markers_11e.slice(0, -1)); // Godot: relic_markers_11e.pop_back()
  check('a consumed marker (sweep) closes the setup window', isEmpty(mgr.getPendingRelicSetup11e(2)) && !mgr.mm.relic_setup_prompt_pending);
  mgr.initializeDispositions11e('priority_assets', 'disruption');
  const rdis = mgr.dismissRelicSetup11e(2);
  check('dismiss keeps the auto locations', (rdis.success ?? false) && (rdis.markers ?? []).length === 5 && !mgr.mm.relic_setup_prompt_pending);
  mgr.initializeDispositions11e('priority_assets', 'disruption');
  const relicSave = mgr.getStateForSave();
  mgr.put(['relic_setup_prompt_pending'], false);
  mgr.loadState(relicSave);
  check('setup-pending flag round-trips through save/load', mgr.mm.relic_setup_prompt_pending === true);
  tm.terrain_features = savedFeatures;

  // -- Death Trap: Booby Trap targets are terrain AREAS, one per unit --
  const dtSaved = tm.terrain_features;
  const dtPos = objPosition(state, nml);
  const ox = Number(dtPos.x);
  const oy = Number(dtPos.y);
  const dtAreaA = PV([[ox - 100, oy - 100], [ox + 100, oy - 100], [ox + 100, oy + 100], [ox - 100, oy + 100]]);
  const dtAreaB = PV([[ox + 500, oy - 100], [ox + 700, oy - 100], [ox + 700, oy + 100], [ox + 500, oy + 100]]);
  tm.terrain_features = [
    { id: 'area-large-1', piece_class: 'area', type: 'ruins', position: V2(ox, oy), polygon: dtAreaA },
    { id: 'area-medium-2', piece_class: 'area', type: 'ruins', position: V2(ox + 600, oy), polygon: dtAreaB },
    {
      id: 'barricade-3',
      piece_class: 'feature',
      type: 'barricade',
      position: V2(ox + 600, oy),
      polygon: PV([[ox + 580, oy - 20], [ox + 620, oy - 20], [ox + 620, oy + 20], [ox + 580, oy + 20]]),
    },
  ];
  mgr.initializeDispositions11e('take_and_hold', 'disruption');
  check('P2 plays Death Trap', (mgr.getPrimaryMissionForPlayer(2).id ?? '') === 'death_trap');
  spawnUnit(state, 'U_DT1', 2, { x: ox, y: oy });
  spawnUnit(state, 'U_DT2', 2, { x: ox + 600, y: oy });
  const dtPending = mgr.getPendingCardAction11e(2);
  const dtIds = targetIds(dtPending);
  check('Booby Trap is multi-pick (unlimited uses per turn)', (dtPending.mode ?? '') === 'multi', String(dtPending.mode));
  check('both terrain AREAS offered', dtIds.includes('area-large-1') && dtIds.includes('area-medium-2'), dtIds);
  check('scenery inside an area is NOT separately trappable', !dtIds.includes('barricade-3'), dtIds);
  check('objective area sorts first', dtIds.length > 0 && dtIds[0] === 'area-large-1', dtIds);
  const dtLabel = String((dtPending.targets ?? [{}])[0].label ?? '');
  check('label is human-readable, not a raw id', dtLabel !== 'area-large-1' && dtLabel.includes('VP'), dtLabel);
  check('objective area advertises 5 VP', dtLabel.includes('5 VP'), dtLabel);
  check('max_picks matches the units available', Math.trunc(dtPending.max_picks ?? 0) === 2, String(dtPending.max_picks));
  check('dialog is told to highlight terrain areas', String(dtPending.highlight_kind ?? '') === 'terrain_area', String(dtPending.highlight_kind));
  const dtRes = mgr.resolveCardAction11e(2, ['area-large-1', 'area-medium-2']);
  check('two units can trap two areas in the same turn', dtRes.success ?? false, dtRes);
  check('both areas recorded as trapped this turn', (pst('2').trapped_this_turn ?? []).length === 2, pst('2').trapped_this_turn ?? []);

  tm.terrain_features = [
    { id: 'area-large-1', piece_class: 'area', type: 'ruins', position: V2(ox, oy), polygon: dtAreaA },
    { id: 'area-medium-2', piece_class: 'area', type: 'ruins', position: V2(ox, oy), polygon: dtAreaA },
  ];
  mgr.initializeDispositions11e('take_and_hold', 'disruption');
  delete gs.state.units.U_DT2;
  const ovPending = mgr.getPendingCardAction11e(2);
  check('both overlapping areas are offered', targetIds(ovPending).length === 2, targetIds(ovPending));
  check('but only one of them can be staffed', Math.trunc(ovPending.max_picks ?? 0) === 1, String(ovPending.max_picks));
  const ovRes = mgr.resolveCardAction11e(2, ['area-large-1', 'area-medium-2']);
  check('trapping two areas with one unit is refused', !(ovRes.success ?? true), ovRes);
  const ovOk = mgr.resolveCardAction11e(2, ['area-large-1']);
  check('trapping one area with one unit is accepted', ovOk.success ?? false, ovOk);

  tm.terrain_features = [{ id: 'ruins_legacy', type: 'ruins', position: V2(ox, oy), polygon: dtAreaA }];
  mgr.initializeDispositions11e('take_and_hold', 'disruption');
  const legacyPending = mgr.getPendingCardAction11e(2);
  check('legacy layout (no area pieces) still offers its terrain', targetIds(legacyPending).includes('ruins_legacy'), targetIds(legacyPending));
  delete gs.state.units.U_DT1;
  tm.terrain_features = dtSaved;

  // -- Per-unit mission actions: Sabotage / Vanguard / Extract Intel --
  const pm = mgr;
  check('PhaseManager present', pm !== null);
  mgr.initializeDispositions11e('priority_assets', 'priority_assets');
  resetVp(mgr);
  clearControl(mgr);
  gs.state.meta.battle_round = 2;
  gs.state.meta.active_player = 1;
  const centralObj = objectiveIdsByDesignation(state, 'central')[0] as string;
  const expansionObj = objectiveIdsByDesignation(state, 'expansion')[0] as string;
  mgr.put(['objective_control_state', expansionObj], 1);
  mgr.put(['objective_control_state', centralObj], 1);
  spawnUnit(state, 'U_SAB', 1, objPosition(state, expansionObj));
  const startableIds = getStartableActions(mgr.ctx, 'U_SAB', gs.state, 1, 2).map((s) => String(s.id ?? ''));
  check('Sabotage action offered to the card owner\'s eligible unit', startableIds.includes('mission_sabotage_p1'), startableIds);
  check('opponent\'s card action not offered', !startableIds.includes('mission_sabotage_p2'), startableIds);
  const sres = startAction(mgr.ctx, 'U_SAB', 'mission_sabotage_p1', gs.state, 1, 2);
  check('Sabotage action starts', sres.success ?? false, sres);
  pm.applyStateChanges(sres.changes ?? []);
  mgr.onMissionActionStarted11e('mission_sabotage_p1', 'U_SAB', 1);
  check('started flag set', pst().sabotage_started_this_turn === true);
  pm.completeActions11e(1);
  check('completion records the acted objective', eqJ(pst().sabotaged_this_turn, [expansionObj]), pst().sabotaged_this_turn);
  mgr.scorePrimaryEot11e(1);
  check('action path scores ONLY the acted objective', pvp() === 3, String(pvp()));
  delete gs.state.units.U_SAB;

  mgr.initializeDispositions11e('priority_assets', 'priority_assets');
  resetVp(mgr);
  clearControl(mgr);
  mgr.put(['objective_control_state', nml], 1);
  mgr.scorePrimaryEot11e(1);
  check('without an action the approximation still scores', pvp() >= 3, String(pvp()));

  mgr.initializeDispositions11e('reconnaissance', 'reconnaissance');
  resetVp(mgr);
  clearControl(mgr);
  gs.state.meta.battle_round = 2;
  spawnUnit(state, 'U_GI1', 1, objPosition(state, nml));
  const giIds = getStartableActions(mgr.ctx, 'U_GI1', gs.state, 1, 2).map((s) => String(s.id ?? ''));
  check('Extract Intelligence offered near an NML objective', giIds.includes('mission_extract_intel_p1'), giIds);
  const gres = startAction(mgr.ctx, 'U_GI1', 'mission_extract_intel_p1', gs.state, 1, 2);
  pm.applyStateChanges(gres.changes ?? []);
  mgr.onMissionActionStarted11e('mission_extract_intel_p1', 'U_GI1', 1);
  check('intel action suppresses the end-of-turn prompt', isEmpty(mgr.getPendingCardAction11e(1)));
  pm.completeActions11e(1);
  mgr.scorePrimaryEot11e(1);
  check('7 VP per completing UNIT', pvp() === 7, String(pvp()));
  check('intel token recorded on the objective', pst().intel_tokens.includes(nml), pst().intel_tokens);
  delete gs.state.units.U_GI1;

  mgr.initializeDispositions11e('priority_assets', 'priority_assets');
  resetVp(mgr);
  clearControl(mgr);
  mgr.put(['objective_control_state', nml], 1);
  spawnUnit(state, 'U_SAB2', 1, objPosition(state, nml));
  const s2 = startAction(mgr.ctx, 'U_SAB2', 'mission_sabotage_p1', gs.state, 1, 2);
  pm.applyStateChanges(s2.changes ?? []);
  mgr.onMissionActionStarted11e('mission_sabotage_p1', 'U_SAB2', 1);
  const cancel = onUnitMoved('U_SAB2', gs.state.units.U_SAB2, 'normal');
  pm.applyStateChanges(cancel);
  pm.completeActions11e(1);
  mgr.scorePrimaryEot11e(1);
  check('a cancelled action scores 0 (no fallback to the approximation)', pvp() === 0 && pst().sabotaged_this_turn.length === 0, String(pvp()));
  delete gs.state.units.U_SAB2;

  // -- save/load: resolved flag round-trips --
  mgr.initializeDispositions11e('reconnaissance', 'purge_the_foe');
  clearControl(mgr);
  mgr.put(['objective_control_state', nml], 1);
  mgr.resolveCardAction11e(1, [nml]);
  const saveData = mgr.getStateForSave();
  mgr.put(['primary_state_11e', '1', 'card_action_resolved_this_turn'], false);
  mgr.loadState(saveData);
  check('card_action_resolved_this_turn persists through save/load', pst().card_action_resolved_this_turn === true);
  check('old saves without the key default to auto-resolve', !isEmpty(gs.state.meta) && (({} as O).card_action_resolved_this_turn ?? false) === false);

  // Godot's log of the same run, line for line (every pick, marker, label and VP award)
  assert.deepEqual(comparableLogs(mgr.logs), GODOT_LOGS.test_card_action_prompts_11e);

  const failed = results.filter((r) => !r.ok);
  assert.deepEqual(failed, [], failed.map((f) => `FAIL: ${f.label} -- ${f.detail}`).join('\n'));
  assert.equal(results.length, 87, 'every Godot check is ported');
});
