// Reactive evaluators (src/reactive/evaluators.ts) and battle-shock denial
// (src/eval/stratagems.ts) on a real recorded state: the final snapshot of
// cf_g01 (Custodes P1 vs Orks P2, battle round 5, P1 2 CP / P2 1 CP).
// Expected values are hand-computed from the GDScript (AIDecisionMaker.gd
// line numbers in the evaluators' header) and the units' datasheets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, type EngineContext, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { isUnitEngaged } from '@w40k/engine/targeting';
import { UnitStatus } from '@w40k/engine/state';
import { createAiContext, type AiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory, type AiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { enginePorts } from '../src/ports/engine.ts';
import { chargeSuccessProbability } from '../src/eval/stratagems.ts';
import { getEngagingEnemyUnits } from '../src/phases/engaged.ts';
import { getEnemyUnits } from '../src/util.ts';
import {
  aiTakeFreeAdvanceReroll, chargeRollNeeded, countUnitRangedShots, evaluateCommandRerollAdvance, evaluateCommandRerollBattleshock,
  evaluateCommandRerollCharge, evaluateCounterOffensive, evaluateEpicChallenge, evaluateFireOverwatch, evaluateHeroicIntervention,
  evaluateRapidIngress, evaluateReactiveStratagem, evaluateTankShock,
} from '../src/reactive/evaluators.ts';
import { battleShockFlipValue, bestBattleShockTarget, effectiveLeadershipFor, getEffectiveLeadership } from '../src/eval/stratagems.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';
import { engineDataTables } from './support/engine-data.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = { [k: string]: any };

const FILE = 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';
const BUNDLE = readBundle(FILE);
const DATA = loadAiData();

interface Rig { c: AiContext; mem: AiMemory; state: State; snap: Obj; logs: string[]; steps: () => string[] }

/** An AiContext over the final snapshot (as window-oracle.ts builds it), after `edit` mutates the live state. */
function rig(edit: (s: Obj) => void = () => {}): Rig {
  const state: State = cloneValue(BUNDLE.final_snapshot);
  edit(state as Obj);
  // StratagemManager's heroic-intervention eligibility asks RulesEngine.is_unit_engaged
  // through ctx.stratagemRules (wired by the caller; the engine default throws).
  const eng: EngineContext = engineContextFor(fromBundle(BUNDLE, FILE), {
    data: engineDataTables() as never,
    stratagemRules: { is_unit_engaged: (id: string, board: Obj) => isUnitEngaged(id, board) },
  });
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  const logs: string[] = [];
  const c = createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine: eng, state, log: (m) => logs.push(m), ports: enginePorts(eng, state, nodeLoadoutContext()) });
  return { c, mem, state, snap: cloneValue(state) as Obj, logs, steps: () => mem.caches.thinkingSteps.splice(0) };
}

const withCp = (snap: Obj, player: number, cp: number): Obj => {
  const s = cloneValue(snap) as Obj;
  s.players[String(player)].cp = cp;
  return s;
};

// ---------------------------------------------------------------- command re-rolls (AIDecisionMaker.gd:28091-28181)

test('command re-roll (charge): GDScript thresholds on (rolled, needed)', () => {
  const r = rig();
  const cases: Array<[number, number, number, boolean]> = [
    [7, 7, 2, false], // already reaches
    [5, 11, 2, false], // needs 11+ (> 10)
    [5, 7, 2, true], // gap 2, need <= 9
    [3, 9, 2, true], // a bad roll (<= 4), need <= 9
    [5, 9, 2, false], // gap 4, only 2 CP
    [5, 9, 3, true], // gap 4, 3 CP banked
    [6, 10, 3, false], // need 10 > 9 even with CP
  ];
  for (const [rolled, needed, cp, want] of cases) {
    assert.equal(evaluateCommandRerollCharge(r.c, 1, rolled, needed, withCp(r.snap, 1, cp)), want, `rolled ${rolled} need ${needed} cp ${cp}`);
  }
  assert.deepEqual(r.steps(), [
    'Charge roll 7 already reaches the 7" needed — no re-roll',
    'Failed charge (5 vs 11") — re-roll only succeeds 8% of the time; keeping the CP', // 3/36
    'Command Re-roll on the charge: rolled 5, need 7 — 58% to make it on the re-roll', // 21/36
    'Command Re-roll on the charge: 3 was a bad roll and 9" is makeable (28%)', // 10/36
    'Letting the failed charge stand (rolled 5 vs 9"): odds 28% and only 2 CP left',
    'Command Re-roll on the charge: 3 CP banked, 28% odds — taking the shot',
    'Letting the failed charge stand (rolled 6 vs 10"): odds 17% and only 3 CP left',
  ]);
});

