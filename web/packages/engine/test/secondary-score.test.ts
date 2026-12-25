// Secondary scoring against Godot beyond the ported GDScript tests:
//  1. every recorded game: at each SCORING entry (180 in the 18 committed
//     bundles) Godot's state just before the entry is rebuilt from the recorded
//     diffs (the diff-only replay of replay-batch.test.ts), MissionManager's
//     control map is taken from Godot's state after the entry (ScoringPhase runs
//     check_all_objectives first, ScoringPhase.gd:90-92), and the port scores
//     the way ScoringPhase._on_phase_enter does for AI players
//     (ScoringPhase.gd:105-149): the active player (final_turn on the last turn
//     of round 5), then the opponent. The whole `secondary_missions` dump
//     (Godot's four keys) and players.<p>.vp / .secondary_vp must equal Godot's
//     state after the entry.
//  2. evaluate_mission_progress against a Godot golden (generated 2026-12-22
//     with the GDScript below, run as `godot --headless --path 40k --script
//     <file>`; `description` is UI text and not ported, so it is dropped).
//  3. the Tx forms commit the score-or-hold keys as diffs on the dump.
//
// Golden generator (GDScript; indent with tabs):
//   extends SceneTree
//
//   func _init():
//     create_timer(0.1).timeout.connect(_run)
//
//   func _kill(gs, mgr, unit_id: String, wounds: Array, keywords: Array) -> void:
//     var models = []
//     for i in range(wounds.size()):
//       models.append({"id": "m%d" % i, "alive": false, "wounds": wounds[i], "current_wounds": 0, "base_mm": 32, "base_type": "circular", "position": {"x": 500 + i * 30, "y": 500}})
//     gs.state["units"][unit_id] = {"id": unit_id, "owner": 2, "status": 2, "meta": {"name": unit_id, "keywords": keywords, "points": 100, "stats": {}}, "models": models}
//     mgr.check_and_report_unit_destroyed(unit_id)
//
//   func _run():
//     var mgr = root.get_node("SecondaryMissionManager")
//     var gs = root.get_node("GameState")
//     GameConstants.edition = 11
//     gs.state["meta"]["active_player"] = 1
//     gs.state["meta"]["battle_round"] = 2
//     gs.state["units"] = {}
//     mgr.initialize_for_game()
//     mgr.setup_tactical_deck(1)
//     _kill(gs, mgr, "U_TITAN", [12, 12], ["VEHICLE"])
//     _kill(gs, mgr, "U_CHAR_A", [5], ["CHARACTER"])
//     gs.state["units"]["U_P1"] = {"id": "U_P1", "owner": 1, "status": 2, "flags": {}, "meta": {"name": "U_P1", "keywords": ["INFANTRY"], "stats": {}},
//       "models": [{"id": "m0", "alive": true, "wounds": 1, "base_mm": 32, "base_type": "circular", "position": {"x": 880, "y": 1200}}]}
//     var s = mgr._player_state["1"]
//     var att = mgr._create_active_mission(SecondaryMissionData.get_mission_by_id("a_tempting_target"))
//     att["pending_interaction"] = true
//     s["active"] = [
//       mgr._create_active_mission(SecondaryMissionData.get_mission_by_id("bring_it_down")),
//       mgr._create_active_mission(SecondaryMissionData.get_mission_by_id("assassination")),
//       mgr._create_active_mission(SecondaryMissionData.get_mission_by_id("display_of_might")),
//       att,
//       mgr._create_active_mission(SecondaryMissionData.get_mission_by_id("no_prisoners")),
//     ]
//     print("PROGRESS_T " + JSON.stringify(mgr.evaluate_mission_progress(1)))
//     s["mode"] = "fixed"
//     print("PROGRESS_F " + JSON.stringify(mgr.evaluate_mission_progress(1)))
//     gs.state["meta"]["active_player"] = 2
//     s["mode"] = "tactical"
//     print("PROGRESS_O " + JSON.stringify(mgr.evaluate_mission_progress(1)))
//     quit(0)
import { CARD_CTX, MISSION_CARDS } from './support/mission-cards.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGodotJson } from '../src/state/index.ts';
import { applyStateChanges } from '../src/core/index.ts';
import { createContext, PhaseRegistry } from '../src/core/registry.ts';
import { Tx } from '../src/core/tx.ts';
import { applyStrictOps } from '../src/core/diff.ts';
import { sanitizeForJson } from '../src/state/serializer.ts';
import { Phase } from '../src/state/schema.ts';
import {
  SmmWork,
  checkAndReportUnitDestroyed,
  createActiveMission,
  evaluateMissionProgress,
  getPendingSecondaryScores,
  initializeForGame,
  missionById,
  offerSecondaryScoringChoicesTx,
  resolvePendingSecondaryScoresTx,
  scoreSecondaryMissionsForPlayer,
  scoreSecondaryMissionsForPlayerTx,
  setSecondaryScoreHeldTx,
  setupTacticalDeck,
} from '../src/missions/secondary/index.ts';
import { autoloads } from './support/smm-harness.ts';

