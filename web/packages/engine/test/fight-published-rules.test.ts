// The Fight phase read model by model (published 11e text, quoted at each test). Every test plays the copied Godot
// behaviour (the profile without the id) and the fix; the fixed half fails without the repair.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Action } from '../src/core/index.ts';
import { godotDefectsWithout } from '../src/engine/defects.ts';
import type { GodotDefectId } from '../src/engine/defects.ts';
import { eligibleMeleeModelIndices } from '../src/rules/fight.ts';
import { selectToFight } from '../src/rules/fight-sequencer.ts';
import { checkConsolidationModelMove, consolidationContext } from '../src/phases/fight/preview.ts';
import { legalStrikes } from '../src/phases/fight/flow.ts';
import { onPhaseEnd } from '../src/stratagems/effects.ts';
import { fightGame } from './support/fight-harness.ts';
import type { FightGame, Obj } from './support/fight-harness.ts';

const ALL: GodotDefectId[] = ['CONSOLIDATE-CHOICE', 'CONSOLIDATE-OTHERWISE', 'EPIC-ONE-MODEL', 'FIGHT-CARRIER', 'FIGHT-CLOSEST', 'FIGHT-MODEL-IDS', 'FIGHT-MODEL-TARGET', 'FIGHT-MOVE-MODELS', 'FIGHT-MOVE-WALL', 'FIGHT-SECOND-RANK', 'FIGHT-SKIP'];
const CHOPPA = { name: 'Test Choppa', type: 'Melee', range: 'Melee', attacks: '2', weapon_skill: '2', strength: '4', ap: '0', damage: '1', special_rules: '' };
const CLAW = { ...CHOPPA, name: 'Test Claw', attacks: '5', strength: '8', damage: '3' };
const CHOPPA_ID = 'test_choppa_melee';

/** 32 mm models at these points (px, 40 = 1"; 2" between two bases: 130 px between centres). */
const unit = (id: string, owner: number, at: Array<[number, number]>, more: Obj = {}): Obj => {
  const { keywords = ['INFANTRY'], weapons = [CHOPPA], ...rest } = more;
  return { id, owner, status: 2, flags: {}, attached_to: null, attachment_data: { attached_characters: [] }, meta: { name: id, keywords, stats: { move: 6, toughness: 4, save: 6, wounds: 2 }, weapons },
    models: at.map(([x, y], i) => ({ id: `m${i + 1}`, alive: true, wounds: 2, current_wounds: 2, base_mm: 32, base_type: 'circular', position: { x, y } })), ...rest };
};
const units = (...us: Obj[]): Obj => Object.fromEntries(us.map((u) => [u.id, u]));

function game(us: Obj, fixed: boolean, more: Obj = {}): FightGame {
  const g = fightGame(us, { activePlayer: 1, battleRound: 2, ...more });
  if (fixed) {
    (g.state.meta as Obj).rules_profile = { fixed: ALL };
    (g.ctx.settings as Obj).godotDefects = godotDefectsWithout(...ALL);
  }
  return g;
}
/** SQUAD is selected to fight and has not struck yet. */
function striking(us: Obj, fixed: boolean): FightGame {
  const g = game(us, fixed);
  g.live((rt) => {
    rt.L.active_fighter_id = 'SQUAD';
    if (rt.L.sequencer_11e !== null) rt.L.sequencer_11e = selectToFight(rt.moveEnv, rt.L.sequencer_11e, 'SQUAD', rt.state).state;
  });
  return g;
}
const strike = (target: string, models: string[]): Action => ({ type: 'ASSIGN_ATTACKS', unit_id: 'SQUAD', target_id: target, weapon_id: CHOPPA_ID, attacking_models: models, player: 1 } as unknown as Action);
const confirmed = (g: FightGame): string[] => {
  assert.ok(g.exec({ type: 'CONFIRM_AND_RESOLVE_ATTACKS', player: 1 } as Action).success);
  return (g.fp().confirmed_attacks as unknown as Obj[]).map((a) => `${a.weapon} ${a.target} ${(a.models as string[] | undefined)?.join('')}`).sort();
};
const why = (v: { errors?: string[] }): string => (v.errors ?? []).join(' ');