test('command re-roll (battle-shock): re-roll when P(2D6 >= Ld) >= 0.4', () => {
  const r = rig();
  assert.equal(evaluateCommandRerollBattleshock(r.c, 1, 8, 7, r.snap), false); // passed
  assert.deepEqual(r.steps(), []);
  assert.equal(evaluateCommandRerollBattleshock(r.c, 1, 5, 6, r.snap), true); // 26/36
  assert.equal(evaluateCommandRerollBattleshock(r.c, 1, 5, 8, r.snap), true); // 15/36 = 0.417
  assert.equal(evaluateCommandRerollBattleshock(r.c, 1, 5, 9, r.snap), false); // 10/36 = 0.278
  assert.deepEqual(r.steps(), [
    'Command Re-roll on battle-shock: failed 5 vs Ld 6 — re-roll passes 72% of the time',
    'Command Re-roll on battle-shock: failed 5 vs Ld 8 — re-roll passes 42% of the time',
    'Accepting the failed battle-shock (5 vs Ld 9): a re-roll only passes 28% — saving the CP',
  ]);
});

test('command re-roll (advance) and the Ork free advance re-roll', () => {
  const r = rig();
  assert.equal(evaluateCommandRerollAdvance(r.c, 1, 1, r.snap), true);
  assert.equal(evaluateCommandRerollAdvance(r.c, 1, 2, r.snap), false); // 2 CP
  assert.equal(evaluateCommandRerollAdvance(r.c, 1, 2, withCp(r.snap, 1, 3)), true);
  assert.equal(evaluateCommandRerollAdvance(r.c, 1, 3, r.snap), false);
  assert.deepEqual(r.steps(), [
    'Command Re-roll on the advance: a 1 is the floor — re-rolling can only help',
    'Keeping the advance roll of 2 — not worth CP for ~1" expected gain',
    'Command Re-roll on the advance: rolled 2 with 3 CP banked — trying for more',
  ]);
  assert.deepEqual([1, 2, 3, 4, 6].map(aiTakeFreeAdvanceReroll), [true, true, true, false, false]);
});

test('_charge_roll_needed (11e): the edge distance less the 0.02" tolerance', () => {
  const r = rig();
  assert.equal(chargeRollNeeded(r.c, 7.0), 7.0 - 0.02);
  assert.equal(chargeRollNeeded(r.c, 0.0), 0.0);
  assert.equal(chargeSuccessProbability(chargeRollNeeded(r.c, 7.0)), 21 / 36);
  assert.equal(chargeSuccessProbability(chargeRollNeeded(r.c, 7.03)), 15 / 36);
});

// ---------------------------------------------------------------- defensive reactive stratagems

