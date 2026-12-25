// The asserts of the Godot tests named in checklist item 2.7, ported 1:1 (11th
// edition only, plan §10.1: the 10e branches of these tests are not ported):
//   40k/tests/test_iss040_move_types.gd, test_iss049_charge_11e.gd,
//   test_iss050_fight_phase_11e.gd, test_iss043_battleshock_11e.gd,
//   test_iss042_coherency_11e.gd, unit/test_pivot_cost.gd (the rules part; the
//   APPLY_PIVOT_COST / RESET / UNDO actions are the Movement phase, item 2.12),
//   unit/test_charge_direction_constraint.gd, test_b2b_rules_standalone_check.gd.
// Asserts that drive phases (CommandPhase BATTLE_SHOCK_TEST, StratagemManager)
// belong to items 2.11 / 2.8 and are listed as not ported below.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engagementDeps } from '../src/rules/targeting-deps.ts';
import { createTargetingMemo } from '../src/rules/visibility.ts';

// O's real EngagementDeps (src/rules/targeting-deps.ts), codex-free visibility.
const godotEngagementDeps = engagementDeps({ memo: createTargetingMemo() });
import { CodexHooks } from '../src/codex/hooks.ts';
import { createContext } from '../src/engine/context.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import { GodotRng } from '../src/rng/index.ts';
import { allMoveTypeIds, availableMoveTypes, getMoveType, selectableDistanceCeiling } from '../src/rules/movetypes/index.ts';
import type { ConsolidationMove, MoveEnv, PileInMove } from '../src/rules/movetypes/index.ts';
import { pivotValueForUnit, fightPivotCostForModel } from '../src/rules/movement.ts';
import { validateChargeDirectionConstraint, validateChargePaths, validateBaseToBasePossible } from '../src/rules/charge.ts';
import { emptySequencer, nextSelection, peekSelection, selectToFight, afterFightResolved, sequencerBegin } from '../src/rules/fight-sequencer.ts';
import { checkUnitCoherency, checkAttachedUnitCoherency, coherencyGroupIds, enforceCoherency11e } from '../src/rules/coherency.ts';
import { leadershipRoll, battleshockTestRequired, battleshockOutcome } from '../src/rules/battleshock.ts';
import { applyStateChanges } from '../src/core/index.ts';
import { isWithinCoherency } from '../src/geometry/index.ts';

type Dict = { [key: string]: any };

function envOf(state: Dict = {}): MoveEnv {
  return { ctx: createContext({ registry: new PhaseRegistry(), codex: new CodexHooks() }), state, eng: godotEngagementDeps };
}

// ─────────────────────────────────────────── test_iss040_move_types ──

function board040(gapInches: number, shocked = false): Dict {
  const radiusPx = ((32.0 / 25.4) * 40.0) / 2.0;
  const centerDist = gapInches * 40.0 + 2.0 * radiusPx;
  return {
    units: {
      U_ME: {
        id: 'U_ME', owner: 1, flags: { battle_shocked: shocked }, meta: { keywords: ['INFANTRY'], stats: { move: 6, leadership: 7 } },
        models: [
          { id: 'm0', alive: true, base_mm: 32, base_type: 'circular', position: { x: 300, y: 300 } },
          { id: 'm1', alive: true, base_mm: 32, base_type: 'circular', position: { x: 340, y: 300 } },
        ],
      },
      U_FOE: { id: 'U_FOE', owner: 2, flags: {}, meta: { keywords: ['INFANTRY'], stats: { move: 6 } }, models: [{ id: 'e0', alive: true, base_mm: 32, base_type: 'circular', position: { x: 300 + centerDist, y: 300 } }] },
    },
    meta: {},
  };
}

