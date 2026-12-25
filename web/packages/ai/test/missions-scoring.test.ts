// Unit tests for the scoring-phase decider (src/phases/scoring.ts =
// AIDecisionMaker._decide_scoring) and the mission awareness / achievability
// port (src/eval/missions.ts), on a real recorded game state: the final
// snapshot of cf_g01 (Custodes vs Orks, round 5, both seats on the
// Disruption mirror card "Outmanoeuvre", P1 holding Behind Enemy Lines, P2
// holding Plunder / Outflank / Assassination). The hand-checked values below
// follow the GDScript (AIDecisionMaker.gd:23140-24086) line by line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, type EngineContext, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { createAiContext, type AiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { enginePorts } from '../src/ports/engine.ts';
import {
  buildPrimaryAwareness,
  buildSecondaryAwareness,
  evaluateEndTurnRedeploy,
  evaluateMissionAchievability,
} from '../src/eval/missions.ts';
import { decideScoring, scoringPlugin } from '../src/phases/scoring.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';
import { engineDataTables } from './support/engine-data.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = { [k: string]: any };

const FILE = 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';
const BUNDLE = readBundle(FILE);
const SOURCE = fromBundle(BUNDLE, FILE);
const DATA = loadAiData();
const LOADOUT = nodeLoadoutContext();

interface Fixture { c: AiContext; state: State; logs: string[]; snapshot: () => Obj }

/** A fresh AiContext over a private copy of the final snapshot (the way test/support/window-oracle.ts builds one). */
function fixture(edit: (s: Obj) => void = () => {}): Fixture {
  const engine: EngineContext = engineContextFor(SOURCE, { data: engineDataTables() as never });
  const state = cloneValue(BUNDLE.final_snapshot) as State;
  edit(state as Obj);
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  const logs: string[] = [];
  const c = createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine, state, log: (m) => logs.push(m), ports: enginePorts(engine, state, LOADOUT) });
  return { c, state, logs, snapshot: () => cloneValue(state) as Obj };
}

const activeOf = (s: Obj, p: number): Obj[] => s.secondary_missions.player_state[String(p)].active;

const ALL_MISSION_IDS = [
  'behind_enemy_lines', 'engage_on_all_fronts', 'area_denial', 'display_of_might', 'storm_hostile_objective',
  'defend_stronghold', 'secure_no_mans_land', 'a_tempting_target', 'extend_battle_lines', 'assassination',
  'bring_it_down', 'cull_the_horde', 'marked_for_death', 'no_prisoners', 'overwhelming_force', 'establish_locus',
  'cleanse', 'deploy_teleport_homer', 'a_grievous_blow', 'forward_position', 'burden_of_trust', 'centre_ground',
  'beacon', 'outflank', 'plunder', 'some_unknown_card',
];

// ---------------------------------------------------------------- achievability

test('evaluateMissionAchievability is in [0, 1] for every active mission and every known card id', () => {
  const { c, snapshot } = fixture();
  const snap = snapshot();
  for (const p of [1, 2]) {
    const active = activeOf(snap, p);
    assert.ok(active.length > 0, `P${p} has active secondaries in the fixture`);
    for (const m of active) {
      const v = evaluateMissionAchievability(c, snap, m, p, 5);
      assert.ok(v >= 0 && v <= 1, `P${p} ${m.id}: ${v}`);
    }
    for (const id of ALL_MISSION_IDS) {
      for (const round of [1, 3, 5]) {
        const v = evaluateMissionAchievability(c, snap, { id, scoring: { when: 'end_of_your_turn' } }, p, round);
        assert.ok(v >= 0 && v <= 1, `P${p} ${id} R${round}: ${v}`);
      }
    }
  }
});