test('reactive stratagem: Go to Ground scored per target, record + action shape', () => {
  const r = rig();
  const gtg = { id: 'go_to_ground', name: 'GO TO GROUND', cp_cost: 1 };
  const d = evaluateReactiveStratagem(r.c, 2, [{ stratagem: gtg, eligible_units: ['U_WARBIKERS_A', 'U_STOMPA_A'] }], ['U_WARBIKERS_A'], r.snap);
  // Warbikers: 6++ -> 1.5, Sv4 not in cover -> +0.5, x(1 + 0.1*9) = 3.8. Stompa: (1.5 + 0.5) x (1 + 0.1*30) = 8.0.
  assert.deepEqual(d, {
    type: 'USE_REACTIVE_STRATAGEM',
    stratagem_id: 'go_to_ground',
    target_unit_id: 'U_STOMPA_A',
    player: 2,
    cp_cost: 1,
    _ai_description: 'AI uses GO TO GROUND on Stompa (600pts, protection score: 8.0)',
  });
  assert.deepEqual(r.steps().slice(-3), [
    '  considered GO TO GROUND on Warbikers Alpha: 3.8',
    '  considered GO TO GROUND on Stompa: 8.0',
    'Using GO TO GROUND on Stompa (600 pts) — protection score 8.0 ≥ 1.5 for 1 CP',
  ]);
  const rec = r.mem.caches.decisionRecords.at(-1)!;
  assert.equal(rec.decision_type, 'reactive_stratagem');
  assert.equal(rec.candidates[rec.chosen_index].key, 'go_to_ground|U_STOMPA_A');
  // A 3 CP version on Warbikers only: 3.8 < 1.5 x 3 -> decline.
  const dec = evaluateReactiveStratagem(r.c, 2, [{ stratagem: { ...gtg, cp_cost: 3 }, eligible_units: ['U_WARBIKERS_A'] }], [], r.snap);
  assert.deepEqual(dec, { type: 'DECLINE_REACTIVE_STRATAGEM', player: 2, _ai_description: 'AI declines reactive stratagems' });
  assert.equal(r.steps().at(-1), 'Declining defensive stratagems: best score 3.8 below 4.5 — saving CP');
  evaluateReactiveStratagem(r.c, 2, [], [], r.snap);
  assert.deepEqual(r.steps(), ['No defensive stratagem applies to the targeted units — declining']);
  // A Space Wolves ability card in the window: SWAbilities11e.ai_score (engine port, AIDecisionMaker.gd:26842)
  // scores Storm Caller 0.0 (not in its scored list), below the 1.5 threshold -> decline.
  const sw = evaluateReactiveStratagem(r.c, 2, [{ stratagem: { id: 'sw11e_ab_storm_caller', name: 'Storm Caller' }, eligible_units: ['U_STOMPA_A'], window_id: 'x' }], [], r.snap);
  assert.equal(sw.type, 'DECLINE_REACTIVE_STRATAGEM');
  assert.equal(r.steps().at(-1), 'Declining defensive stratagems: best score 0.0 below 1.5 — saving CP');
  // A Space Marines codex row folded into the dialog: SMCodex11e.ai_score (engine SM_DISPATCHER, AIDecisionMaker.gd:26852),
  // 0.0 for a row no SM group registers (SMCodex11e.gd:249-251) -> decline, no NotPortedError since CODEX_STRAT_AI has custom:sm11e.
  const smRow = evaluateReactiveStratagem(r.c, 2, [{ stratagem: { id: 'x', effects: [{ type: 'custom:sm11e' }] }, eligible_units: ['U_STOMPA_A'], window_id: 'x' }], [], r.snap);
  assert.equal(smRow.type, 'DECLINE_REACTIVE_STRATAGEM');
  assert.equal(r.steps().at(-1), 'Declining defensive stratagems: best score 0.0 below 1.5 — saving CP');
});

// ---------------------------------------------------------------- rapid ingress