test('test_iss040_move_types (11e)', () => {
  const env = envOf();
  assert.ok(allMoveTypeIds().length >= 4 && getMoveType('advance') !== null && getMoveType('ingress') !== null, 'registry has the foundational types');
  const far = board040(6.0);
  const near = board040(0.5);
  assert.deepEqual(availableMoveTypes(env, 'U_ME', far), ['remain_stationary', 'normal', 'advance'], 'unengaged: stationary/normal/advance');
  assert.deepEqual(availableMoveTypes(env, 'U_ME', near), ['remain_stationary', 'fall_back'], 'engaged: stationary + fall back only');
  const adv = getMoveType('advance')!;
  const ctx = adv.beforeMoving(env, 'U_ME', far, new GodotRng(7), {});
  assert.ok(ctx.advance_roll >= 1 && ctx.advance_roll <= 6, 'advance roll is a D6');
  assert.equal(adv.beforeMoving(env, 'U_ME', far, new GodotRng(7), {}).advance_roll, ctx.advance_roll, 'deterministic with seed');
  assert.equal(adv.maxDistanceInches(env, far.units.U_ME, ctx), 6.0 + ctx.advance_roll, 'max distance = M + roll');
  assert.ok(adv.afterMovingEffects(env, 'U_ME', ctx).some((f) => String(f.path).includes('cannot_start_action')), '11e advance blocks starting actions');
  const fb = getMoveType('fall_back')!;
  assert.deepEqual(fb.modeIds(), ['ordered_retreat', 'desperate_escape'], '11e: two modes in assessment order');
  let sel = fb.selectMode(env, 'U_ME', near);
  assert.ok(sel.mode === 'ordered_retreat' && sel.mandatory === false && sel.available.length === 2, 'unshocked: ordered retreat default, not mandatory');
  const nearShocked = board040(0.5, true);
  sel = fb.selectMode(env, 'U_ME', nearShocked);
  assert.ok(sel.mode === 'desperate_escape' && sel.mandatory === true, 'battle-shocked: desperate escape mandatory');
  const de = fb.beforeMoving(env, 'U_ME', nearShocked, new GodotRng(3), { mode: 'desperate_escape' });
  assert.equal(de.hazard.rolls.length, 2, 'one hazard roll per model');
  assert.ok(de.can_move_through_enemies, 'desperate escape: may move through enemies');
  assert.ok(fb.afterMovingEffects(env, 'U_ME', { mode: 'desperate_escape' }).some((f) => String(f.path).includes('pending_battleshock_roll')), 'follow-up battle-shock roll');
  const nm = getMoveType('normal')!;
  assert.ok(!nm.afterMovingConditions(env, 'U_ME', near, {}).ok, 'normal move ending engaged is VOID');
  assert.ok(nm.afterMovingConditions(env, 'U_ME', far, {}).ok, 'normal move ending unengaged + coherent is valid');
  const split = board040(6.0);
  split.units.U_ME.models[1].position = { x: 900, y: 900 };
  assert.ok(!nm.afterMovingConditions(env, 'U_ME', split, {}).ok, 'coherency is a universal end condition');
  assert.ok(getMoveType('remain_stationary')!.afterMovingConditions(env, 'U_ME', split, {}).ok, 'remain stationary skips end-of-move checks');
});

// ─────────────────────────────────────────── test_iss049_charge_11e ──

function board049(): Dict {
  const m = (id: string, x: number, y: number): Dict => ({ id, alive: true, base_mm: 32, base_type: 'circular', position: { x, y } });
  return {
    units: {
      U_CHG: { id: 'U_CHG', owner: 1, flags: {}, meta: { keywords: ['INFANTRY'], stats: { move: 6 } }, models: [m('m0', 400, 400)] },
      U_A: { id: 'U_A', owner: 2, flags: {}, meta: { keywords: ['INFANTRY'], stats: {} }, models: [m('a0', 400 + 5 * 40 + 50, 400)] },
      U_B: { id: 'U_B', owner: 2, flags: {}, meta: { keywords: ['INFANTRY'], stats: {} }, models: [m('b0', 400, 400 + 8 * 40 + 50)] },
      U_C: { id: 'U_C', owner: 2, flags: {}, meta: { keywords: ['INFANTRY'], stats: {} }, models: [m('c0', 400 + 20 * 40, 400)] },
    },
    meta: {},
  };
}

test('test_iss049_charge_11e', () => {
  const env = envOf();
  const chg = getMoveType('charge')!;
  assert.ok(chg.eligible(env, 'U_CHG', board049()).eligible, 'within 12" of an enemy, unengaged: eligible');
  let b = board049();
  b.units.U_CHG.flags.advanced = true;
  assert.ok(!chg.eligible(env, 'U_CHG', b).eligible, 'advanced: not eligible');
  b = board049();
  b.units.U_CHG.flags.fell_back = true;
  assert.ok(!chg.eligible(env, 'U_CHG', b).eligible, 'fell back: not eligible');
  b = board049();
  b.units.U_A.models[0].position = { x: 400 + 20 * 40, y: 800 };
  b.units.U_B.models[0].position = { x: 400, y: 400 + 20 * 40 };
  assert.ok(!chg.eligible(env, 'U_CHG', b).eligible, 'no enemy within 12": not eligible');
  b = board049();
  let seed = -1;
  for (let i = 0; i < 200; i++) {
    const d = new GodotRng(i).rollD6(2);
    if (d[0] + d[1] === 7) {
      seed = i;
      break;
    }
  }
  const ctx = chg.beforeMoving(env, 'U_CHG', b, new GodotRng(seed), {});
  assert.ok(ctx.charge_roll === 7 && chg.maxDistanceInches(env, b.units.U_CHG, ctx) === 7.0, 'charge roll is 2D6 and IS the maximum distance');
  assert.deepEqual(ctx.selectable_targets, ['U_A'], 'pg-37: A selectable, B and C not');
  assert.ok(selectableDistanceCeiling(7.0) === 7.0 && selectableDistanceCeiling(14.0) === 12.0, 'ceiling is min(12, roll)');
  ctx.charge_targets = ['U_A'];
  assert.ok(!chg.afterMovingConditions(env, 'U_CHG', b, ctx).ok, 'not engaged with every target: VOID');
  b.units.U_CHG.models[0].position = { x: 400 + 5 * 40 + 20, y: 400 };
  assert.ok(chg.afterMovingConditions(env, 'U_CHG', b, ctx).ok, 'engaged with all targets, no non-targets: valid');
  b.units.U_B.models[0].position = { x: 400 + 5 * 40 + 60, y: 400 };
  assert.ok(!chg.afterMovingConditions(env, 'U_CHG', b, ctx).ok, 'engaged with a NON-target: VOID');
  assert.ok(chg.afterMovingEffects(env, 'U_CHG', ctx).some((f) => String(f.path).includes('fights_first')), 'chargers gain Fights First');
});