test('assessors: hand-checked values against the GDScript logic', () => {
  const { c, snapshot } = fixture();
  const s = snapshot();
  const ach = (id: string, p: number, extra: Obj = {}) => evaluateMissionAchievability(c, s, { id, scoring: { when: 'end_of_your_turn' }, ...extra }, p, 5);
  // _assess_bring_it_down (P1 vs Orks): alive VEHICLE/MONSTER units are Deffkoptas A
  // (6 alive x W4 = 24) and the Stompa (1 x W30 = 30); Wazdakka and Deffkoptas B are
  // dead. easiest_wounds = 24 >= 14 -> 0.10.
  assert.equal(ach('bring_it_down', 1), 0.10);
  // _assess_assassination (P2 vs Custodes): three alive Blade Champions carry CHARACTER -> 0.6.
  assert.equal(ach('assassination', 2), 0.6);
  // _assess_secure_nml (P2): 2 NML objectives; alive P2 units' OC = Wartrike 3 + Deffkoptas 2
  // + Stompa 12 + Warbikers A 2 + Warbikers B 2 = 21 >= 10 -> 0.70.
  assert.equal(ach('secure_no_mans_land', 2), 0.70);
  // _assess_display_of_might: P1 has 9 alive units, P2 5, no unit with 10+ alive models.
  // P1: advantage 4 >= 3 and 9 small units -> 0.60; P2: outnumbered -> 0.25.
  assert.equal(ach('display_of_might', 1), 0.60);
  assert.equal(ach('display_of_might', 2), 0.25);
  // _assess_cull_the_horde (P1): no Ork INFANTRY unit started with 13+ models (Gretchin are 11) -> 0.0.
  assert.equal(ach('cull_the_horde', 1), 0.0);
  // _assess_behind_enemy_lines (P1, enemy zone centre (32", 48")): no P1 unit within 12",
  // Custodian Guard A / D / E are 19-21" away (>= 2 in the 12-24" band) -> 0.25.
  assert.equal(ach('behind_enemy_lines', 1), 0.25);
  // _assess_tempting_target: no target chosen -> 0.3; obj_home_1 is controlled by P1 in
  // mission_manager.objective_control_state -> 0.8 for P1, 0.3 for P2.
  assert.equal(ach('a_tempting_target', 1), 0.3);
  assert.equal(ach('a_tempting_target', 1, { mission_data: { tempting_target_id: 'obj_home_1' } }), 0.8);
  assert.equal(ach('a_tempting_target', 2, { mission_data: { tempting_target_id: 'obj_home_1' } }), 0.3);
  // _assess_marked_for_death: nothing assigned -> 0.15; a dead alpha target and no gamma -> 0.0.
  assert.equal(ach('marked_for_death', 1), 0.15);
  assert.equal(ach('marked_for_death', 1, { mission_data: { alpha_targets: ['U_MEK_A'] } }), 0.0);
  // Unknown ids keep 0.5; pending interactions keep 0.5.
  assert.equal(ach('some_unknown_card', 1), 0.5);
  assert.equal(ach('bring_it_down', 1, { pending_interaction: true }), 0.5);
});

test('while_active cards: the status >= 3 kill test and the below-half-strength keep (T18-1 / T19-4)', () => {
  const { c, snapshot, logs } = fixture();
  const s = snapshot();
  const wa = { id: 'no_prisoners', scoring: { when: 'while_active' } };
  // Early rounds always 0.75.
  assert.equal(evaluateMissionAchievability(c, s, wa, 1, 2), 0.75);
  // Every unit in the snapshot has status 2 (DEPLOYED), so Godot's `status >= 3`
  // "destroyed" test counts none. P2's view: Custodian Guard A has 1 of 5 models
  // alive (1 * 2 < 5) -> below half -> 0.40 with the keep log.
  assert.equal(evaluateMissionAchievability(c, s, wa, 2, 5), 0.40);
  assert.ok(logs.some((l) => l.includes('[WHILE-ACTIVE] no_prisoners — 0 kills but')));
  // P1's view: no living Ork unit is below half strength -> 0.15.
  assert.equal(evaluateMissionAchievability(c, s, wa, 1, 5), 0.15);
  assert.ok(logs.some((l) => l === 'AIDecisionMaker: [WHILE-ACTIVE] no_prisoners achievability reduced — 0 enemy units destroyed by R5'));
});

// ---------------------------------------------------------------- awareness