test('rapid ingress: a deep-striking reserve arrives > 8" from every enemy model', () => {
  const r = rig((s) => {
    const u = cloneValue(s.units.U_CUSTODIAN_GUARD_F) as Obj;
    u.id = 'U_TEST_RESERVE';
    u.status = UnitStatus.IN_RESERVES;
    u.reserve_type = 'deep_strike';
    for (const m of u.models) m.position = null;
    s.units.U_TEST_RESERVE = u;
  });
  const d = evaluateRapidIngress(r.c, 1, [{ unit_id: 'U_TEST_RESERVE', unit_name: 'Reserve' }], r.snap);
  assert.equal(d.type, 'USE_RAPID_INGRESS');
  assert.equal(d.unit_id, 'U_TEST_RESERVE');
  assert.equal(d._ai_description, 'AI uses Rapid Ingress — Custodian Guard Zeta arrives from Deep Strike');
  const pa = d._placement_action as Obj;
  assert.equal(pa.type, 'PLACE_RAPID_INGRESS_REINFORCEMENT');
  assert.equal(pa.unit_id, 'U_TEST_RESERVE');
  assert.equal(Object.hasOwn(pa, 'placement_type'), false);
  assert.equal(pa.model_positions.length, 5);
  assert.deepEqual(pa.model_rotations, [0, 0, 0, 0, 0]);
  // 11e 20.04: every model more than 8" edge-to-edge from every enemy model (the AI's own circular test).
  const enemyModels: Obj[] = [];
  for (const u of Object.values(r.snap.units) as Obj[]) {
    if (u.owner === 1 || (u.status !== UnitStatus.DEPLOYED && u.status !== UnitStatus.MOVED)) continue;
    for (const m of u.models) if (m.alive !== false && m.position) enemyModels.push(m);
  }
  assert.ok(enemyModels.length > 0);
  const baseMm = r.snap.units.U_TEST_RESERVE.models[0].base_mm;
  for (const p of pa.model_positions as Obj[]) {
    assert.ok(p.x >= 30 && p.y >= 30);
    for (const em of enemyModels) {
      const edge = Math.hypot(p.x - em.position.x, p.y - em.position.y) / 40 - baseMm / 2 / 25.4 - (em.base_mm ?? 32) / 2 / 25.4;
      assert.ok(edge >= 8.0, `edge ${edge}`);
    }
  }
  // Score: 225/50 + DS 2 + melee 1.5 + ranged 1 + round-5 urgency 5 (+ objectives) + 3 - 1 >= 16.
  const line = r.logs.find((l) => l.startsWith('AIDecisionMaker: [RAPID INGRESS]   Custodian Guard Zeta (deep_strike) — score: '));
  assert.ok(line !== undefined && Number(line.split('score: ')[1]) >= 16.0, line);
  assert.match(r.steps().at(-1)!, /^Rapid Ingress: bringing Custodian Guard Zeta in early via Deep Strike \(score \d+\.\d\)/);
  assert.deepEqual(evaluateRapidIngress(r.c, 1, [{ unit_id: 'U_TEST_RESERVE' }], withCp(r.snap, 1, 0)),
    { type: 'DECLINE_RAPID_INGRESS', _ai_description: 'AI declines Rapid Ingress (insufficient CP)' });
  // 1 CP before round 4: saved.
  const early = withCp(r.snap, 1, 1);
  early.meta.battle_round = 3;
  assert.deepEqual(evaluateRapidIngress(r.c, 1, [{ unit_id: 'U_TEST_RESERVE' }], early),
    { type: 'DECLINE_RAPID_INGRESS', _ai_description: 'AI declines Rapid Ingress (saving CP)' });
});

// ---------------------------------------------------------------- battle-shock denial

test('battle-shock denial: shocking the Custodian Guard on obj_nml_2 flips it to the Wartrike', () => {
  const r = rig((s) => {
    const obj = s.board.objectives.find((o: Obj) => o.id === 'obj_nml_2').position;
    s.units.U_DEFFKILLA_WARTRIKE_A.models[0].position = { x: obj.x, y: obj.y + 60 };
  });
  const cg = r.snap.units.U_CUSTODIAN_GUARD_D;
  // Kill-switch: BATTLE_SHOCK_DENIAL_WEIGHT defaults to 0.
  assert.deepEqual(battleShockFlipValue(r.c, cg, 'U_CUSTODIAN_GUARD_D', r.snap, 2), { vp: 0, p_fail: 0, score: 0, objectives: [] });
  r.mem.config.configOverrides.set('BATTLE_SHOCK_DENIAL_WEIGHT', 1.0);
  // Ld from CommandPhase._get_effective_leadership (live unit): Custodes 6, Warbikers 7.
  assert.equal(getEffectiveLeadership(r.c, 'U_CUSTODIAN_GUARD_D'), 6);
  assert.equal(effectiveLeadershipFor(r.c, 'U_WARBIKERS_A', r.snap.units.U_WARBIKERS_A, r.snap), 7);
  assert.equal(effectiveLeadershipFor(r.c, '', r.snap.units.U_WARBIKERS_A, r.snap), 7); // snapshot fallback
  // No priced objective (no primary awareness built): nothing to gain.
  assert.equal(battleShockFlipValue(r.c, cg, 'U_CUSTODIAN_GUARD_D', r.snap, 2).score, 0);
  // A primary paying 4 VP for a non-home objective: Wartrike OC 3 vs CG 3 x OC 2 = 6 -> 0 after the shock.
  r.mem.caches.primaryAwarenessP2 = { vp_rules: [{ type: 'hold_central', vp: 4 }] };
  const v = battleShockFlipValue(r.c, cg, 'U_CUSTODIAN_GUARD_D', r.snap, 2);
  assert.deepEqual(v, { vp: 4.0, p_fail: 1 - 26 / 36, score: 4.0 * (1 - 26 / 36), objectives: ['obj3 (+4.0 VP)'] });
  // -1 to the roll = needing a 7: P(fail) 15/36.
  assert.equal(battleShockFlipValue(r.c, cg, 'U_CUSTODIAN_GUARD_D', r.snap, 2, -1).p_fail, 1 - 21 / 36);
  const best = bestBattleShockTarget(r.c, r.snap, 2, 0, () => true);
  assert.equal(best?.enemy_id, 'U_CUSTODIAN_GUARD_D');
  assert.equal(best?.enemy_name, 'Custodian Guard Delta');
  // Godot _best_battle_shock_target returns {} (AIDecisionMaker.gd:26226) when no target scores.
  assert.deepEqual(bestBattleShockTarget(r.c, r.snap, 2, 0, (id) => id !== 'U_CUSTODIAN_GUARD_D'), {});
  const shocked = cloneValue(cg) as Obj;
  shocked.flags.battle_shocked = true;
  assert.equal(battleShockFlipValue(r.c, shocked, 'U_CUSTODIAN_GUARD_D', r.snap, 2).score, 0);
});