// ─────────────────────────────────────── test_iss050_fight_phase_11e ──

function u050(id: string, owner: number, x: number, y: number, flags: Dict = {}, n = 1, keywords = ['INFANTRY']): Dict {
  const models = [];
  for (let i = 0; i < n; i++) models.push({ id: `${id}_m${i}`, alive: true, wounds: 2, current_wounds: 2, base_mm: 32, base_type: 'circular', position: { x: x + i * 50, y } });
  return { id, owner, flags, meta: { name: id, keywords, stats: { toughness: 4, save: 4, wounds: 2 } }, models };
}
function pg41(): Dict {
  return {
    units: {
      RED_MONSTER: u050('RED_MONSTER', 1, 400, 400, { charged_this_turn: true, fights_first: true }, 1, ['MONSTER']),
      RED_SQUAD: u050('RED_SQUAD', 1, 400, 480, { charged_this_turn: true, fights_first: true }),
      BLUE_TRANSPORT: u050('BLUE_TRANSPORT', 2, 460, 440, {}, 1, ['VEHICLE', 'TRANSPORT']),
      BLUE_SQUAD: u050('BLUE_SQUAD', 2, 700, 440),
    },
    meta: {},
  };
}
const kill = (b: Dict, id: string): void => {
  for (const m of b.units[id].models) m.alive = false;
};