test('buildPrimaryAwareness reads the 11e card from mission_manager and returns the documented keys', () => {
  const { c, snapshot } = fixture();
  const aw = buildPrimaryAwareness(c, snapshot(), 1);
  assert.deepEqual(Object.keys(aw), ['card_name', 'objective_pressure', 'enemy_home_bonus', 'central_bonus',
    'hold_home_required', 'kill_pressure', 'quarters', 'active_rules', 'vp_rules']);
  assert.equal(aw.card_name, 'Outmanoeuvre');
  // Round 5: hold_enemy_home (rounds default [1,5]) and per_objective rounds [4,5] are live;
  // the [1,1] and [2,3] rules are not (the command one would need round 6 in [2,3]).
  assert.equal(aw.active_rules, 2);
  assert.equal(aw.objective_pressure, 6.0); // maxf(2.0, 6)
  assert.equal(aw.enemy_home_bonus, 15.0); // maxf(4.0, 10 * 1.5)
  assert.equal(aw.central_bonus, 0.0);
  assert.equal((aw.vp_rules as Obj[]).length, 2);
  assert.deepEqual(c.mem.caches.thinkingSteps, ["Primary 'Outmanoeuvre' this round: hold ENEMY HOME (10.0 VP, eot); per_objective (6.0 VP, eot)"]);
});

test('buildPrimaryAwareness: EOG-TIMING holds an end-of-battle rule back before the last round and logs the term change', () => {
  const { c, snapshot, logs } = fixture((s) => {
    s.meta.battle_round = 2;
    s.mission_manager.player_primary_missions['1'].rules.push({ type: 'hold_more', vp: 5, when: 'eog' });
  });
  c.mem.config.configOverrides.set('FIX_EOG_TIMING', 1.0);
  const aw = buildPrimaryAwareness(c, snapshot(), 1);
  assert.deepEqual(aw.eog_withheld, [{ type: 'hold_more', vp: 5, when: 'eog' }]);
  // Round 2 live: hold_enemy_home (eot) and the per_objective command rule [2,3] (5 VP).
  assert.equal(aw.active_rules, 2);
  assert.equal(aw.objective_pressure, 5.0);
  assert.ok(logs.includes("AIDecisionMaker: [FIX_EOG_TIMING] P1 'Outmanoeuvre' R2 objective_pressure old=11.0 new=5.0"), logs.join('\n'));
});

test('buildSecondaryAwareness returns the documented keys and the per-card hints', () => {
  const { c, snapshot, logs } = fixture();
  const aw2 = buildSecondaryAwareness(c, snapshot(), 2);
  for (const k of ['objective_zone_bonuses', 'kill_keywords', 'spread_needed', 'center_priority', 'enemy_zone_push',
    'nml_priority', 'defend_home', 'active_mission_ids', 'vp_objective_hints']) assert.ok(k in aw2, k);
  assert.deepEqual(aw2.active_mission_ids, ['plunder', 'outflank', 'assassination']);
  assert.deepEqual(aw2.kill_keywords, ['CHARACTER']);
  assert.equal(aw2.nml_priority, 2.0); // plunder: SECONDARY_POSITIONAL_BONUS 4.0 * 0.5
  assert.equal(aw2.edge_flank_priority, 4.0);
  assert.equal(aw2.wants_forward_terrain, true);
  assert.equal(logs.at(-1), 'AIDecisionMaker: [T7-25] Secondary awareness built: zone_bonuses={  }, kill_keywords=["CHARACTER"], spread=false, center=0.0, enemy_push=0.0');

  // A synthetic hand: zone bonuses accumulate per card and print as Godot floats.
  const f2 = fixture((s) => {
    activeOf(s, 1).splice(0, 1, { id: 'behind_enemy_lines' }, { id: 'storm_hostile_objective' }, { id: 'extend_battle_lines' }, { id: 'forward_position' });
  });
  const aw1 = buildSecondaryAwareness(f2.c, f2.snapshot(), 1);
  // player2: 4.0 (BEL positional) + 3.5 (storm) + 3.5 (forward position) = 11.0
  // no_mans_land: 1.75 (storm 3.5 * 0.5) + 2.8 (extend 3.5 * 0.8)
  assert.deepEqual(aw1.objective_zone_bonuses, { player2: 11.0, no_mans_land: 1.75 + 3.5 * 0.8, player1: 3.5 * 0.8 });
  assert.equal(aw1.enemy_zone_push, 7.0); // max(7.0, 7.0 * 0.8)
  assert.deepEqual(aw1.vp_objective_hints, [{ kind: 'enemy_home', vp: 5.0, card: 'Forward Position' }, { kind: 'nml', vp: 2.5, card: 'Forward Position' }]);
  assert.ok(f2.logs.at(-1)!.startsWith('AIDecisionMaker: [T7-25] Secondary awareness built: zone_bonuses={ "player2": 11.0, "no_mans_land": 4.55, "player1": 2.8 }'), f2.logs.at(-1));
});