/** Four in a row: the first two stand at X, the last two at Y. */
const SPLIT = (): Obj => units(unit('SQUAD', 1, [[400, 400], [400, 470], [400, 540], [400, 610]]), unit('X', 2, [[500, 400]]), unit('Y', 2, [[500, 610]]));

for (const fixed of [false, true]) {
  const as = fixed ? 'fixed (new games)' : 'Godot-faithful';

  test(`${as}: attacking_models may be model ids${fixed ? '' : ', and nobody swings'}`, () => {
    const g = striking(units(unit('SQUAD', 1, [[400, 400], [400, 470]]), unit('X', 2, [[500, 435]])), fixed);
    assert.ok(g.exec(strike('X', ['m1', 'm2'])).success);
    assert.deepEqual((g.fp().pending_attacks as unknown as Obj[])[0].models, fixed ? ['0', '1'] : ['m1', 'm2']);
    assert.ok(g.exec({ type: 'CONFIRM_AND_RESOLVE_ATTACKS', player: 1 } as Action).success);
    const r = g.exec({ type: 'ROLL_DICE', player: 1 } as Action);
    assert.ok(r.success, String(r.error));
    const attacks = ((r.dice ?? []) as Obj[]).filter((d) => String(d.context ?? '').startsWith('to_hit') || String(d.context ?? '') === 'hit_roll_melee').reduce((s, d) => s + (d.rolls_raw as unknown[] ?? []).length, 0);
    assert.equal(attacks, fixed ? 4 : 0, JSON.stringify(r.dice ?? []).slice(0, 300));
  });

  // 04.02 "Each target must be engaged with the model that has that weapon."
  test(`${as}: a model at X strikes Y: ${fixed ? 'refused' : 'accepted'}`, () => {
    const g = striking(SPLIT(), fixed);
    assert.equal(g.validate(strike('X', ['0', '1'])).valid, true);
    assert.equal(g.validate(strike('Y', ['2', '3'])).valid, true);
    const v = g.validate(strike('Y', ['0', '2']));
    assert.equal(v.valid, !fixed);
    if (fixed) assert.match(why(v), /Model 0 of 'SQUAD' is not engaged with 'Y'.*04\.02/);
  });

  test(`${as}: the whole unit at X: who cannot reach X ${fixed ? 'strikes Y' : 'strikes X all the same'}`, () => {
    const g = striking(SPLIT(), fixed);
    assert.ok(g.exec(strike('X', [])).success);
    assert.deepEqual(confirmed(g), fixed ? [`${CHOPPA_ID} X 01`, `${CHOPPA_ID} Y 23`] : [`${CHOPPA_ID} X `]);
  });

  test(`${as}: the whole unit at the only enemy is sent as it was`, () => {
    const g = striking(units(unit('SQUAD', 1, [[400, 400], [400, 470]]), unit('X', 2, [[500, 435]])), fixed);
    assert.ok(g.exec(strike('X', [])).success);
    assert.deepEqual(confirmed(g), [`${CHOPPA_ID} X `]);
  });

  // 03.04 "While a friendly model is within engagement range of one or more enemy models, those models ... are engaged"; no rule for a friend behind it
  test(`${as}: a model in base contact with an engaged friend ${fixed ? 'does not fight' : 'fights'} (no second rank in 11e)`, () => {
    const g = striking(units(unit('SQUAD', 1, [[400, 400], [305.5, 400]]), unit('X', 2, [[472.4, 400]])), fixed);
    for (const m of (g.state.units.SQUAD as Obj).models as Obj[]) m.base_mm = 60; // behind a big base: 2.3" from X
    assert.deepEqual(eligibleMeleeModelIndices(g.state.units.SQUAD as Obj, g.state as Obj), fixed ? [0] : [0, 1]);
    assert.equal(g.validate(strike('X', ['1'])).valid, !fixed);
  });

  // 04.01 "You must select one melee weapon that model has."
  for (const [carrier, how] of [[{}, 'out of reach'], [{ alive: false }, 'dead']] as const) {
    test(`${as}: the claw's only carrier is ${how}: ${fixed ? 'nobody swings it' : 'the rest swing it'}`, () => {
      const us = units(unit('SQUAD', 1, [[400, 400], [250, 400]], { weapons: [CHOPPA, CLAW] }), unit('X', 2, [[500, 400]]));
      const squad = us.SQUAD as Obj;
      (squad.meta as Obj).model_profiles = { boy: { weapons: ['Test Choppa'] }, boss: { weapons: ['Test Claw'] } };
      const [boy, boss] = squad.models as Obj[];
      boy.model_type = 'boy';
      Object.assign(boss, { model_type: 'boss' }, carrier);
      const g = striking(us, fixed);
      assert.ok(g.exec({ type: 'ASSIGN_ATTACKS', unit_id: 'SQUAD', target_id: 'X', weapon_id: 'test_claw_melee', attacking_models: [], player: 1 } as unknown as Action).success);
      assert.ok(g.exec({ type: 'CONFIRM_AND_RESOLVE_ATTACKS', player: 1 } as Action).success);
      const r = g.exec({ type: 'ROLL_DICE', player: 1 } as Action);
      assert.ok(r.success, String(r.error));
      const first = ((r.dice ?? []) as Obj[]).find((d) => String(d.context ?? '') === 'hit_roll_melee');
      // the claw has 5 attacks, the boy's choppa 2
      assert.equal((first?.rolls_raw as unknown[] | undefined)?.length, fixed ? 2 : 5, JSON.stringify(r.dice ?? []).slice(0, 400));
    });
  }

  // 12.03 "Each model that is moved must end its move closer to the closest pile-in target"
  test(`${as}: a pile-in model that ends farther from the target closest to it is ${fixed ? 'refused' : 'accepted'}`, () => {
    // X is 1.24" to the side, Y 1.99" below: toward Y the nearest distance shrinks, X falls behind
    const g = game(units(unit('SQUAD', 1, [[400, 400]]), unit('X', 2, [[500, 400]]), unit('Y', 2, [[400, 530]])), fixed);
    g.setFp((L) => { L.pile_in_step_11e = 1; L.piling_in_player_11e = 1; });
    const v = g.validate({ type: 'PILE_IN', unit_id: 'SQUAD', movements: { '0': { x: 400, y: 440 } }, player: 1 } as unknown as Action);
    assert.equal(v.valid, !fixed, why(v));
    if (fixed) assert.match(why(v), /closer to the closest pile-in target \(12\.03\)/);
  });

  // 12.01 "you have to fight with all units that can"
  test(`${as}: a unit that can strike ${fixed ? 'may not' : 'may'} be skipped`, () => {
    const g = striking(SPLIT(), fixed);
    const v = g.validate({ type: 'SKIP_UNIT', unit_id: 'SQUAD', player: 1 } as Action);
    assert.equal(v.valid, !fixed);
    if (fixed) assert.match(why(v), /SQUAD can strike X.*must fight/);
  });
  test(`${as}: a unit that cannot strike can always be skipped`, () => {
    for (const us of [units(unit('SQUAD', 1, [[400, 400]], { weapons: [] }), unit('X', 2, [[500, 400]])), units(unit('SQUAD', 1, [[400, 400]]), unit('X', 2, [[900, 400]]))]) {
      assert.deepEqual(striking(us, fixed).validate({ type: 'SKIP_UNIT', unit_id: 'SQUAD', player: 1 } as Action).valid, true);
    }
  });
  test(`${as}: every strike the engine names is one it accepts`, () => {
    const g = striking(SPLIT(), fixed);
    const found = g.live((rt) => legalStrikes(rt, 'SQUAD'));
    assert.deepEqual(found.map((s) => `${s.target_id} ${(s.attacking_models as string[]).join('')}`), ['X 01', 'Y 23']);
    for (const s of found) assert.ok(g.validate({ type: 'ASSIGN_ATTACKS', player: 1, ...s } as unknown as Action).valid);
  });

  // 12.03 "Each model that is moved must end its move closer to the closest pile-in target, and engaged with it if possible."
  const pile = (g: FightGame, movements: Obj): Obj => {
    g.setFp((L) => { L.pile_in_step_11e = 1; L.piling_in_player_11e = 1; });
    return g.validate({ type: 'PILE_IN', unit_id: 'SQUAD', movements, player: 1 } as unknown as Action);
  };
  test(`${as}: a pile-in that stops short of an enemy it can reach is ${fixed ? 'refused' : 'accepted'}`, () => {
    const us = (): Obj => units(unit('SQUAD', 1, [[400, 400], [330, 400]]), unit('X', 2, [[500, 400]]));
    const short = pile(game(us(), fixed), { '1': { x: 335, y: 410 } }); // X 1.25" nearer would do
    assert.equal(short.valid, !fixed, why(short));
    if (fixed) assert.match(why(short), /Model 1 must end engaged with X/);
    const there = pile(game(us(), fixed), { '1': { x: 390, y: 455 } });
    assert.equal(there.valid, true, why(there));
  });
  test(`${as}: a pile-in that cannot reach stays legal: too far, or no room`, () => {
    const far = pile(game(units(unit('SQUAD', 1, [[400, 400], [330, 400], [260, 400], [190, 400]]), unit('X', 2, [[510, 400]])), fixed), { '3': { x: 200, y: 400 } });
    assert.equal(far.valid, true, why(far));
  });
  // 12.03 "Each model that started this move engaged with an enemy unit must still be engaged with that enemy unit."
  test(`${as}: a model may ${fixed ? 'not ' : ''}leave the enemy it stands at while a mate keeps the unit engaged with it`, () => {
    const us = units(unit('SQUAD', 1, [[400, 400], [400, 470]]), unit('X', 2, [[505, 400]]), unit('Y', 2, [[365, 590]]));
    const v = pile(game(us, fixed), { '1': { x: 370, y: 525 } }); // nearer to Y, 3" off X
    assert.equal(v.valid, !fixed, why(v));
    if (fixed) assert.match(why(v), /Model 1 started engaged with X and must still be engaged/);
  });

  // 12.08 "select one or more of those enemy units"
  const consolidating = (us: Obj, more: Obj = {}): FightGame => {
    const g = game(us, fixed, more);
    (g.state.units.SQUAD as Obj).flags.was_eligible_to_fight = true;
    g.setFp((L) => { L.pile_in_step_11e = 2; L.consolidation_step_11e = 1; L.consolidating_player_11e = 1; });
    return g;
  };
  const between = (): Obj => units(unit('SQUAD', 1, [[400, 400]]), unit('X', 2, [[560, 400]]), unit('Y', 2, [[240, 400]])); // 2.75" from both
  test(`${as}: an Engaging Consolidation at one of two enemies is ${fixed ? 'accepted' : 'refused'}`, () => {
    const g = consolidating(between());
    const to = { x: 490, y: 400 };
    const go = (extra: Obj): Obj => g.validate({ type: 'CONSOLIDATE', unit_id: 'SQUAD', movements: { '0': to }, player: 1, ...extra } as unknown as Action);
    assert.equal(go({}).valid, fixed, why(go({})));
    assert.equal(go({ chosen_targets: ['X'] }).valid, fixed);
    assert.equal(go({ chosen_targets: ['Y'] }).valid, false);
    assert.equal(go({ chosen_targets: ['X', 'Y'] }).valid, false, 'both chosen: "Your unit must be engaged with all of the selected enemy units"');
    assert.equal(checkConsolidationModelMove(g.ctx, g.state, 'SQUAD', '0', { x: 430, y: 400 }, consolidationContext(g.ctx, g.state, 'SQUAD')).allowed, true);
  });
  // 12.08 Objective: "Your unit must be unengaged and within range of the selected objective."
  test(`${as}: an Objective Consolidation that ends engaged is ${fixed ? 'refused' : 'accepted'}`, () => {
    const g = consolidating(units(unit('SQUAD', 1, [[400, 400]]), unit('X', 2, [[600, 400]])), { objectives: [{ id: 'obj_a', position: { x: 440, y: 560 }, radius_mm: 40 }] });
    const go = (x: number, y: number): Obj => g.validate({ type: 'CONSOLIDATE', unit_id: 'SQUAD', movements: { '0': { x, y } }, chosen_mode: 'objective', chosen_objective: 'obj_a', player: 1 } as unknown as Action);
    assert.equal(go(430, 510).valid, true, why(go(430, 510)));
    const into = go(500, 455);
    assert.equal(into.valid, !fixed, why(into));
    if (fixed) assert.match(why(into), /must be unengaged/);
  });

  // 15.03 "Select one CHARACTER model in your unit. Until the end of the phase, that model's melee weapons have the [PRECISION] ability."
  const led = (): Obj => units(
    unit('SQUAD', 1, [[400, 400], [400, 470]], { attachment_data: { attached_characters: ['BOSS', 'MEDIC'] } }),
    unit('MEDIC', 1, [[400, 540]], { attached_to: 'SQUAD', keywords: ['INFANTRY', 'CHARACTER'] }),
    unit('BOSS', 1, [[400, 330]], { attached_to: 'SQUAD', keywords: ['INFANTRY', 'CHARACTER'], weapons: [CLAW] }),
    unit('X', 2, [[500, 400], [500, 470]]),
  );
  const select = (g: FightGame): void => {
    for (let i = 0; i < 4 && !g.available().some((a) => a.type === 'SELECT_FIGHTER'); i++) g.exec(g.available().find((a) => a.type === 'END_PILE_IN') as unknown as Action);
    const r = g.exec({ type: 'SELECT_FIGHTER', unit_id: 'SQUAD', player: 1 } as unknown as Action);
    assert.ok(r.success, String(r.error));
  };
  const precise = (g: FightGame): string[] => ['BOSS', 'MEDIC', 'SQUAD'].filter((id) => (g.state.units[id] as Obj).flags.effect_precision_melee === true);
  test(`${as}: Epic Challenge is for ${fixed ? 'the one CHARACTER the player picks' : 'everybody in the unit'}`, () => {
    const g = game(led(), fixed);
    select(g);
    const offers = g.available().filter((a) => a.type === 'USE_EPIC_CHALLENGE');
    assert.deepEqual(offers.map((a) => a.character_id), fixed ? ['BOSS', 'MEDIC'] : [undefined]);
    if (fixed) assert.equal(g.validate({ type: 'USE_EPIC_CHALLENGE', unit_id: 'SQUAD', character_id: 'X', player: 1 } as unknown as Action).valid, false);
    const r = g.exec((fixed ? offers[1] : offers[0]) as unknown as Action);
    assert.ok(r.success, String(r.error));
    assert.deepEqual(precise(g), fixed ? ['MEDIC'] : ['BOSS', 'MEDIC', 'SQUAD']);
    g.live((rt) => onPhaseEnd(rt.ctx, rt.state, rt.tx, rt.state.meta.phase));
    assert.deepEqual(precise(g), fixed ? [] : ['BOSS', 'MEDIC'], 'after "the end of the phase"');
  });
  if (fixed) test(`${as}: Epic Challenge without a name goes to the strongest CHARACTER at the enemy`, () => {
    const g = game(led(), fixed);
    select(g);
    assert.ok(g.exec({ type: 'USE_EPIC_CHALLENGE', unit_id: 'SQUAD', player: 1 } as unknown as Action).success);
    assert.deepEqual(precise(g), ['BOSS']);
    assert.deepEqual(((g.state as Obj).stratagem_manager.active_effects as Obj[]).map((e) => e.target_unit_id), ['BOSS'], 'the effect, and its end with the phase, is the BOSS\'s');
  });
}