test('test_iss050_fight_phase_11e: pile in and consolidation', () => {
  const env = envOf();
  const pile = getMoveType('pile_in') as PileInMove;
  const cons = getMoveType('consolidation') as ConsolidationMove;
  let b = pg41();
  assert.ok(pile.eligible(env, 'RED_MONSTER', b).eligible, 'engaged unit eligible');
  assert.equal(pile.maxDistanceInches(), 3.0, 'max distance 3"');
  const b39 = pg41();
  kill(b39, 'BLUE_TRANSPORT');
  assert.ok(pile.eligible(env, 'RED_MONSTER', b39).eligible, 'pg-39: unengaged charger still eligible');
  assert.ok(!pile.eligible(env, 'BLUE_SQUAD', pg41()).eligible, 'unengaged non-charger not eligible');
  let ctx = pile.beforeMoving(env, 'RED_MONSTER', b, null, {});
  assert.deepEqual(ctx.pile_in_targets, ['BLUE_TRANSPORT'], 'engaged: every engaged enemy unit');
  b39.units.BLUE_SQUAD.models[0].position = { x: 560, y: 400 };
  ctx = pile.beforeMoving(env, 'RED_MONSTER', b39, null, {});
  assert.deepEqual(ctx.pile_in_targets, ['BLUE_SQUAD'], 'pg-39: targets within 5"');
  assert.ok(pile.modelMoveAllowed(env, 'RED_MONSTER', b39.units.RED_MONSTER.models[0], { x: 480, y: 400 }, b39, ctx).allowed, 'closer: allowed');
  assert.ok(!pile.modelMoveAllowed(env, 'RED_MONSTER', b39.units.RED_MONSTER.models[0], { x: 300, y: 400 }, b39, ctx).allowed, 'farther: refused');
  const bc = pg41();
  bc.units.RED_MONSTER.models[0].position = { x: 400, y: 440 };
  bc.units.BLUE_TRANSPORT.models[0].position = { x: 450, y: 440 };
  const ctxBc = pile.beforeMoving(env, 'RED_MONSTER', bc, null, {});
  assert.ok(!pile.modelMoveAllowed(env, 'RED_MONSTER', bc.units.RED_MONSTER.models[0], { x: 410, y: 440 }, bc, ctxBc).allowed, 'base-contact model cannot be moved');
  const ba = pg41();
  const ctxA = pile.beforeMoving(env, 'RED_MONSTER', ba, null, {});
  assert.ok(pile.afterMovingConditions(env, 'RED_MONSTER', ba, ctxA).ok, 'after: engaged unit passes');
  ba.units.RED_MONSTER.models[0].position = { x: 2000, y: 2000 };
  assert.ok(!pile.afterMovingConditions(env, 'RED_MONSTER', ba, ctxA).ok, 'after: ending unengaged VOIDS the move');
  b = pg41();
  b.units.RED_MONSTER.flags.was_eligible_to_fight = true;
  b.units.BLUE_SQUAD.flags.was_eligible_to_fight = true;
  assert.ok(cons.eligible(env, 'RED_MONSTER', b).eligible && !cons.eligible(env, 'BLUE_TRANSPORT', b).eligible, 'eligible iff it was eligible to fight');
  let sel = cons.selectMode(env, 'RED_MONSTER', b);
  assert.ok(sel.mode === 'ongoing' && sel.mandatory, 'engaged -> ONGOING');
  const be = pg41();
  be.units.BLUE_SQUAD.flags.was_eligible_to_fight = true;
  be.units.BLUE_SQUAD.models[0].position = { x: 400, y: 631 };
  sel = cons.selectMode(env, 'BLUE_SQUAD', be);
  assert.ok(sel.mode === 'engaging' && sel.mandatory, 'enemy within 3" -> ENGAGING');
  const bo = pg41();
  bo.units.RED_MONSTER.models[0].position = { x: 2000, y: 2000 };
  bo.units.RED_MONSTER.flags.was_eligible_to_fight = true;
  bo.board = { objectives: [{ id: 'obj1', position: { x: 2000, y: 2120 } }] };
  sel = cons.selectMode(env, 'RED_MONSTER', bo);
  assert.ok(sel.mode === 'objective' && sel.mandatory, 'pg-43: objective within 3" -> OBJECTIVE');
  const octx = cons.beforeMoving(env, 'RED_MONSTER', bo, null, {});
  assert.equal(octx.objective, 'obj1', 'objective context carries the marker');
  assert.ok(cons.modelMoveAllowed(env, 'RED_MONSTER', bo.units.RED_MONSTER.models[0], { x: 2000, y: 2080 }, bo, octx).allowed, 'ending within range allowed');
  assert.ok(!cons.modelMoveAllowed(env, 'RED_MONSTER', bo.units.RED_MONSTER.models[0], { x: 2000, y: 1900 }, bo, octx).allowed, 'moving away refused');
  bo.units.RED_MONSTER.models[0].position = { x: 2000, y: 2080 };
  assert.ok(cons.afterMovingConditions(env, 'RED_MONSTER', bo, octx).ok, 'objective AFTER: within range passes');
  const bn = pg41();
  bn.units.RED_MONSTER.models[0].position = { x: 2400, y: 2400 };
  bn.units.RED_MONSTER.flags.was_eligible_to_fight = true;
  assert.equal(cons.selectMode(env, 'RED_MONSTER', bn).mode, '', 'nothing within range: no mode');
  be.units.BLUE_SQUAD.models[0].position = { x: 400, y: 545 };
  assert.ok(cons.afterMovingConditions(env, 'BLUE_SQUAD', be, { mode: 'engaging', targets: ['RED_SQUAD'], started_engaged_with: [] }).ok, 'engaging AFTER passes');
  assert.deepEqual(cons.forcedFightsAfterEngaging(env, 'BLUE_SQUAD', be, {}), ['RED_SQUAD'], 'unfought engaged enemies become forced fights');
  assert.deepEqual(cons.forcedFightsAfterEngaging(env, 'BLUE_SQUAD', be, { RED_SQUAD: true }), [], 'already-fought not re-selected');
});