type Obj = { [k: string]: any };

const DIR = new URL('./fixtures/replay/', import.meta.url);
const FILES = readdirSync(DIR).filter((f) => f.endsWith('.json.gz')).sort();
const GODOT_KEYS = ['player_state', 'units_destroyed_this_turn', 'objective_control_at_turn_start', 'active_actions'];

/** Canonical JSON (sorted keys) of a sanitized value. */
function canon(v: unknown): string {
  return JSON.stringify(sanitizeForJson(v), (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
}

test('secondary scoring at every recorded SCORING entry reproduces Godot (dump + VP)', () => {
  assert.ok(FILES.length >= 18);
  let entries = 0;
  let scored = 0;
  let finalTurns = 0;
  const cards = new Set<string>();
  for (const file of FILES) {
    const B = parseGodotJson(gunzipSync(readFileSync(new URL(file, DIR))).toString('utf8')) as Obj;
    const s = structuredClone(B.initial_snapshot) as Obj;
    const events = new Map<number, Obj[]>();
    for (const ev of B.phase_events as Obj[]) {
      if (!events.has(ev.after_action_index)) events.set(ev.after_action_index, []);
      events.get(ev.after_action_index)!.push(ev);
    }
    const onEvents = (k: number): void => {
      for (const ev of events.get(k) ?? []) {
        if (ev.phase !== Phase.SCORING) {
          applyStateChanges(s, ev.state_diffs);
          continue;
        }
        const st = structuredClone(s);
        applyStateChanges(s, ev.state_diffs); // s = Godot after the entry
        st.mission_manager.objective_control_state = structuredClone(s.mission_manager.objective_control_state);
        const w = new SmmWork(createContext({ data: { missionCards: MISSION_CARDS }, registry: new PhaseRegistry() }), st, new Tx(st));
        const cur = Number(st.meta.active_player);
        const ftp = [1, 2].includes(Number(st.meta.first_turn_player)) ? Number(st.meta.first_turn_player) : 1;
        const finalTurn = cur !== ftp && Number(st.meta.battle_round) >= 5; // GameState.is_last_turn_of_round + MAX_BATTLE_ROUNDS
        const results = [];
        if (w.d.player_state[String(cur)]?.initialized) {
          results.push(...scoreSecondaryMissionsForPlayer(w, cur, finalTurn));
          const opp = cur === 1 ? 2 : 1;
          if (w.d.player_state[String(opp)]?.initialized) results.push(...scoreSecondaryMissionsForPlayer(w, opp));
        }
        w.commit();
        entries += 1;
        if (results.length > 0) scored += 1;
        if (finalTurn) finalTurns += 1;
        for (const r of results) cards.add(r.mission_id);
        const where = `${file} SCORING entry after action ${k} (round ${st.meta.battle_round}, P${cur})`;
        for (const key of GODOT_KEYS) assert.equal(canon(st.secondary_missions[key]), canon(s.secondary_missions[key]), `${where}: secondary_missions.${key}`);
        for (const p of ['1', '2']) for (const key of ['vp', 'secondary_vp']) assert.equal(st.players[p][key], s.players[p][key], `${where}: players.${p}.${key}`);
      }
    };
    onEvents(-1);
    for (const e of B.actions as Obj[]) {
      applyStateChanges(s, e.action._replay_diffs ?? []);
      applyStateChanges(s, e.unrecorded_diffs);
      onEvents(e.index);
    }
  }
  // what the corpus exercised (2026-12-22: 180 entries, 136 with VP, 18 final turns, 17 cards)
  assert.ok(entries >= 180, `${entries} entries`);
  assert.ok(scored >= 100, `${scored} entries with VP`);
  assert.ok(finalTurns >= 18, `${finalTurns} final turns`);
  assert.ok(cards.size >= 17, [...cards].join(','));
});

const PROGRESS_TACTICAL = [{"best_vp_available":5,"conditions":[{"check":"enemy_models_wounds_10_plus_destroyed_this_turn","met":true,"value":5,"vp":5}],"mission_id":"bring_it_down","mission_name":"Bring it Down","pending_interaction":false,"vp_scored":0},{"best_vp_available":5,"conditions":[{"check":"character_models_destroyed_this_turn","met":true,"value":5,"vp":5}],"mission_id":"assassination","mission_name":"Assassination","pending_interaction":false,"vp_scored":0},{"best_vp_available":5,"conditions":[{"check":"more_units_wholly_in_no_mans_land_than_opponent","met":true,"value":2,"vp":2},{"check":"more_units_wholly_in_no_mans_land_than_opponent","met":true,"value":5,"vp":5}],"mission_id":"display_of_might","mission_name":"Display of Might","pending_interaction":false,"vp_scored":0},{"best_vp_available":0,"conditions":[],"mission_id":"a_tempting_target","mission_name":"A Tempting Target","pending_interaction":true,"vp_scored":0},{"best_vp_available":4,"conditions":[{"check":"enemy_units_destroyed_this_turn","met":true,"value":4,"vp":2}],"mission_id":"no_prisoners","mission_name":"No Prisoners","pending_interaction":false,"vp_scored":0}];
const PROGRESS_FIXED = [{"best_vp_available":8,"conditions":[{"check":"enemy_models_wounds_10_plus_destroyed_this_turn","met":true,"value":8,"vp":4}],"mission_id":"bring_it_down","mission_name":"Bring it Down","pending_interaction":false,"vp_scored":0},{"best_vp_available":4,"conditions":[{"check":"enemy_character_models_destroyed_this_turn","met":true,"value":3,"vp":3},{"check":"enemy_character_models_destroyed_this_turn","met":true,"value":1,"vp":1}],"mission_id":"assassination","mission_name":"Assassination","pending_interaction":false,"vp_scored":0},{"best_vp_available":5,"conditions":[{"check":"more_units_wholly_in_no_mans_land_than_opponent","met":true,"value":2,"vp":2},{"check":"more_units_wholly_in_no_mans_land_than_opponent","met":true,"value":5,"vp":5}],"mission_id":"display_of_might","mission_name":"Display of Might","pending_interaction":false,"vp_scored":0},{"best_vp_available":0,"conditions":[],"mission_id":"a_tempting_target","mission_name":"A Tempting Target","pending_interaction":true,"vp_scored":0},{"best_vp_available":4,"conditions":[{"check":"enemy_units_destroyed_this_turn","met":true,"value":4,"vp":2}],"mission_id":"no_prisoners","mission_name":"No Prisoners","pending_interaction":false,"vp_scored":0}];

test('evaluate_mission_progress matches the Godot golden (tactical, fixed, opponent turn)', () => {
  const { gs, w } = autoloads();
  gs.meta.active_player = 1;
  gs.meta.battle_round = 2;
  gs.units = {};
  initializeForGame(w);
  setupTacticalDeck(w, 1);
  const kill = (id: string, wounds: number[], keywords: string[]): void => {
    gs.units[id] = { id, owner: 2, status: 2, meta: { name: id, keywords, points: 100, stats: {} }, models: wounds.map((wv, i) => ({ id: `m${i}`, alive: false, wounds: wv, current_wounds: 0, base_mm: 32, base_type: 'circular', position: { x: 500 + i * 30, y: 500 } })) };
    checkAndReportUnitDestroyed(w, id);
  };
  kill('U_TITAN', [12, 12], ['VEHICLE']);
  kill('U_CHAR_A', [5], ['CHARACTER']);
  gs.units.U_P1 = { id: 'U_P1', owner: 1, status: 2, flags: {}, meta: { name: 'U_P1', keywords: ['INFANTRY'], stats: {} }, models: [{ id: 'm0', alive: true, wounds: 1, base_mm: 32, base_type: 'circular', position: { x: 880, y: 1200 } }] };
  const s = w.d.player_state['1'];
  const att = createActiveMission(missionById(CARD_CTX, 'a_tempting_target'));
  att.pending_interaction = true;
  s.active = [createActiveMission(missionById(CARD_CTX, 'bring_it_down')), createActiveMission(missionById(CARD_CTX, 'assassination')), createActiveMission(missionById(CARD_CTX, 'display_of_might')), att, createActiveMission(missionById(CARD_CTX, 'no_prisoners'))];
  w.commit();
  assert.equal(canon(evaluateMissionProgress(gs, 1)), canon(PROGRESS_TACTICAL));
  applyStrictOps(gs, [{ op: 'put', segs: ['secondary_missions', 'player_state', '1', 'mode'], value: 'fixed' }]); // Godot's `s["mode"] = ...`, through the applier
  assert.equal(canon(evaluateMissionProgress(gs, 1)), canon(PROGRESS_FIXED));
  gs.meta.active_player = 2;
  applyStrictOps(gs, [{ op: 'put', segs: ['secondary_missions', 'player_state', '1', 'mode'], value: 'tactical' }]); // Godot's `s["mode"] = ...`, through the applier
  assert.equal(canon(evaluateMissionProgress(gs, 1)), canon(PROGRESS_TACTICAL));
});

test('Tx forms: score-or-hold keys ride the dump as diffs; resolve awards VP through players.<p>', () => {
  const { gs, w } = autoloads();
  gs.meta.active_player = 1;
  gs.meta.battle_round = 2;
  initializeForGame(w);
  setupTacticalDeck(w, 1);
  setupTacticalDeck(w, 2);
  w.d.player_state['1'].active = [createActiveMission(missionById(CARD_CTX, 'no_prisoners')), createActiveMission(missionById(CARD_CTX, 'display_of_might'))];
  w.d.units_destroyed_this_turn.push({ unit_id: 'U_ENEMY', owner: 2 });
  w.commit();
  const ctx = createContext({ data: { missionCards: MISSION_CARDS }, registry: new PhaseRegistry() });
  let tx = new Tx(gs);
  const offers = offerSecondaryScoringChoicesTx(ctx, gs, tx, 1);
  assert.deepEqual(offers, [{ mission_id: 'no_prisoners', mission_name: 'No Prisoners', vp: 2 }]);
  assert.deepEqual(tx.allChanges().map((c) => c.path), ['secondary_missions.player_state.1']);
  assert.equal(gs.secondary_missions.player_state['1'].active[0].pending_score_vp, 2);
  assert.equal(gs.secondary_missions.player_state['1'].active[0].score_held, false);
  assert.equal(gs.players['1'].vp, 0);
  tx = new Tx(gs);
  assert.deepEqual(setSecondaryScoreHeldTx(ctx, gs, tx, 1, 'no_prisoners', true), { success: true, mission_name: 'No Prisoners', vp: 2, held: true });
  assert.deepEqual(getPendingSecondaryScores(gs, 1), [{ mission_id: 'no_prisoners', mission_name: 'No Prisoners', vp: 2, held: true }]);
  setSecondaryScoreHeldTx(ctx, gs, tx, 1, 'no_prisoners', false);
  tx = new Tx(gs);
  assert.deepEqual(resolvePendingSecondaryScoresTx(ctx, gs, tx, 1), [{ mission_id: 'no_prisoners', mission_name: 'No Prisoners', vp_earned: 2 }]);
  assert.deepEqual(tx.allChanges().map((c) => c.path), ['players.1.vp', 'players.1.secondary_vp', 'secondary_missions.player_state.1']);
  assert.equal(gs.players['1'].vp, 2);
  assert.deepEqual(gs.secondary_missions.player_state['1'].active.map((m: Obj) => m.id), ['display_of_might']);
  assert.ok(!('pending_score_vp' in gs.secondary_missions.player_state['1'].active[0]));
  assert.deepEqual(gs.secondary_missions.player_state['1'].discard, ['no_prisoners']);
  assert.deepEqual(tx.events.map((e) => e.type), ['victory_points_scored', 'secondary_mission']);
  tx = new Tx(gs);
  assert.deepEqual(scoreSecondaryMissionsForPlayerTx(ctx, gs, tx, 1), []);
  assert.deepEqual(tx.allChanges(), []);
});