// 24.11 [EXTRA ATTACKS] + 02.04: whether a weapon has it stands on the datasheet of the unit that swings, not on that of another unit with a
// weapon of the same name. Read from the wrong one, a Hunta Rig's Saw Blades were refused after its other weapon, and so was ending its fight.
for (const [mine, theirs] of [['extra attacks', ''], ['', 'extra attacks']] as const) {
  test(`fixed (new games): another unit's weapon of the same name ${theirs ? 'has' : 'has not'} [EXTRA ATTACKS]: the unit's own counts`, () => {
    const saw = (rule: string): Obj => ({ ...CHOPPA, name: 'Test Saw', special_rules: rule });
    const us = units(unit('OTHER', 1, [[4000, 400]], { weapons: [saw(theirs)] }), unit('SQUAD', 1, [[400, 400]], { weapons: [CHOPPA, saw(mine)] }), unit('X', 2, [[500, 400]]));
    const g = striking(us, true);
    (g.state.meta as Obj).rules_profile = { fixed: [...ALL, 'D-CAT-2'] };
    (g.ctx.settings as Obj).godotDefects = godotDefectsWithout(...ALL, 'D-CAT-2');
    assert.ok(g.exec(strike('X', ['0'])).success);
    const v = g.validate({ ...strike('X', ['0']), weapon_id: 'test_saw_melee' } as Action);
    assert.equal(v.valid, mine !== '', why(v));
    assert.deepEqual(confirmed(g), mine ? [`${CHOPPA_ID} X 0`, 'test_saw_melee X undefined'] : [`${CHOPPA_ID} X 0`]);
  });
}