test('test_iss050_fight_phase_11e: the fight sequencer', () => {
  const env = envOf();
  let b = pg41();
  let s = sequencerBegin(env, b, 1);
  let r = nextSelection(env, s, b);
  s = r.state;
  assert.ok(r.selection.player === 1 && r.selection.step === 'fights_first' && r.selection.candidates.includes('RED_MONSTER'), 'active player selects first');
  let ft = selectToFight(env, s, 'RED_MONSTER', b);
  s = ft.state;
  assert.equal(ft.fight_type, 'normal', 'monster fights a NORMAL fight');
  kill(b, 'BLUE_TRANSPORT');
  r = nextSelection(env, s, b);
  s = r.state;
  assert.ok(r.selection.player === 1 && r.selection.step === 'fights_first', 'BLUE has no FF units -> RED selects again');
  assert.deepEqual(r.selection.candidates, ['RED_SQUAD']);
  ft = selectToFight(env, s, 'RED_SQUAD', b);
  s = ft.state;
  assert.equal(ft.fight_type, 'overrun', 'charge-survivor: OVERRUN fight');
  b.units.RED_SQUAD.models[0].position = { x: 660, y: 440 };
  r = nextSelection(env, s, b);
  s = r.state;
  assert.ok(r.selection.player === 2, 'newly engaged BLUE_SQUAD fights back');
  assert.deepEqual(r.selection.candidates, ['BLUE_SQUAD']);
  ft = selectToFight(env, s, 'BLUE_SQUAD', b);
  s = ft.state;
  assert.ok(ft.fight_types.includes('normal') && ft.fight_types.includes('overrun'), 'normal and overrun');
  assert.ok(nextSelection(env, s, b).selection.done, 'Fight step ends');

  b = pg41();
  for (const id of ['RED_MONSTER', 'RED_SQUAD']) {
    delete b.units[id].flags.fights_first;
    delete b.units[id].flags.charged_this_turn;
  }
  s = sequencerBegin(env, b, 1);
  r = nextSelection(env, s, b);
  s = r.state;
  assert.ok(r.selection.step === 'remaining' && r.selection.player === 1, 'no FF units: remaining with the active player');
  s = selectToFight(env, s, 'RED_MONSTER', b).state;
  r = nextSelection(env, s, b);
  s = r.state;
  assert.equal(r.selection.player, 2, 'alternation: BLUE next');
  s = selectToFight(env, s, 'BLUE_TRANSPORT', b).state;
  b.units.BLUE_SQUAD.flags.fights_first = true;
  b.units.BLUE_SQUAD.models[0].position = { x: 460, y: 520 };
  s = afterFightResolved(env, s, b);
  r = nextSelection(env, s, b);
  assert.equal(r.selection.step, 'fights_first', 'back to FF combats');
  assert.deepEqual(r.selection.candidates, ['BLUE_SQUAD']);

  b = pg41();
  s = sequencerBegin(env, b, 1);
  const p1 = peekSelection(env, s, b);
  const p2 = peekSelection(env, s, b);
  assert.deepEqual(p1, p2, 'peek is idempotent');
  const before = structuredClone(s);
  peekSelection(env, s, b);
  assert.deepEqual(s, before, 'peek does not mutate picker / step');
  const real = nextSelection(env, s, b).selection;
  assert.ok(p1.player === real.player && p1.step === real.step, 'peek matches next_selection');
  assert.deepEqual(p1.candidates, real.candidates);

  b = pg41();
  b.units.BLUE_SQUAD.models[0].position = { x: 460, y: 460 };
  s = sequencerBegin(env, b, 1);
  s = selectToFight(env, s, 'RED_MONSTER', b).state;
  s = selectToFight(env, s, 'RED_SQUAD', b).state;
  const peekRem = peekSelection(env, s, b);
  assert.ok(peekRem.step === 'remaining' && peekRem.player === 2, 'peek crosses FF -> remaining');
  assert.equal(s.step, 'fights_first', 'peek leaves step untouched');
  assert.deepEqual(emptySequencer().fought, {});
});

// ─────────────────────────────────────── test_iss043_battleshock_11e ──

test('test_iss043_battleshock_11e (rules part)', () => {
  const unit = { meta: { stats: { leadership: 7 } } };
  const r = leadershipRoll(unit, new GodotRng(5));
  assert.ok(r.dice.length === 2 && r.total === r.dice[0] + r.dice[1], '2 dice + total');
  assert.equal(r.threshold, 7, 'threshold from Ld');
  assert.equal(r.success, r.total >= 7, 'success iff total >= Ld');
  let pass = 0;
  for (let i = 0; i < 2000; i++) if (leadershipRoll(unit, new GodotRng(10000 + i)).success) pass++;
  assert.ok(Math.abs(pass / 2000 - 0.5833) < 0.04, `pass rate ~0.583 for Ld 7 (${pass / 2000})`);
  assert.equal(leadershipRoll({ meta: {} }, new GodotRng(1)).threshold, 7, 'default Ld 7');
  assert.ok(battleshockTestRequired(false, true, false), 'below half tests');
  assert.ok(battleshockTestRequired(false, false, true), 'AT half tests');
  assert.ok(battleshockTestRequired(true, false, false), 'already-shocked retests');
  assert.ok(!battleshockTestRequired(false, false, false), 'full-strength unshocked does not test');
  assert.equal(battleshockOutcome(true), false, 'pass -> not shocked');
  assert.equal(battleshockOutcome(false), true, 'fail -> shocked');
  // NOT ported here: StratagemManager.can_use_stratagem on a shocked unit (item 2.8) and the
  // CommandPhase BATTLE_SHOCK_TEST recovery flow (item 2.11).
});

// ─────────────────────────────────────── test_iss042_coherency_11e ──

const m042 = (id: string, xIn: number): Dict => ({ id, alive: true, base_mm: 32, base_type: 'circular', position: { x: 200 + xIn * 40.0, y: 200 } });

/** PhaseManager.run_turn_ending_hooks -> _enforce_coherency_11e: apply the diffs to `units`. */
function endOfTurn(state: Dict): void {
  applyStateChanges(state, enforceCoherency11e(state.units).diffs as Parameters<typeof applyStateChanges>[1]);
}

