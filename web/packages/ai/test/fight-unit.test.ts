// Focused unit tests of the fight-phase AI port (phases/fight.ts, move/pile-in.ts,
// move/consolidate.ts) on small synthetic boards. Expected values are worked by
// hand from AIDecisionMaker.gd; float32 positions are recomputed with the
// engine's compat Vector2 helpers (the same rounding Godot applies).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PhaseRegistry, createContext, type EngineContext, type State } from '@w40k/engine/core';
import { withGodotDefectsFixed } from '@w40k/engine/engine';
import { add, dist, mulS, normalized, sub, vec } from '@w40k/engine/compat';
import { createAiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { generateWeaponId } from '../src/eval/melee.ts';
import {
  assignFightAttacks,
  buildFightOrder,
  computeAcrobaticEscapeAction,
  computeSweepingAdvanceAction,
  cus11eAiStepSelect,
  decideFight,
  evaluateMeleeWeaponDamage,
  weaponHasExtraAttacks,
} from '../src/phases/fight.ts';
import type { FightAiContext, FightPorts } from '../src/phases/fight-ports.ts';
import { angleDifference, findModelIndexInUnit, fightGroupProposedObstacles, foldAttachedUnitForAi } from '../src/move/fight-move-common.ts';
import { computeConsolidateAction, determineAiConsolidateMode } from '../src/move/consolidate.ts';
import { computePileInAction } from '../src/move/pile-in.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- synthetic JSON boards
type Obj = { [k: string]: any };

const data = loadAiData();
const engine: EngineContext = createContext({ registry: new PhaseRegistry([]) });
const PPI = 40.0;
const R32 = (32 / 2.0) * (PPI / 25.4); // 32 mm round base radius in px

function ctxFor(state: Obj, ports: Partial<FightPorts> = {}, eng: EngineContext = engine): FightAiContext & { logs: string[] } {
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  const logs: string[] = [];
  const c = createAiContext({ mem, data, abilityEffects: ABILITY_EFFECTS, engine: eng, state: state as State, log: (m) => logs.push(m) });
  return Object.assign(c, { fightPorts: ports, logs });
}

const sword = { name: 'Power sword', type: 'Melee', range: 'Melee', attacks: '3', weapon_skill: '3', strength: '5', ap: '-2', damage: '1' };

function model(id: string, x: number, y: number, extra: Obj = {}): Obj {
  return { id, alive: true, base_mm: 32, base_type: 'circular', base_dimensions: {}, position: { x, y }, wounds: 2, current_wounds: 2, rotation: 0.0, ...extra };
}

function unit(id: string, owner: number, name: string, models: Obj[], extra: Obj = {}): Obj {
  return {
    id,
    owner,
    status: 2, // DEPLOYED
    flags: {},
    attachment_data: { attached_characters: [] },
    attached_to: null,
    meta: {
      name,
      display_name: name,
      points: 100,
      keywords: ['INFANTRY'],
      stats: { move: 6, toughness: 4, save: 3, wounds: 2, strength: 4, leadership: 6, objective_control: 2 },
      weapons: [sword],
      abilities: [],
    },
    models,
    ...extra,
  };
}

function board(units: Obj[], objectives: Obj[] = []): Obj {
  const u: Obj = {};
  for (const x of units) u[x.id] = x;
  return {
    meta: { battle_round: 2, active_player: 1, phase: 10, game_config: {} },
    board: { objectives, terrain_features: [], deployment_zones: [] },
    units: u,
    players: { '1': { cp: 3, vp: 0 }, '2': { cp: 3, vp: 0 } },
  };
}

// ---------------------------------------------------------------- small helpers

test('_angle_difference wraps into [-PI, PI]', () => {
  assert.ok(Math.abs(angleDifference(0.1, -0.1) - 0.2) < 1e-15);
  assert.ok(Math.abs(angleDifference(3.0, -3.0) - (6.0 - 2 * Math.PI)) < 1e-12);
  assert.ok(Math.abs(angleDifference(-3.0, 3.0) - (2 * Math.PI - 6.0)) < 1e-12);
  assert.equal(angleDifference(1.0, 1.0), 0.0);
});

test('weapon id and Extra Attacks detection', () => {
  assert.equal(generateWeaponId('Guardian spear – Melee', 'Melee'), 'guardian_spear___melee_melee');
  assert.equal(generateWeaponId("Kaptin's choppa", 'Melee'), 'kaptins_choppa_melee');
  assert.equal(weaponHasExtraAttacks({ special_rules: 'Extra Attacks' }), true);
  assert.equal(weaponHasExtraAttacks({ special_rules: '', keywords: ['EXTRA ATTACKS'] }), true);
  assert.equal(weaponHasExtraAttacks({ special_rules: 'lethal hits' }), false);
});

test('_evaluate_melee_weapon_damage: A x models x hit x wound x unsaved x D, D capped at target wounds', () => {
  const c = ctxFor(board([]));
  // 3 A, WS3+ (4/6), S5 vs T4 (4/6), AP-2 vs Sv3+ (save 5+ -> 2/6 saved), D1, 2 models.
  const d = evaluateMeleeWeaponDamage(c, sword, 2, 4, 3, 0);
  assert.ok(Math.abs(d - 3 * 2 * (4 / 6) * (4 / 6) * (4 / 6) * 1) < 1e-12, String(d));
  // "3+" is not a valid int: Godot falls back to WS 4+.
  const d2 = evaluateMeleeWeaponDamage(c, { ...sword, weapon_skill: '3+' }, 1, 4, 3, 0);
  assert.ok(Math.abs(d2 - 3 * (3 / 6) * (4 / 6) * (4 / 6)) < 1e-12);
  // D3 (avg 2) against 1-wound models is capped to 1.
  const d3 = evaluateMeleeWeaponDamage(c, { ...sword, damage: 'D3' }, 1, 4, 3, 0, {}, 1);
  assert.ok(Math.abs(d3 - 3 * (4 / 6) * (4 / 6) * (4 / 6)) < 1e-12);
});

test('_find_model_index_in_unit, proposed obstacles and attached fold', () => {
  const bg = unit('U_BG', 1, 'Bodyguard', [model('m1', 100, 100), model('m2', 140, 100)], { attachment_data: { attached_characters: ['U_CH'] } });
  const ch = unit('U_CH', 1, 'Captain', [model('c1', 120, 140)], { attached_to: 'U_BG' });
  const s = board([bg, ch]);
  assert.equal(findModelIndexInUnit(bg, 'm2'), 1);
  assert.equal(findModelIndexInUnit(bg, '0'), 0);
  assert.equal(findModelIndexInUnit(bg, 'zz'), -1);
  const obs = fightGroupProposedObstacles(bg, { '1': vec(10, 20), 'U_CH:0': vec(5, 5), '7': vec(1, 1) });
  assert.equal(obs.length, 1);
  assert.deepEqual(obs[0].position, vec(10, 20));
  const folded: Obj = foldAttachedUnitForAi(s, 'U_BG');
  assert.deepEqual(folded.models.map((m: Obj) => m.id), ['m1', 'm2', 'c1']);
  assert.equal(bg.models.length, 2, 'the fold does not touch the unit');
});

// ---------------------------------------------------------------- _decide_fight dispatch

test('_decide_fight: dice / confirm / END_* / END_FIGHT branches', () => {
  const c = ctxFor(board([]));
  const s = board([]);
  assert.deepEqual(decideFight(c, s, [{ type: 'END_FIGHT' }, { type: 'ROLL_DICE' }], 1), { type: 'ROLL_DICE', _ai_description: 'Roll fight dice' });
  assert.deepEqual(decideFight(c, s, [{ type: 'CONFIRM_AND_RESOLVE_ATTACKS' }], 1), { type: 'CONFIRM_AND_RESOLVE_ATTACKS', _ai_description: 'Confirm fight attacks' });
  assert.deepEqual(decideFight(c, s, [{ type: 'END_PILE_IN', player: 2 }], 2), { type: 'END_PILE_IN', player: 2, _ai_description: 'End pile-in (Player 2)' });
  assert.deepEqual(decideFight(c, s, [{ type: 'END_CONSOLIDATION' }], 1), { type: 'END_CONSOLIDATION', player: 1, _ai_description: 'End consolidation (Player 1)' });
  assert.deepEqual(decideFight(c, s, [{ type: 'END_FIGHT' }], 1), { type: 'END_FIGHT', _ai_description: 'End Fight Phase' });
  assert.deepEqual(decideFight(c, s, [{ type: 'END_FIGHT', pass: true, player: 2 }], 2),
    { type: 'END_FIGHT', player: 2, _ai_description: 'Pass — eligible units are more than 5" from every enemy (p.74)' });
  assert.deepEqual(decideFight(c, s, [], 1), {});
});

test('_decide_fight: APPLY_MELEE_SAVES only answers for an AI defender', () => {
  // GODOT DEFECT (AI2-F3, fight parity audit AI-1): the fallback answers with an EMPTY
  // save_results_list (AIDecisionMaker.gd:20423-20433), which in Godot and the engine applies no
  // damage and ends the activation. Kept for parity; this pins the exact payload.
  const s = board([]);
  const want = { type: 'APPLY_MELEE_SAVES', payload: { save_results_list: [] }, _ai_description: 'Applying melee saves (AI fallback)' };
  assert.deepEqual(decideFight(ctxFor(s), s, [{ type: 'APPLY_MELEE_SAVES' }, { type: 'ROLL_DICE' }], 1), want);
  assert.deepEqual(decideFight(ctxFor(s, { isAiPlayer: (p) => p === 1 }), s, [{ type: 'APPLY_MELEE_SAVES' }], 1), {});
  assert.deepEqual(decideFight(ctxFor(s, { isAiPlayer: () => true }), s, [{ type: 'APPLY_MELEE_SAVES' }], 1), want);
});

test('_decide_fight: SELECT_FIGHTER offers addressed to the other player are ignored', () => {
  const s = board([]);
  const d: Obj = decideFight(ctxFor(s), s, [{ type: 'SELECT_FIGHTER', unit_id: 'U_X', player: 2 }, { type: 'END_FIGHT' }], 1);
  assert.equal(d.type, 'END_FIGHT');
});

// ---------------------------------------------------------------- pile in

test('PILE_IN: one model moves straight to base-to-base (+0.5 px gap), float32 maths', () => {
  const a = unit('U_A', 1, 'Assault Squad', [model('m1', 400, 400)]);
  const e = unit('U_E', 2, 'Boyz', [model('e1', 400, 520)]);
  const s = board([a, e]);
  const c = ctxFor(s);
  const d: Obj = decideFight(c, s, [{ type: 'PILE_IN', unit_id: 'U_A' }, { type: 'END_FIGHT' }], 1);
  const start = vec(400, 400);
  const target = vec(400, 520);
  const move = dist(start, target) - (R32 + R32 + 0.5);
  const want = add(start, mulS(normalized(sub(target, start)), move));
  assert.equal(d.type, 'PILE_IN');
  assert.equal(d.unit_id, 'U_A');
  assert.equal(d.actor_unit_id, 'U_A');
  assert.equal(d._ai_description, 'Assault Squad piles in toward enemy (1 models moved)');
  assert.deepEqual(d.movements, { '0': want });
  assert.ok(c.logs.some((l) => l.startsWith('AIDecisionMaker: Pile-in model m1 (idx 0) moves 1.7" toward enemy')), c.logs.join('\n'));
});

test('PILE_IN: the move is capped at 3" and models in base contact hold', () => {
  const a = unit('U_A', 1, 'Assault Squad', [model('m1', 400, 400), model('m2', 1000, 400)]);
  // e1 touches m1 (centres 2 radii apart); e2 is 8" from m2.
  const e = unit('U_E', 2, 'Boyz', [model('e1', 400 + 2 * R32, 400), model('e2', 1000, 400 + 8 * PPI)]);
  const s = board([a, e]);
  const c = ctxFor(s);
  const d: Obj = computePileInAction(c, s, 'U_A', 1);
  assert.deepEqual(Object.keys(d.movements), ['1']);
  assert.deepEqual(d.movements['1'], add(vec(1000, 400), mulS(vec(0, 1), 3 * PPI)));
  assert.ok(c.logs.some((l) => l.includes('Pile-in model m1 already in base contact')));
});

test('PILE_IN: nothing to do -> "pile in (all models holding position)"; unknown unit', () => {
  const a = unit('U_A', 1, 'Assault Squad', [model('m1', 400, 400)]);
  const s = board([a]);
  const c = ctxFor(s);
  assert.equal(computePileInAction(c, s, 'U_A', 1)._ai_description, 'Assault Squad pile in (all models holding position)');
  assert.deepEqual(computePileInAction(c, s, 'U_NOPE', 1),
    { type: 'PILE_IN', unit_id: 'U_NOPE', actor_unit_id: 'U_NOPE', movements: {}, _ai_description: 'Pile in (unit not found)' });
});

test('PILE_IN: attached character moves with its bodyguard, keyed "<char>:<index>"', () => {
  const bg = unit('U_BG', 1, 'Bodyguard', [model('m1', 400, 400)], { attachment_data: { attached_characters: ['U_CH'] } });
  const ch = unit('U_CH', 1, 'Captain', [model('c1', 300, 400)], { attached_to: 'U_BG' });
  const e = unit('U_E', 2, 'Boyz', [model('e1', 400, 520), model('e2', 300, 520)]);
  const s = board([bg, ch, e]);
  const c = ctxFor(s);
  const d: Obj = computePileInAction(c, s, 'U_BG', 1);
  assert.deepEqual(Object.keys(d.movements).sort(), ['0', 'U_CH:0']);
  assert.equal(d._ai_description, 'Bodyguard piles in toward enemy (2 models moved)');
  assert.ok(c.logs.includes("AIDecisionMaker: 19.03 attached U_CH contributes 1 model move(s) to U_BG's move"));
});

test('Custodes step window: CUS11E_SELECT_PILE_IN_UNIT first, then the move', () => {
  const a = unit('U_A', 1, 'Custodian Guard', [model('m1', 400, 400)]);
  const e = unit('U_E', 2, 'Boyz', [model('e1', 400, 520)]);
  const s = board([a, e]);
  const open = ctxFor(s, { playerHasWindowStratagem: () => true, cus11eStepUnitAsked: () => false });
  assert.deepEqual(decideFight(open, s, [{ type: 'PILE_IN', unit_id: 'U_A' }], 1),
    { type: 'CUS11E_SELECT_PILE_IN_UNIT', unit_id: 'U_A', player: 1, _ai_description: 'U_A selected to pile in' });
  assert.deepEqual(cus11eAiStepSelect(open, 'consolidate', 'U_A', 1),
    { type: 'CUS11E_SELECT_CONSOLIDATION_UNIT', unit_id: 'U_A', player: 1, _ai_description: 'U_A selected to consolidate' });
  const asked = ctxFor(s, { playerHasWindowStratagem: () => true, cus11eStepUnitAsked: () => true });
  assert.equal(decideFight(asked, s, [{ type: 'PILE_IN', unit_id: 'U_A' }], 1).type, 'PILE_IN');
  // Not in the fight phase (no phase_state.fight): {} as Godot's has_method gate.
  const noPhase = ctxFor(s, { playerHasWindowStratagem: () => true });
  assert.deepEqual(cus11eAiStepSelect(noPhase, 'pile_in', 'U_A', 1), {});
  // Codex-free default: no window stratagem.
  assert.deepEqual(cus11eAiStepSelect(ctxFor(s), 'pile_in', 'U_A', 1), {});
});

// ---------------------------------------------------------------- attacks

test('ASSIGN_ATTACKS: picks the engaged target and the weapon id; T12-3 retry break', () => {
  const a = unit('U_A', 1, 'Assault Squad', [model('m1', 400, 400), model('m2', 440, 400)]);
  const near = unit('U_NEAR', 2, 'Gretchin', [model('g1', 400, 400 + 2 * R32 + 10, { wounds: 1, current_wounds: 1 })], {
    meta: { name: 'Gretchin', display_name: 'Gretchin', points: 40, keywords: ['INFANTRY'], stats: { toughness: 2, save: 7, wounds: 1, strength: 2 }, weapons: [], abilities: [] },
  });
  const far = unit('U_FAR', 2, 'Boyz', [model('b1', 1400, 1400)]);
  const s = board([a, near, far]);
  const c = ctxFor(s);
  const d: Obj = decideFight(c, s, [{ type: 'ASSIGN_ATTACKS_UI', unit_id: 'U_A' }], 1);
  assert.equal(d.type, 'ASSIGN_ATTACKS');
  assert.equal(d.target_id, 'U_NEAR');
  assert.equal(d.weapon_id, 'power_sword_melee');
  // 3 A x 2 models x 4/6 hit x 5/6 wound (S5 vs T2) x 1 unsaved (no save), D1 -> 3.3 vs 1 HP
  assert.equal(d._ai_description, 'Assault Squad fights Gretchin with Power sword — expected 3.3 melee dmg vs 1 HP');
  assert.equal(c.mem.caches.decisionRecords.length, 1);
  assert.equal(c.mem.caches.decisionRecords[0].decision_type, 'fight');
  const coord = c.mem.caches.fightCoordination.get('U_NEAR') as Obj;
  assert.deepEqual(coord.attacker_ids, ['U_A']);
  assert.ok(Math.abs(coord.total_dealt_dmg - 3 * 2 * (4 / 6) * (5 / 6)) < 1e-12);
  // Retries: the 2nd ASSIGN_ATTACKS_UI still assigns, the 3rd breaks the loop.
  assert.equal(decideFight(c, s, [{ type: 'ASSIGN_ATTACKS_UI', unit_id: 'U_A' }], 1).type, 'ASSIGN_ATTACKS');
  assert.deepEqual(decideFight(c, s, [{ type: 'ASSIGN_ATTACKS_UI', unit_id: 'U_A' }], 1),
    { type: 'SKIP_UNIT', unit_id: 'U_A', _ai_description: 'Skip U_A (attacks unassignable)' });
  assert.equal(c.mem.caches.fightAttackRetryCount.has('U_A'), false);
});

test('ASSIGN_ATTACKS: no engaged enemy -> SKIP_UNIT (11e); attached leader resolves to its bodyguard', () => {
  const a = unit('U_A', 1, 'Assault Squad', [model('m1', 400, 400)]);
  const far = unit('U_FAR', 2, 'Boyz', [model('b1', 1400, 1400)]);
  const s1 = board([a, far]);
  assert.deepEqual(assignFightAttacks(ctxFor(s1), s1, 'U_A', 1),
    { type: 'SKIP_UNIT', unit_id: 'U_A', _ai_description: 'Assault Squad has no enemies in engagement range — activation ends' });

  const boss = unit('U_BOSS', 2, 'Warboss', [model('w1', 400, 400 + 2 * R32 + 5)], { attached_to: 'U_BOYZ' });
  boss.meta.keywords = ['INFANTRY', 'CHARACTER'];
  const boyz = unit('U_BOYZ', 2, 'Boyz', [model('b1', 400, 700)], { attachment_data: { attached_characters: ['U_BOSS'] } });
  const s2 = board([a, boss, boyz]);
  const d: Obj = assignFightAttacks(ctxFor(s2), s2, 'U_A', 1);
  assert.equal(d.type, 'ASSIGN_ATTACKS');
  assert.equal(d.target_id, 'U_BOYZ');
});

// ---------------------------------------------------------------- fight order

test('SELECT_FIGHTER: plan order, UNIT-ORDER card, decision record, description', () => {
  // U_A1 can wipe a 1-model Gretchin; U_A2 faces a tough Boss it barely scratches.
  const a1 = unit('U_A1', 1, 'Assault Alpha', [model('m1', 400, 400), model('m2', 440, 400)], { flags: { is_engaged: true } });
  const a2 = unit('U_A2', 1, 'Assault Beta', [model('n1', 1200, 400)], { flags: { is_engaged: true } });
  const g = unit('U_G', 2, 'Gretchin', [model('g1', 400, 400 + 2 * R32 + 10, { wounds: 1, current_wounds: 1 })], {
    meta: { name: 'Gretchin', display_name: 'Gretchin', points: 40, keywords: ['INFANTRY'], stats: { toughness: 2, save: 7, wounds: 1 }, weapons: [], abilities: [] },
  });
  const boss = unit('U_BOSS', 2, 'Boss', [model('b1', 1200, 400 + 2 * R32 + 10, { wounds: 8, current_wounds: 8 })], {
    meta: { name: 'Boss', display_name: 'Boss', points: 120, keywords: ['INFANTRY'], stats: { toughness: 6, save: 2, wounds: 8 }, weapons: [], abilities: [] },
  });
  const s = board([a2, a1, g, boss]);
  const c = ctxFor(s);
  const offers = [{ type: 'SELECT_FIGHTER', unit_id: 'U_A2', player: 1 }, { type: 'SELECT_FIGHTER', unit_id: 'U_A1', player: 1 }];
  const d: Obj = decideFight(c, s, offers, 1);
  assert.equal(d.type, 'SELECT_FIGHTER');
  assert.equal(d.unit_id, 'U_A1');
  assert.equal(d._ai_description, 'Assault Alpha fights — expected 3.3 melee dmg vs Gretchin (1 HP)');
  assert.deepEqual(c.mem.caches.fightOrderPlan.get(1), ['U_A2'], 'the chosen unit is consumed from the plan');
  const s1 = c.mem.persist.fightOrderScores.get('U_A1') as Obj;
  const s2 = c.mem.persist.fightOrderScores.get('U_A2') as Obj;
  assert.ok(s1.score > s2.score);
  assert.ok(c.logs.includes('AIDecisionMaker: T7-46 fight order optimization — selected Assault Alpha over offered U_A2'));
  assert.ok(c.mem.caches.thinkingSteps[0] === 'Fight activation order: Assault Alpha, Assault Beta');
  const order = c.mem.persist.lastUnitOrder as Obj;
  assert.deepEqual(order.order.map((e: Obj) => e.unit_id), ['U_A1', 'U_A2']);
  assert.match(order.first_reason, /^it has the highest fight-order priority \(\d+\.\d vs \d+\.\d for Assault Beta\)$/);
  const rec = c.mem.caches.decisionRecords.at(-1)!;
  assert.equal(rec.decision_type, 'fight_order');
  assert.equal(rec.candidates[rec.chosen_index].key, 'U_A1');
  assert.equal(rec.context.source, 'fight order plan');
  // The plan is built once per phase: the next offer takes the remaining unit.
  const d2: Obj = decideFight(c, s, [{ type: 'SELECT_FIGHTER', unit_id: 'U_A2', player: 1 }], 1);
  assert.equal(d2.unit_id, 'U_A2');
  assert.deepEqual(c.mem.caches.fightOrderPlan.get(1), []);
});

test('SELECT_FIGHTER: a focused suggestion wins; a proactive stratagem re-queues the pick', () => {
  const a1 = unit('U_A1', 1, 'Assault Alpha', [model('m1', 400, 400)], { flags: { is_engaged: true } });
  const e = unit('U_E', 2, 'Boyz', [model('e1', 400, 400 + 2 * R32 + 10)]);
  const s = board([a1, e]);
  const strat = { type: 'USE_STRATAGEM', stratagem_id: 'x', _ai_description: 'strat' };
  const c = ctxFor(s, { evaluateProactiveFactionStratagems: () => strat });
  const d: Obj = decideFight(c, s, [{ type: 'SELECT_FIGHTER', unit_id: 'U_A1', player: 1 }], 1);
  assert.deepEqual(d, strat);
  assert.deepEqual(c.mem.caches.fightOrderPlan.get(1), ['U_A1'], 're-queued at the front');
  const c2 = ctxFor(s);
  c2.mem.persist.suggestFocusUnitId = 'U_A1';
  assert.equal(decideFight(c2, s, [{ type: 'SELECT_FIGHTER', unit_id: 'U_A1', player: 1 }], 1).unit_id, 'U_A1');
  assert.ok(c2.logs.includes('AIDecisionMaker: [UNIT-ORDER] suggestion focused on fighter U_A1'));
});

test('_build_fight_order: unscored units and the single-unit reason', () => {
  const c = ctxFor(board([]));
  const s = board([unit('U_A', 1, 'Alpha', [])]);
  const one: Obj = buildFightOrder(c, s, [], ['U_A'], 'U_A');
  assert.deepEqual(one, {
    order: [{ unit_id: 'U_A', name: 'Alpha', action: 'fight', target: '', tag: 'not in the fight plan' }],
    first_reason: 'it is the only unit that can fight now', focused: false, first_label: 'Fighting next', verb: 'fight with',
  });
  c.mem.persist.fightOrderScores.set('U_A', { score: 4.25, terms: {} });
  const two: Obj = buildFightOrder(c, s, [], ['U_A', 'U_B'], 'U_A');
  assert.equal(two.order[0].tag, 'priority 4.2');
  assert.equal(two.first_reason, "it is first in the AI's fight-order plan");
});

// ---------------------------------------------------------------- consolidation

test('CONSOLIDATE: engagement mode when an enemy is within 3"', () => {
  const a = unit('U_A', 1, 'Assault Squad', [model('m1', 400, 400)]);
  const e = unit('U_E', 2, 'Boyz', [model('e1', 400, 400 + 2 * R32 + 2 * PPI)]);
  const s = board([a, e]);
  const c = ctxFor(s);
  assert.equal(determineAiConsolidateMode(c, s, a, 1), 'ENGAGEMENT');
  const d: Obj = decideFight(c, s, [{ type: 'CONSOLIDATE', unit_id: 'U_A' }], 1);
  assert.equal(d.type, 'CONSOLIDATE');
  assert.equal(d._ai_description, 'Assault Squad consolidates toward enemy (1 models moved)');
  // Wrap: the first wrap angle (approach + PI) that is free and in reach; ends at base-to-base distance.
  const m = d.movements['0'];
  assert.ok(Math.abs(dist(m, vec(400, 400 + 2 * R32 + 2 * PPI)) - (2 * R32 + 0.5)) < 1e-3, JSON.stringify(m));
});

test('CONSOLIDATE: objective mode toward the selected objective (named like the board)', () => {
  const a = unit('U_A', 1, 'Assault Squad', [model('m1', 880, 1080)]);
  const obj = { id: 'obj_center', designation: 'expansion', position: { x: 880, y: 1200 }, radius_mm: 40 };
  const s = board([a], [obj]);
  const c = ctxFor(s);
  assert.equal(determineAiConsolidateMode(c, s, a, 1), 'OBJECTIVE');
  const d: Obj = computeConsolidateAction(c, s, 'U_A', 1);
  assert.equal(d._ai_description, 'Assault Squad consolidates toward CENTER (1 models moved)');
  assert.equal(d.chosen_objective, 'obj_center');
  assert.deepEqual(d.movements['0'], vec(880, 1080 + 3 * PPI));
});

test('CONSOLIDATE: nothing within 3" holds; AIRCRAFT skips', () => {
  const a = unit('U_A', 1, 'Assault Squad', [model('m1', 400, 400)]);
  const s = board([a], [{ id: 'obj_center', position: { x: 1500, y: 1500 } }]);
  const c = ctxFor(s);
  assert.equal(determineAiConsolidateMode(c, s, a, 1), 'NONE');
  assert.equal(computeConsolidateAction(c, s, 'U_A', 1)._ai_description, 'Assault Squad consolidates (all models holding position)');
  const jet = unit('U_J', 1, 'Dakkajet', [model('j1', 400, 400)]);
  jet.meta.keywords = ['AIRCRAFT'];
  const s2 = board([jet]);
  assert.deepEqual(computeConsolidateAction(ctxFor(s2), s2, 'U_J', 1),
    { type: 'CONSOLIDATE', unit_id: 'U_J', movements: {}, _ai_description: 'Dakkajet skips consolidation (AIRCRAFT)' });
});

// ---------------------------------------------------------------- sweeping advance / acrobatic escape

test('Sweeping Advance: Fall Back away from the nearest enemy; Normal Move keeps the (0, 0) objective defect', () => {
  const a = unit('U_A', 1, 'Assault Squad', [model('m1', 400, 400)]);
  const e = unit('U_E', 2, 'Boyz', [model('e1', 400, 500)]);
  const s = board([a, e], [{ id: 'obj_center', position: { x: 880, y: 1200 } }]);
  const c = ctxFor(s);
  const fb: Obj = decideFight(c, s, [{ type: 'SWEEPING_ADVANCE', unit_id: 'U_A', in_engagement: true, move_distance: 6.0 }], 1);
  assert.equal(fb._ai_description, 'Assault Squad uses Sweeping Advance — Fall Back (6")');
  assert.deepEqual(fb.movements, { '0': add(vec(400, 400), mulS(vec(0, -1), 6.0)) });
  // GODOT DEFECT (AI2-F1): objectives are read from top-level x / y, i.e. (0, 0).
  const nm: Obj = computeSweepingAdvanceAction(c, s, 'U_A', 1, false, 6.0);
  const dir = normalized(sub(vec(0, 0), vec(400, 400)));
  assert.deepEqual(nm.movements, { '0': add(vec(400, 400), mulS(dir, 6.0)) });
  assert.equal(nm._ai_description, 'Assault Squad uses Sweeping Advance — Normal Move toward objective (6")');
  const ae: Obj = decideFight(c, s, [{ type: 'ACROBATIC_ESCAPE', unit_id: 'U_A', move_distance: 4 }], 1);
  assert.equal(ae._ai_description, 'Assault Squad uses Acrobatic Escape — Fall Back (D6 = 4")');
  assert.equal(ae.type, 'ACROBATIC_ESCAPE');
});

test('AI2-F2 fixed: the consolidation wrap tries the real far side of the enemy first', () => {
  // one model 1.5" from a lone enemy model straight below it: Godot's first slot (approach + PI, measured from the
  // ENEMY) is the near side, the side facing the mover; fixed, the first slot is beyond the enemy
  const a = unit('U_A', 1, 'Assault Squad', [model('m1', 400, 440)], { flags: { has_fought: true } });
  const e = unit('U_E', 2, 'Boyz', [model('e1', 400, 500)]);
  const s = board([a, e], [{ id: 'obj_center', position: { x: 880, y: 1200 } }]);
  const fixedEngine = createContext({ registry: new PhaseRegistry([]) });
  withGodotDefectsFixed(fixedEngine as never, 'AI2-F2');
  const fixedAct: Obj = computeConsolidateAction(ctxFor(s, {}, fixedEngine), s, 'U_A', 1);
  const faithfulAct: Obj = computeConsolidateAction(ctxFor(s), s, 'U_A', 1);
  const fx = fixedAct.movements['0'];
  const fy = faithfulAct.movements['0'];
  assert.ok(fx && fy, JSON.stringify([fixedAct, faithfulAct]));
  assert.ok(fx.y > 500, `fixed: the model ends beyond the enemy (y ${fx.y})`);
  assert.ok(fy.y < 500, `faithful: the near side (y ${fy.y})`);
});

test('AI2-F4 fixed: Sweeping Advance and Acrobatic Escape move their distance in inches (x 40 px), not px', () => {
  const a = unit('U_A', 1, 'Assault Squad', [model('m1', 400, 400)]);
  const e = unit('U_E', 2, 'Boyz', [model('e1', 400, 500)]);
  const s = board([a, e], [{ id: 'obj_center', position: { x: 880, y: 1200 } }]);
  const fixedEngine = createContext({ registry: new PhaseRegistry([]) });
  withGodotDefectsFixed(fixedEngine as never, 'AI2-F4');
  const c = ctxFor(s, {}, fixedEngine);
  const moved = (act: Obj): number => dist(vec(400, 400), act.movements['0'] as never);
  // Fall Back 6" straight away from the enemy (up): 240 px; faithful (Godot) moves 6 px
  const fb: Obj = computeSweepingAdvanceAction(c, s, 'U_A', 1, true, 6.0);
  assert.deepEqual(fb.movements['0'], add(vec(400, 400), mulS(vec(0, -1), 240.0)));
  assert.equal(Math.round(moved(computeSweepingAdvanceAction(ctxFor(s), s, 'U_A', 1, true, 6.0))), 6);
  // Normal Move 6" toward obj_center's (0, 0) (AI2-F1 still faithful here), capped at the objective: 240 px
  const nm: Obj = computeSweepingAdvanceAction(c, s, 'U_A', 1, false, 6.0);
  assert.ok(Math.abs(moved(nm) - 240.0) < 1e-6, String(moved(nm)));
  // the cap: an objective 2" away ends the move on it
  const s2 = board([a, e], [{ id: 'obj_near', x: 400, y: 320 }]);
  const near: Obj = computeSweepingAdvanceAction(ctxFor(s2, {}, fixedEngine), s2, 'U_A', 1, false, 6.0);
  assert.ok(Math.abs(near.movements['0'].x - 400) < 1e-6 && Math.abs(near.movements['0'].y - 320) < 1e-6, JSON.stringify(near.movements));
  // Acrobatic Escape D6 = 4": 160 px away from the enemy
  const ae: Obj = computeAcrobaticEscapeAction(c, s, 'U_A', 1, 4);
  assert.deepEqual(ae.movements['0'], add(vec(400, 400), mulS(vec(0, -1), 160.0)));
});

test('AI2-F1 fixed: the Sweeping Advance Normal Move heads for the nearest objective (its `position`), not (0, 0)', () => {
  const a = unit('U_A', 1, 'Assault Squad', [model('m1', 400, 400), model('m2', 440, 400)]);
  const e = unit('U_E', 2, 'Boyz', [model('e1', 400, 900)]);
  const near = { x: 600, y: 300 };
  const s = board([a, e], [{ id: 'obj_center', position: { x: 880, y: 1200 } }, { id: 'obj_nml_1', position: near }]);
  const fixedEngine = createContext({ registry: new PhaseRegistry([]) });
  withGodotDefectsFixed(fixedEngine as never, 'AI2-F1');
  const nm: Obj = computeSweepingAdvanceAction(ctxFor(s, {}, fixedEngine), s, 'U_A', 1, false, 6.0);
  for (const [k, from] of [['0', vec(400, 400)], ['1', vec(440, 400)]] as const) {
    const dir = normalized(sub(vec(near.x, near.y), from));
    assert.deepEqual(nm.movements[k], add(from, mulS(dir, 6.0)), `model ${k} moves toward the nearer objective`);
  }
  // faithful (Godot): both objectives read as (0, 0)
  const faithful: Obj = computeSweepingAdvanceAction(ctxFor(s), s, 'U_A', 1, false, 6.0);
  assert.deepEqual(faithful.movements['0'], add(vec(400, 400), mulS(normalized(sub(vec(0, 0), vec(400, 400))), 6.0)));
});