// 12.08 "closer to the closest selected enemy unit": the two moves of the new AI's games (seeds 31700009 and 31700019)
// that a referee measuring against every enemy called illegal.
for (const fixed of [false, true]) {
  const as = fixed ? 'fixed (new games)' : 'Godot-faithful';
  const ready = (us: Obj): FightGame => {
    const g = game(us, fixed);
    (g.state.units.SQUAD as Obj).flags.was_eligible_to_fight = true;
    g.setFp((L) => { L.pile_in_step_11e = 2; L.consolidation_step_11e = 1; L.consolidating_player_11e = 1; });
    return g;
  };
  const go = (g: FightGame, movements: Obj, more: Obj = {}): Obj => g.validate({ type: 'CONSOLIDATE', unit_id: 'SQUAD', movements, player: 1, ...more } as unknown as Action);

  test(`${as}: consolidating onto the farther of two enemies that may be selected is ${fixed ? 'accepted' : 'refused'}`, () => {
    // P is 2.11" to the left, S 2.42" to the right: S alone may be selected
    const g = ready(units(unit('SQUAD', 1, [[400, 400]]), unit('P', 2, [[265, 400]]), unit('S', 2, [[547, 400]])));
    const v = go(g, { '0': { x: 480, y: 400 } }, { chosen_targets: ['S'] });
    assert.equal(v.valid, fixed, why(v));
  });

  test(`${as}: a model may pass by its own closest enemy when that one is too far from the unit to be selected`, () => {
    // X is 2.9" from the first model; the second model's closest is Y, 3.1" from it, so nobody may select Y
    const g = ready(units(unit('SQUAD', 1, [[400, 400], [400, 470]]), unit('X', 2, [[566, 400]]), unit('Y', 2, [[400, 644]])));
    const v = go(g, { '1': { x: 480, y: 440 } });
    assert.equal(v.valid, true, why(v));
  });
}