test('test_iss042_coherency_11e (11e)', () => {
  const split = [m042('a', 0.0), m042('b', 1.0), m042('c', 10.0), m042('d', 11.0)];
  assert.ok(!checkUnitCoherency({ models: split }).coherent, 'split unit INcoherent via the 9" envelope');
  const chain = [0, 1, 2, 3].map((i) => m042(`c${i}`, i * 2.5));
  assert.ok(checkUnitCoherency({ models: chain }).coherent, 'chain of 4 within the envelope');
  const longChain = [0, 1, 2, 3, 4, 5].map((i) => m042(`l${i}`, i * 2.4));
  let r = checkUnitCoherency({ models: longChain });
  assert.ok(!r.coherent && r.offenders.includes('l0') && r.offenders.includes('l5'), 'ends beyond 9": INcoherent');
  assert.ok(checkUnitCoherency({ models: [m042('solo', 0)] }).coherent, 'single model always coherent');

  const state: Dict = { units: { U_SPLIT: { id: 'U_SPLIT', owner: 1, flags: {}, meta: { name: 'Split', keywords: ['INFANTRY'], stats: {} }, models: [m042('k0', 0.0), m042('k1', 1.0), m042('k2', 12.0)] } } };
  endOfTurn(state);
  const u = state.units.U_SPLIT;
  assert.equal(u.models.filter((m: Dict) => m.alive !== false).length, 2, 'minimal removal');
  assert.ok(checkUnitCoherency(u).coherent);
  assert.ok(u.models[2].alive === false && Math.trunc(u.models[2].current_wounds) === 0, 'removed model destroyed');

  state.units = {
    U_GUARD: { id: 'U_GUARD', owner: 1, flags: {}, meta: { name: 'Custodian Guard', keywords: ['INFANTRY'], stats: {} }, attachment_data: { attached_characters: ['U_CHAMPION'] }, models: [m042('m1', 0.0), m042('m2', 1.2), m042('m3', 2.4), m042('m4', 3.6), m042('m5', 7.2)] },
    U_CHAMPION: { id: 'U_CHAMPION', owner: 1, flags: {}, attached_to: 'U_GUARD', meta: { name: 'Blade Champion', keywords: ['INFANTRY', 'CHARACTER'], stats: {} }, models: [m042('m1', 5.2)] },
  };
  const alone = checkUnitCoherency(state.units.U_GUARD);
  assert.ok(!alone.coherent && alone.offenders.includes('m5'), 'measured alone the bodyguard looks incoherent');
  assert.deepEqual(coherencyGroupIds('U_GUARD', state.units), ['U_GUARD', 'U_CHAMPION']);
  assert.deepEqual(coherencyGroupIds('U_CHAMPION', state.units), ['U_GUARD', 'U_CHAMPION']);
  const attached = checkAttachedUnitCoherency('U_GUARD', state.units);
  assert.ok(attached.coherent, '19.03: the character bridges the gap');
  assert.ok(attached.solo_offenders.includes('U_GUARD|m5') && !attached.merged_offenders.includes('U_GUARD|m5'), 'standalone reading still records m5');
  assert.equal(attached.model_count, 6, 'merges every component (5 + 1)');
  endOfTurn(state);
  assert.equal(state.units.U_GUARD.models.filter((m: Dict) => m.alive !== false).length, 5, 'nothing destroyed for a coherent Attached unit');
  state.units.U_GUARD.models[4] = m042('m5', 9.0);
  const stranded = checkAttachedUnitCoherency('U_GUARD', state.units);
  assert.ok(!stranded.coherent && stranded.offenders.length === 1 && stranded.offenders[0].unit_id === 'U_GUARD' && stranded.offenders[0].model_id === 'm5', 'stranded model is an offender');
  endOfTurn(state);
  assert.ok(state.units.U_GUARD.models[4].alive === false && state.units.U_GUARD.models[0].alive !== false && state.units.U_CHAMPION.models[0].alive !== false, 'only the stranded model removed');

  state.units = {
    U_MOB: { id: 'U_MOB', owner: 1, flags: {}, meta: { name: 'Boyz', keywords: ['INFANTRY'], stats: {} }, attachment_data: { attached_characters: ['U_WARBOSS'] }, models: [0, 1, 2, 3, 4, 5, 6].map((i) => m042(`b${i}`, i * 1.6)) },
    U_WARBOSS: { id: 'U_WARBOSS', owner: 1, flags: {}, attached_to: 'U_MOB', meta: { name: 'Warboss', keywords: ['INFANTRY', 'CHARACTER'], stats: {} }, models: [m042('m1', -1.4)] },
  };
  const mob = checkAttachedUnitCoherency('U_MOB', state.units);
  assert.ok(mob.merged_offenders.length > 0, 'leader off one end breaks the merged envelope');
  assert.ok(mob.coherent && mob.solo_offenders.length === 0, 'the mob is coherent on its own');
  endOfTurn(state);
  assert.equal(state.units.U_MOB.models.filter((m: Dict) => m.alive !== false).length, 7, 'whole mob alive');

  const tolGap = 2.0 + 1.26 + 0.05 * 0.6;
  const pair = { models: [m042('t0', 0.0), m042('t1', tolGap)] };
  const g = (m: Dict) => ({ base_mm: 32, base_type: 'circular' as const, position: { x: m.position.x / 40, y: m.position.y / 40 } });
  assert.equal(checkUnitCoherency(pair).coherent, isWithinCoherency(g(pair.models[0]), g(pair.models[1])), 'engine accepts what Measurement.is_within_coherency accepts');
  assert.ok(!checkUnitCoherency({ models: [m042('f0', 0.0), m042('f1', 5.0)] }).coherent, 'a clearly-too-far pair is incoherent');
});