// ---------------------------------------------------------------- end-of-turn redeploy

test('evaluateEndTurnRedeploy: declines when positioned fine, repositions a stranded unit early', () => {
  const { c, snapshot } = fixture();
  const s = snapshot();
  const v = evaluateEndTurnRedeploy(c, s, s.units.U_ALLARUS_CUSTODIANS_A, 'U_ALLARUS_CUSTODIANS_A', 1);
  assert.equal(v.use, false);
  assert.match(v.reason, /^declining From Golden Light — (positioned fine \(nearest objective \d+\.\d", 100% wounds\)|holding an objective)/);

  // Round 2, the unit moved to the west edge at mid-board: every objective is > 15" away.
  const s2 = snapshot();
  s2.meta.battle_round = 2;
  for (const m of s2.units.U_ALLARUS_CUSTODIANS_A.models) m.position = { x: 40, y: 1200 };
  const v2 = evaluateEndTurnRedeploy(c, s2, s2.units.U_ALLARUS_CUSTODIANS_A, 'U_ALLARUS_CUSTODIANS_A', 1);
  assert.equal(v2.use, true);
  // Nearest is obj_nml_2 (428.8, 1873.6): sqrt(388.8^2 + 673.6^2) = 777.8 px = 19.4" -> "%.0f" = 19.
  assert.equal(v2.reason, 'From Golden Light reposition — 19" from the nearest objective, a reserve re-drop lands closer');
});

// ---------------------------------------------------------------- decideScoring

test('decideScoring: plugin wiring', () => {
  assert.equal(scoringPlugin.decide, decideScoring);
  assert.equal(scoringPlugin.owner, 'AI4');
});

test('decideScoring: END_SCORING without discard actions', () => {
  const { c, snapshot, logs } = fixture();
  const d = decideScoring(c, snapshot(), [{ type: 'END_SCORING' }], 1);
  assert.deepEqual(d, { type: 'END_SCORING', _ai_description: 'End Turn' });
  assert.ok(logs.includes('AIDecisionMaker: [SCORING] No secondary missions to evaluate, ending turn'));
});

test('decideScoring: keeps a scoreable secondary (0.25 >= 0.2) and records the keep option', () => {
  const { c, snapshot, logs } = fixture();
  const d = decideScoring(c, snapshot(), [{ type: 'END_SCORING' }, { type: 'DISCARD_SECONDARY', mission_index: 0 }], 1);
  assert.equal(d.type, 'END_SCORING');
  assert.ok(logs.includes('AIDecisionMaker: [SCORING] Evaluating 1 active secondary missions (round 5, deck: 8 cards)'));
  assert.ok(logs.includes("AIDecisionMaker: [SCORING]   Mission 'Behind Enemy Lines': achievability score = 0.2"));
  const rec = c.mem.caches.decisionRecords.at(-1)!;
  assert.equal(rec.decision_type, 'secondary_discard');
  assert.equal((rec.candidates[rec.chosen_index] as Obj).key, 'keep');
  assert.deepEqual(rec.context, { phase: 'scoring', round: 5, deck_size: 8, can_gain_cp: true, options_considered: 2 });
  assert.ok(c.mem.caches.thinkingSteps.includes("Keeping all secondaries: worst 'Behind Enemy Lines' at 0.25 is still above the 0.20 discard bar"));
});

test('decideScoring: discards the least achievable card (Bring It Down 0.10) and notes the CP cap', () => {
  const { c, snapshot } = fixture((s) => {
    activeOf(s, 1).push({ id: 'bring_it_down', name: 'Bring It Down', scoring: { when: 'end_of_your_turn', conditions: [] } });
    s.players['1'].bonus_cp_gained_this_round = 1;
  });
  const d = decideScoring(c, snapshot(), [{ type: 'END_SCORING' }, { type: 'DISCARD_SECONDARY', mission_index: 0 }, { type: 'DISCARD_SECONDARY', mission_index: 1 }], 1);
  assert.deepEqual(d, { type: 'DISCARD_SECONDARY', mission_index: 1, _ai_description: "Discard unachievable 'Bring It Down' (+0 CP (cap reached))" });
  assert.ok(c.mem.caches.thinkingSteps.includes("Discarding 'Bring It Down': achievability 0.10 < 0.20 threshold — trading it for +0 CP (cap reached)"));
});

test('decideScoring: score-or-hold on a pending Tactical card', () => {
  // Assassination (end_of_either_turn) met for 2 VP now, 5 VP at the end of the opponent's turn:
  // hold value 5 * 0.7 = 3.5 > 2 -> HOLD.
  const pend = (held: boolean, vp: number) => (s: Obj) => {
    const a = activeOf(s, 2).find((m: Obj) => m.id === 'assassination')!;
    a.pending_score_vp = vp;
    a.score_held = held;
    a.scoring.conditions.push({ check: 'x', timing: 'opponent_turn', vp: 5 });
  };
  const f1 = fixture(pend(false, 2));
  assert.deepEqual(decideScoring(f1.c, f1.snapshot(), [{ type: 'END_SCORING' }], 2),
    { type: 'HOLD_SECONDARY', mission_id: 'assassination', hold: true, player: 2, _ai_description: "Hold Assassination (worth 5 VP at the end of the opponent's turn)" });
  const rec = f1.c.mem.caches.decisionRecords.at(-1)!;
  assert.equal(rec.decision_type, 'secondary_score');
  assert.equal((rec.candidates[rec.chosen_index] as Obj).key, 'hold');

  // Already held: keep holding, nothing to submit; End Turn does not list it.
  const f2 = fixture(pend(true, 2));
  assert.deepEqual(decideScoring(f2.c, f2.snapshot(), [{ type: 'END_SCORING' }], 2), { type: 'END_SCORING', _ai_description: 'End Turn' });

  // 4 VP now beats 3.5 later -> score at End Turn, and the met card is never a discard candidate.
  const f3 = fixture(pend(false, 4));
  const d3 = decideScoring(f3.c, f3.snapshot(), [{ type: 'END_SCORING' }, { type: 'DISCARD_SECONDARY', mission_index: 0 }], 2);
  assert.equal(d3.type, 'END_SCORING');
  assert.equal(d3._ai_description, 'End Turn — scores Assassination 4 VP');
  assert.ok(f3.logs.includes("AIDecisionMaker: [SCORING]   Mission 'Assassination': MET this turn — achievability 1.0"));

  // Held but now better to score: un-hold.
  const f4 = fixture(pend(true, 4));
  assert.deepEqual(decideScoring(f4.c, f4.snapshot(), [{ type: 'END_SCORING' }], 2),
    { type: 'HOLD_SECONDARY', mission_id: 'assassination', hold: false, player: 2, _ai_description: 'Score Assassination (4 VP)' });
});

test('decideScoring: mandatory coherency removal, Acrobatic Escape and the redeploy gate come first', () => {
  const { c, snapshot } = fixture();
  const s = snapshot();
  assert.deepEqual(decideScoring(c, s, [{ type: 'END_SCORING' }, { type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: 'U_CUSTODIAN_GUARD_D', model_id: 'm2' }], 1), {
    type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: 'U_CUSTODIAN_GUARD_D', model_id: 'm2',
    _ai_description: 'Remove m2 from Custodian Guard Delta (out of coherency, 03.03)', // _dn: meta.display_name,
  });
  assert.deepEqual(decideScoring(c, s, [{ type: 'END_SCORING' }, { type: 'ACROBATIC_ESCAPE_VANISH', unit_id: 'U_X', player: 1 }], 1), {
    type: 'ACROBATIC_ESCAPE_VANISH', unit_id: 'U_X', player: 1, _ai_description: 'Acrobatic Escape: vanish from battlefield',
  });
  const d = decideScoring(c, s, [{ type: 'END_SCORING' }, { type: 'END_TURN_REDEPLOY', unit_id: 'U_ALLARUS_CUSTODIANS_A', player: 1 }], 1);
  assert.equal(d.type, 'DECLINE_END_TURN_REDEPLOY');
  assert.equal(d.unit_id, 'U_ALLARUS_CUSTODIANS_A');
  assert.match(String(d._ai_description), /^Allarus Custodians.* stays on the battlefield \(declining From Golden Light/);
});