// 12.08 Objective Consolidation is "Otherwise": not for a unit within 3" of an enemy, which "must" consolidate towards it.
for (const fixed of [false, true]) {
  const as = fixed ? 'fixed (new games)' : 'Godot-faithful';
  const ready = (us: Obj): FightGame => {
    const g = game(us, fixed, { objectives: [{ id: 'obj_a', position: { x: 300, y: 400 }, radius_mm: 40 }] });
    (g.state.units.SQUAD as Obj).flags.was_eligible_to_fight = true;
    g.setFp((L) => { L.pile_in_step_11e = 2; L.consolidation_step_11e = 1; L.consolidating_player_11e = 1; });
    return g;
  };
  const toObjective = (g: FightGame, to: Obj): Obj => g.validate({ type: 'CONSOLIDATE', unit_id: 'SQUAD', movements: { '0': to }, chosen_mode: 'objective', chosen_objective: 'obj_a', player: 1 } as unknown as Action);

  test(`${as}: a unit 2.5" from an enemy ${fixed ? 'may not' : 'may'} name an Objective Consolidation`, () => {
    const g = ready(units(unit('SQUAD', 1, [[400, 400]]), unit('X', 2, [[550, 400]])));
    const v = toObjective(g, { x: 460, y: 400 }); // a legal Engaging Consolidation under the other name
    assert.equal(v.valid, !fixed, why(v));
    if (fixed) assert.match(why(v), /must make an Engaging Consolidation, not objective \(12\.08\)/);
  });

  // an oval base 2.95" from the enemy as drawn; Godot's measure reads 3.09"
  test(`${as}: an oval base 2.95" from an enemy ${fixed ? 'may not' : 'may'} go to an objective instead`, () => {
    const us = units(unit('SQUAD', 1, [[400, 400]]), unit('X', 2, [[551.6, 527.2]]));
    Object.assign((us.SQUAD as Obj).models[0], { base_type: 'oval', base_mm: 75, base_dimensions: { length: 75, width: 42 }, rotation: 0 });
    (us.X as Obj).models[0].base_mm = 40;
    const v = toObjective(ready(us), { x: 370, y: 400 });
    assert.equal(v.valid, !fixed, why(v));
  });
}