// ─────────────────────────────────────────── unit/test_pivot_cost ──

test('unit/test_pivot_cost (11e rules part)', () => {
  // test_11e_rotation_is_free_for_every_base_type: every base type has a 0" pivot value at 11e.
  for (const m of [{ base_type: 'circular', base_mm: 32 }, { base_type: 'oval', base_mm: 60 }, { base_type: 'rectangular', base_mm: 100 }, { base_type: 'circular', base_mm: 100, flying_stem: true }]) {
    assert.equal(pivotValueForUnit({ meta: { keywords: ['VEHICLE'] }, models: [{ alive: true, ...m }] }), 0.0, `11e pivot value for ${JSON.stringify(m)}`);
  }
  // FightPhase._fight_pivot_cost_for_model keeps the 2" (GODOT DEFECT R1, copied as-is).
  assert.equal(fightPivotCostForModel({ meta: { keywords: ['INFANTRY'] } }, { base_type: 'oval' }), 2.0);
  assert.equal(fightPivotCostForModel({ meta: { keywords: ['VEHICLE'] } }, { base_type: 'circular', base_mm: 60, flying_stem: true }), 2.0);
  assert.equal(fightPivotCostForModel({ meta: { keywords: ['VEHICLE', 'AIRCRAFT'] } }, { base_type: 'oval' }), 0.0);
  assert.equal(fightPivotCostForModel({ meta: { keywords: ['INFANTRY'] } }, { base_type: 'circular', base_mm: 60, flying_stem: true }), 0.0);
  // NOT ported here: BEGIN_NORMAL_MOVE / APPLY_PIVOT_COST / RESET_UNIT_MOVE / UNDO_LAST_MODEL_MOVE (Movement phase, item 2.12).
});

// ───────────────────────────── unit/test_charge_direction_constraint ──

const mk = (id: string, x: number, y: number, alive = true): Dict => ({ id, alive, current_wounds: 1, wounds: 1, base_mm: 32, base_type: 'circular', position: { x, y } });
const unitOf = (owner: number, models: Dict[], keywords: string[] = []): Dict => ({ owner, models, meta: { name: `Test Unit (owner ${owner})`, keywords } });

test('unit/test_charge_direction_constraint', () => {
  const env = envOf();
  const dir = (units: Dict, paths: Dict, targets: string[]) => validateChargeDirectionConstraint(env, 'u1', paths, targets, { units });
  let r = dir({ u1: unitOf(1, [mk('m1', 0, 200)]), enemy1: unitOf(2, [mk('tm1', 400, 200)]) }, { m1: [[0, 200], [200, 200]] }, ['enemy1']);
  assert.ok(r.valid && r.errors.length === 0, 'closer passes');
  r = dir({ u1: unitOf(1, [mk('m1', 200, 200)]), enemy1: unitOf(2, [mk('tm1', 400, 200)]) }, { m1: [[200, 200], [100, 200]] }, ['enemy1']);
  assert.ok(!r.valid && r.errors.length === 1 && r.errors[0].includes('closer to at least one charge target'), 'away fails');
  r = dir({ u1: unitOf(1, [mk('m1', 200, 200)]), enemy1: unitOf(2, [mk('tm1', 400, 200)]) }, { m1: [[200, 200], [200, 100]] }, ['enemy1']);
  assert.ok(!r.valid, 'lateral fails');
  r = dir({ u1: unitOf(1, [mk('m1', 200, 200)]), enemy1: unitOf(2, [mk('tm1', 400, 200)]), enemy2: unitOf(2, [mk('tm2', 0, 200)]) }, { m1: [[200, 200], [250, 200]] }, ['enemy1', 'enemy2']);
  assert.ok(r.valid, 'closer to one of multiple targets');
  r = dir({ u1: unitOf(1, [mk('m1', 200, 200), mk('m2', 200, 250)]), enemy1: unitOf(2, [mk('tm1', 400, 200)]) }, { m1: [[200, 200], [300, 200]], m2: [[200, 250], [100, 250]] }, ['enemy1']);
  assert.ok(!r.valid && r.errors.length === 1 && r.errors[0].includes('m2'), 'mixed: only m2 fails');
  r = dir({ u1: unitOf(1, [mk('m1', 200, 200)]), enemy1: unitOf(2, [mk('tm1', 400, 200), mk('tm2', 200, 400)]) }, { m1: [[200, 200], [200, 300]] }, ['enemy1']);
  assert.ok(r.valid, 'closer to a different model of the target unit');
  let full = validateChargePaths(env, 'u1', ['enemy1'], 7, { m1: [[200, 200], [160, 200]] }, { units: { u1: unitOf(1, [mk('m1', 200, 200)]), enemy1: unitOf(2, [mk('tm1', 440, 200)]) } });
  assert.ok(!full.valid && full.reasons.some((x) => x.includes('closer to at least one charge target')), 'full validation includes the direction constraint');
  full = validateChargePaths(env, 'u1', ['enemy1'], 7, { m1: [[200, 200], [280, 200]] }, { units: { u1: unitOf(1, [mk('m1', 200, 200)]), enemy1: unitOf(2, [mk('tm1', 320, 200)]) } });
  assert.ok(!full.reasons.some((x) => x.includes('closer to at least one charge target')), 'no direction error when closer');
});

