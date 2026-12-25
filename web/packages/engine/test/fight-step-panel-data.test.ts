// The read-only queries the board's 12.02 Pile In / 12.07 Consolidate step section and the Fight
// panel's Phase Damage tally read (Z2 gap sweep rows 53 / 55):
//   - fightStepPanelData (preview.ts): FightController._on_pile_in_step_required /
//     _on_consolidation_step_required's data for the player whose half is running;
//   - attacks_resolved carries the resolution's diffs, as FightPhase.gd's signal does
//     (FightController._on_attacks_resolved_visual reads result.diffs for the tally).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markFought, selectToFight } from '../src/rules/fight-sequencer.ts';
import { startPhase } from '../src/core/index.ts';
import { fightSequenceListData, fightStepPanelData } from '../src/phases/fight/index.ts';
import { processConfirmAndResolveAttacks } from '../src/phases/fight/flow.ts';
import { fightGame, infantry } from './support/fight-harness.ts';
import type { Obj } from './support/fight-harness.ts';

const pos = (x: number, y: number): Obj => ({ x, y });

/** test_global_pile_in_11e's board: U_A engaged with U_B, U_E charged toward U_D, U_C far away. */
function pileInBoard(): Obj {
  return {
    U_A: infantry('U_A', 1, 500, 500, {}, { name: 'Fighters', modelId: 'm0' }),
    U_B: infantry('U_B', 2, 560, 500, {}, { name: 'Enemy', modelId: 'e0' }),
    U_C: infantry('U_C', 1, 200, 200, {}, { name: 'Bystanders', modelId: 'c0' }),
    U_E: infantry('U_E', 1, 800, 800, { charged_this_turn: true }, { name: 'Chargers', modelId: 'g0' }),
    U_D: infantry('U_D', 2, 939, 800, {}, { name: 'Loiterers', modelId: 'd0' }),
  };
}

test('fightStepPanelData: the Pile In step section follows the piling-in player (pile_in_step_required data)', () => {
  const g = fightGame(pileInBoard());
  const d = fightStepPanelData(g.ctx, g.state)!;
  assert.equal(d.step, 'PILE_IN');
  assert.equal(d.player, 1);
  assert.equal(d.piling_in_player, 1);
  assert.deepEqual(Object.keys(d.eligible_units).sort(), Object.keys(g.fp()._pending_pile_in_step_data.eligible_units).sort(), 'same units as the emitted step data');
  assert.equal(d.eligible_units.U_A.engaged, true, 'U_A [Engaged]');
  assert.equal(d.eligible_units.U_E.engaged, false, 'U_E [Charged]');
  assert.equal(d.eligible_units.U_A.name, 'Fighters');
  assert.ok(!('U_C' in d.eligible_units), 'the bystander is not listed');

  assert.ok(g.exec({ type: 'PILE_IN', unit_id: 'U_A', movements: { '0': pos(510, 500) }, player: 1 }).success);
  const d1 = fightStepPanelData(g.ctx, g.state)!;
  assert.deepEqual(Object.keys(d1.eligible_units), ['U_E'], 'a unit that piled in leaves the list');
  assert.deepEqual(d1.piled_in_units, ['U_A']);

  assert.ok(g.exec({ type: 'END_PILE_IN', player: 1 }).success);
  const d2 = fightStepPanelData(g.ctx, g.state)!;
  assert.equal(d2.player, 2, "Player 2's half");
  assert.deepEqual(Object.keys(d2.eligible_units), ['U_B'], JSON.stringify(d2.eligible_units));
  assert.ok(g.exec({ type: 'END_PILE_IN', player: 2 }).success);
  assert.equal(fightStepPanelData(g.ctx, g.state), null, 'no step section in the Fight step');
});

test('fightStepPanelData: the Consolidate step section, mode per unit (consolidation_step_required data)', () => {
  const g = fightGame(pileInBoard());
  g.exec({ type: 'END_PILE_IN', player: 1 });
  g.exec({ type: 'END_PILE_IN', player: 2 });
  g.setFp((L) => {
    let s = L.sequencer_11e!;
    for (const id of ['U_A', 'U_B', 'U_E']) s = markFought(s, id);
    L.sequencer_11e = s;
  });
  const rend = g.exec({ type: 'END_FIGHT', player: 1 });
  assert.ok(rend.success && rend.trigger_consolidation_selection, JSON.stringify(rend));
  const d = fightStepPanelData(g.ctx, g.state)!;
  assert.equal(d.step, 'CONSOLIDATE');
  assert.equal(d.player, 1);
  assert.deepEqual(d.eligible_units, rend.consolidation_selection_data.eligible_units, 'same as the emitted step data');
  assert.equal(d.eligible_units.U_A.mode, 'ongoing', 'U_A [Ongoing] (engaged)');
});