// 13.06.01: INFANTRY walk through a wall but do not end a move in one (new AI, practice seed 31600029).
for (const fixed of [false, true]) {
  const as = fixed ? 'fixed (new games)' : 'Godot-faithful';
  const wall = { id: 'T_WALL', type: 'ruins', piece_class: 'feature', category: 'dense', height_inches: 5, can_move_through: { INFANTRY: true }, walls: [], polygon: [{ x: 478, y: 380 }, { x: 492, y: 380 }, { x: 492, y: 420 }, { x: 478, y: 420 }] };
  test(`${as}: INFANTRY ${fixed ? 'may not' : 'may'} end a consolidation standing in a wall`, () => {
    const g = game(units(unit('SQUAD', 1, [[400, 400]]), unit('X', 2, [[560, 400]])), fixed);
    (g.state.board as Obj).terrain_features = [wall];
    (g.state.units.SQUAD as Obj).flags.was_eligible_to_fight = true;
    g.setFp((L) => { L.pile_in_step_11e = 2; L.consolidation_step_11e = 1; L.consolidating_player_11e = 1; });
    const v = g.validate({ type: 'CONSOLIDATE', unit_id: 'SQUAD', movements: { '0': { x: 485, y: 400 } }, player: 1 } as unknown as Action);
    assert.equal(v.valid, !fixed, why(v));
    if (fixed) assert.match(why(v), /overlap with walls/);
  });
}