// ──────────────────────────────────── test_b2b_rules_standalone_check ──

test('test_b2b_rules_standalone_check (11e)', () => {
  const u = (owner: number, models: Dict[]): Dict => ({ owner, models, meta: { name: `Test Unit (owner ${owner})`, keywords: ['INFANTRY'] } });
  const terrain: Dict[] = [];
  const env = envOf({ board: { terrain_features: terrain } });
  const b2b = (paths: Dict, board: Dict, roll: number) => validateBaseToBasePossible(env, 'charger_unit', paths, ['target_unit'], board, roll);
  const one = (x: number, extra: Dict[] = []) => ({ units: { charger_unit: u(0, [mk('marine_1', 0, 0)]), target_unit: u(1, [...extra, mk('ork_1', x, 0)]) } });
  let r = b2b({ marine_1: [[0, 0], [120.0, 0]] }, one(170.4), 7);
  assert.ok(r.valid, 'model in b2b is valid');
  // Godot's asserts here ("could close but didn't is flagged", "error mentions within 1") FAIL
  // in Godot itself at 11e (run 2026-12-22): they expect the 10e 1" band, but the model ends
  // 1.5" from the target, which is engaged at 11e (2"). Ported as Godot's actual verdict.
  r = b2b({ marine_1: [[0, 0], [60.0, 0]] }, one(170.4), 7);
  assert.ok(r.valid && r.errors.length === 0, '11e: ending 1.5" away is already engaged (Godot verdict)');
  const board3 = { units: { charger_unit: u(0, [mk('marine_a', 0, 0), mk('marine_b', 0, 80)]), target_unit: u(1, [mk('ork_1', 300, 0), mk('ork_2', 300, 80)]) } };
  r = b2b({ marine_a: [[0, 0], [300 - 50.4, 0]], marine_b: [[0, 80], [150, 80]] }, board3, 10);
  assert.ok(!r.valid && r.errors.join().includes('marine_b'), 'second model flagged');
  r = b2b({ marine_a: [[0, 0], [300 - 50.4, 0]], marine_b: [[0, 80], [300 - 50.4, 80]] }, board3, 10);
  assert.ok(r.valid, 'both in contact valid');
  r = b2b({ marine_1: [[0, 0], [550.4 - 86.4, 0]] }, one(550.4), 12);
  assert.ok(r.valid, 'unreachable b2b: ER stop is valid');
  r = b2b({ marine_1: [[0, 0], [120.0, 0]], marine_2: [[-340, 0], [-60, 0]] }, { units: { charger_unit: u(0, [mk('marine_1', 0, 0), mk('marine_2', -340, 0)]), target_unit: u(1, [mk('ork_1', 170.4, 0)]) } }, 7);
  assert.ok(r.valid, 'mixed reachability valid');
  r = b2b({ marine_1: [[0, 0], [550.4 - 86.4, 0]] }, one(550.4, [mk('ork_dead', 60, 0, false)]), 12);
  assert.ok(r.valid, 'dead targets ignored');
  r = b2b({}, { units: { charger_unit: u(0, [mk('marine_1', 0, 0)]), target_unit: u(1, [mk('ork_1', 100, 0)]) } }, 7);
  assert.ok(r.valid, 'empty paths valid');
  r = b2b({ marine_1: [[0, 0], [170.4 - 58.4, 0]] }, one(170.4), 7);
  assert.ok(r.valid, 'within tolerance counts as close');
  const poly = [{ x: 200, y: -100 }, { x: 400, y: -100 }, { x: 400, y: 100 }, { x: 200, y: 100 }];
  terrain.push({ id: 'wall_ruin', type: 'ruins', polygon: poly, height_category: 'tall', walls: [{ start: { x: 170, y: -100 }, end: { x: 170, y: 100 } }], can_move_through: { INFANTRY: true, VEHICLE: false, MONSTER: false } });
  r = b2b({ marine_1: [[0, 0], [100.0, 0]] }, one(250.0), 4);
  assert.ok(!r.valid, '11e: engaged spot clear of the wall is demanded (11.04)');
  terrain.length = 0;
  terrain.push({ id: 'wall_ruin_near', type: 'ruins', polygon: poly, height_category: 'tall', walls: [{ start: { x: 140, y: -100 }, end: { x: 140, y: 100 } }], can_move_through: { INFANTRY: true, VEHICLE: false, MONSTER: false } });
  r = b2b({ marine_1: [[0, 0], [100.0, 0]] }, one(250.0), 4);
  assert.ok(r.valid, 'band spot on a wall is not demanded');
});