/** fight-staged-flow.test.ts's two units: three fighters against six one-wound targets. */
function attackUnits(): Obj {
  const fighterModels = [0, 1, 2].map((i) => ({ id: `mf${i}`, position: { x: 0, y: i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 2, current_wounds: 2 }));
  const targetModels = [0, 1, 2, 3, 4, 5].map((i) => ({ id: `mt${i}`, position: { x: 40, y: i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 1, current_wounds: 1 }));
  return {
    U_FIGHTER: {
      id: 'U_FIGHTER', owner: 1, flags: { charged_this_turn: true },
      meta: {
        name: 'Fighters', keywords: ['INFANTRY'], stats: { toughness: 4, save: 3, wounds: 2 },
        weapons: [{ name: 'Test Choppa', type: 'Melee', range: 'Melee', attacks: '6', weapon_skill: '2', strength: '8', ap: '-3', damage: '1', special_rules: '' }],
      },
      models: fighterModels,
    },
    U_TARGET: { id: 'U_TARGET', owner: 2, flags: {}, meta: { name: 'Targets', keywords: ['INFANTRY'], stats: { toughness: 3, save: 6, wounds: 1 } }, models: targetModels },
  };
}

function resolvedEvents(ai: number[]): { events: Obj[]; killed: number } {
  const g = fightGame(attackUnits(), { activePlayer: 1, battleRound: 2, cp: [0, 0], autoAllocateWounds: true, ai });
  g.live((rt) => {
    rt.L.active_fighter_id = 'U_FIGHTER';
    if (rt.L.sequencer_11e !== null) rt.L.sequencer_11e = selectToFight(rt.moveEnv, rt.L.sequencer_11e, 'U_FIGHTER', rt.state).state;
    rt.L.pending_attacks = [{ attacker: 'U_FIGHTER', target: 'U_TARGET', weapon: 'test_choppa_melee', models: ['0', '1', '2'] }];
  });
  assert.ok(g.live((rt) => processConfirmAndResolveAttacks(rt)).success);
  const events: Obj[] = [];
  for (let i = 0; i < 6; i++) {
    // the staged pauses first: ROLL_DICE stays valid at a paused staged activation (GODOT DEFECT Y6-13)
    const types = ['CONTINUE_TO_SAVES', 'CONTINUE_TO_WOUNDS', 'ROLL_DICE'];
    const t = types.find((x) => g.validate({ type: x, player: 1 }).valid);
    if (t === undefined) break;
    assert.ok(g.exec({ type: t, player: 1 }).success, t);
    events.push(...((g.last?.events ?? []) as Obj[]));
  }
  const killed = (g.state.units.U_TARGET.models as Obj[]).filter((m) => m.alive === false).length;
  return { events: events.filter((e) => e.type === 'attacks_resolved'), killed };
}

test('attacks_resolved carries result.diffs (FightPhase.gd attacks_resolved(unit, target, result))', () => {
  for (const ai of [[1], []]) {
    const { events, killed } = resolvedEvents(ai);
    assert.equal(events.length, 1, `one attacks_resolved per confirmed attack (ai ${JSON.stringify(ai)})`);
    const e = events[0];
    assert.equal(e.unitId, 'U_FIGHTER');
    assert.equal(e.targetId, 'U_TARGET');
    assert.ok(Array.isArray(e.result.diffs), `result.diffs is a list (ai ${JSON.stringify(ai)}): ${JSON.stringify(e.result)}`);
    if (ai.length > 0) {
      // the auto path (ROLL_DICE, _process_roll_dice_auto): the resolution's own diffs, kills included
      const dead = (e.result.diffs as Obj[]).filter((d) => /^units\.U_TARGET\.models\.\d+\.alive$/.test(String(d.path)) && d.value === false).length;
      assert.equal(dead, killed, `the target's deaths are in result.diffs (${killed} killed)`);
      assert.ok(killed > 0, 'the setup kills something');
    }
  }
});

test('subphase_transition events (FightPhase.gd:4197 / 4226 / 4394) and fightSequenceListData (_refresh_fighter_list)', () => {
  const g = fightGame(pileInBoard());
  // fightGame enters the phase before the first dispatch: START_OF_FIGHT_PHASE -> PILE_IN is in the entry, not in g.last
  g.exec({ type: 'END_PILE_IN', player: 1 });
  g.exec({ type: 'END_PILE_IN', player: 2 });
  const tr = ((g.last?.events ?? []) as Obj[]).filter((e) => e.type === 'subphase_transition');
  assert.deepEqual(tr.map((e) => [e.from, e.to]), [['PILE_IN', 'FIGHT']]);
  const seq = fightSequenceListData(g.ctx, g.state);
  assert.equal(seq.active, '');
  assert.ok(seq.sequence.includes('U_A') && seq.sequence.includes('U_B') && !seq.sequence.includes('U_C'), JSON.stringify(seq));
  assert.ok(seq.candidates.length > 0 && seq.candidates.every((u) => seq.sequence.includes(u)), `candidates ${JSON.stringify(seq.candidates)}`);
  g.setFp((L) => {
    let s = L.sequencer_11e!;
    for (const id of ['U_A', 'U_B', 'U_E']) s = markFought(s, id);
    L.sequencer_11e = s;
  });
  g.exec({ type: 'END_FIGHT', player: 1 });
  const tc = ((g.last?.events ?? []) as Obj[]).filter((e) => e.type === 'subphase_transition');
  assert.equal(tc.length, 1);
  assert.equal(tc[0].to, 'CONSOLIDATE');
});

test('subphase_transition START_OF_FIGHT_PHASE -> PILE_IN on the phase entry (_begin_pile_in_step_11e)', () => {
  const g = fightGame(pileInBoard());
  // re-run the entry on a fresh copy of the board (fightGame ran it already, keeping no events)
  const st = structuredClone(g.state);
  st.phase_state = {};
  const r = startPhase(g.ctx, st);
  const tr = (r.events as Obj[]).filter((e) => e.type === 'subphase_transition');
  assert.deepEqual(tr.map((e) => [e.from, e.to]), [['START_OF_FIGHT_PHASE', 'PILE_IN']]);
});