// ---------------------------------------------------------------- the evaluators AI2 also ported (smoke: action shapes)

test('tank shock / overwatch / counteroffensive / heroic intervention / epic challenge: action shapes on the real board', () => {
  const r = rig();
  // Crushing Impact: T6 -> 2.0 MW out, 1.0 self; 1.5 x1.3 (3 alive) x1.2 (value 6) = 2.34 >= 2 (last CP).
  assert.deepEqual(evaluateTankShock(r.c, 2, 'U_DEFFKILLA_WARTRIKE_A', r.snap), {
    type: 'USE_TANK_SHOCK', actor_unit_id: 'U_DEFFKILLA_WARTRIKE_A', cp_cost: 1, payload: { target_unit_id: 'U_CUSTODIAN_GUARD_D' },
    _ai_description: 'AI uses Crushing Impact with Deffkilla Wartrike Alpha on Custodian Guard Delta (T6, 2.0 expected MW)',
  });
  // Allarus 5 x (3.5 + 2) = 27.5 shots -> 4.6 hits; Stompa value 17.
  assert.equal(countUnitRangedShots(r.snap.units.U_ALLARUS_CUSTODIANS_A), 27.5);
  assert.deepEqual(evaluateFireOverwatch(r.c, 1, ['U_ALLARUS_CUSTODIANS_A'], 'U_STOMPA_A', r.snap), {
    type: 'USE_FIRE_OVERWATCH', unit_id: 'U_ALLARUS_CUSTODIANS_A', player: 1, cp_cost: 1,
    _ai_description: 'AI fires overwatch with U_ALLARUS_CUSTODIANS_A at Stompa (4.6 expected hits)',
  });
  // melee 2.0 + value 6 x 0.4 + 3 alive 0.5 = 4.9 < 5 with exactly 2 CP -> held.
  assert.deepEqual(evaluateCounterOffensive(r.c, 1, [{ unit_id: 'U_CUSTODIAN_GUARD_D', unit_name: 'CG D' }], r.snap),
    { type: 'DECLINE_COUNTER_OFFENSIVE', player: 1, _ai_description: 'AI declines Counter-Offensive (saving CP, score: 4.9)' });
  assert.equal(evaluateHeroicIntervention(r.c, 1, '', r.snap)._ai_description, 'AI declines Heroic Intervention (no eligible units)');
  // GODOT DEFECT (copied): the {enemy_id, enemy_unit} wrapper never equals a unit dict, so no candidate.
  assert.equal(getEngagingEnemyUnits(r.c, r.snap.units.U_CUSTODIAN_GUARD_D, 'U_CUSTODIAN_GUARD_D', getEnemyUnits(r.snap, 1)).length, 1);
  r.steps();
  assert.deepEqual(evaluateEpicChallenge(r.c, 1, 'U_CUSTODIAN_GUARD_D', r.snap), {});
  assert.deepEqual(r.steps(), []);
});
