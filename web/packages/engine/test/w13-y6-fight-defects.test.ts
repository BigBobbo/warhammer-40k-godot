// Wave 13 (Y6): the remaining copied Godot fight defects, each played Godot-faithful and fixed (ctx.settings.godotDefects
// without the id). Every fixed-mode assertion fails before its fix. The faithful side pins the copied behaviour.
//   Y6-13 ROLL_DICE during a paused staged activation      Y6-9  ASSIGN_ATTACKS after ROLL_DICE; stale pending_attacks
//   Y6-5  END_FIGHT offered while 12.08 forced fights wait   Y6-10 COUNTER-OFFENSIVE offer ignores 15.01
//   D-DMG-4 the Fight kill scan never re-reports a revived unit   R1 the 10e 2" pivot cost on pile-in / consolidation
//   X4    below-half +A read off the live state             X6    swing-back's writes travel without diffs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { Action, State } from '../src/core/index.ts';
import { godotDefectsWithout } from '../src/engine/defects.ts';
import type { GodotDefectId } from '../src/engine/defects.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { selectToFight } from '../src/rules/fight-sequencer.ts';
import { processConfirmAndResolveAttacks } from '../src/phases/fight/flow.ts';
import { checkKillDiffs } from '../src/phases/fight/kill.ts';
import { fightEffectiveMoveCap as previewMoveCap } from '../src/phases/fight/preview.ts';
import { fightEffectiveMoveCap as rulesMoveCap } from '../src/rules/movement.ts';
import { resolveMeleeAssignmentHits, resolveSwingBackBeforeRemove } from '../src/attack/melee.ts';
import { activePlayer, battleRound, currentPhase } from '../src/stratagems/registry.ts';
import { Phase } from '../src/state/schema.ts';
import { counterOffensiveOfferState } from './support/fight-offers.ts';
import { fightGame } from './support/fight-harness.ts';
import type { FightGame, Obj } from './support/fight-harness.ts';

const fix = (g: { ctx: { settings: unknown } }, id: GodotDefectId): void => { (g.ctx.settings as Obj).godotDefects = godotDefectsWithout(id); };

const CHOPPA = { name: 'Test Choppa', type: 'Melee', range: 'Melee', attacks: '2', weapon_skill: '3', strength: '4', ap: '0', damage: '1', special_rules: '' };
/** Two engaged infantry units (human seats: the fight stages), P1's charged. */
function duel(n1 = 2, n2 = 2): Obj {
  return {
    U_FIGHTER: { id: 'U_FIGHTER', owner: 1, flags: { charged_this_turn: true }, meta: { name: 'Fighters', keywords: ['INFANTRY'], stats: { toughness: 4, save: 3, wounds: 2 }, weapons: [CHOPPA] },
      models: Array.from({ length: n1 }, (_, i) => ({ id: `mf${i}`, position: { x: 0, y: i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 2, current_wounds: 2 })) },
    U_FOE: { id: 'U_FOE', owner: 2, flags: {}, meta: { name: 'Foes', keywords: ['INFANTRY'], stats: { toughness: 4, save: 6, wounds: 2 }, weapons: [CHOPPA] },
      models: Array.from({ length: n2 }, (_, i) => ({ id: `mo${i}`, position: { x: 40, y: i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 2, current_wounds: 2 })) },
  };
}
/** U_FIGHTER's activation rolled: its hits paused (staged_fight_state hits_pending). */
function rolled(id: GodotDefectId | null): FightGame {
  const g = fightGame(duel(), { activePlayer: 1, battleRound: 2, cp: [0, 0] });
  if (id !== null) fix(g, id);
  g.live((rt) => {
    rt.L.active_fighter_id = 'U_FIGHTER';
    if (rt.L.sequencer_11e !== null) rt.L.sequencer_11e = selectToFight(rt.moveEnv, rt.L.sequencer_11e, 'U_FIGHTER', rt.state).state;
    rt.L.pending_attacks = [{ attacker: 'U_FIGHTER', target: 'U_FOE', weapon: 'test_choppa_melee', models: ['0', '1'] }];
  });
  assert.ok(g.live((rt) => processConfirmAndResolveAttacks(rt)).success);
  assert.ok(g.exec({ type: 'ROLL_DICE', player: 1 } as Action).success);
  assert.equal(g.fp().staged_fight_state.stage, 'hits_pending');
  return g;
}
const LATE = { type: 'ASSIGN_ATTACKS', unit_id: 'U_FIGHTER', target_id: 'U_FOE', weapon_id: 'test_choppa_melee', player: 1 } as Action;

test('Y6-13: a second ROLL_DICE at the paused hits: accepted (faithful, fresh dice), refused (fixed)', () => {
  assert.equal(rolled(null).validate({ type: 'ROLL_DICE', player: 1 } as Action).valid, true);
  const v = rolled('Y6-13').validate({ type: 'ROLL_DICE', player: 1 } as Action);
  assert.ok(!v.valid && /already rolled/.test((v.errors ?? []).join(' ')), JSON.stringify(v));
});

test('Y6-9: ASSIGN_ATTACKS after ROLL_DICE: accepted (faithful), refused (fixed); pending_attacks cleared at the activation end (fixed)', () => {
  assert.equal(rolled(null).validate(LATE).valid, true);
  const v = rolled('Y6-9').validate(LATE);
  assert.ok(!v.valid && /assign attacks before rolling/.test((v.errors ?? []).join(' ')), JSON.stringify(v));
  // a stale entry left in pending_attacks (faithful: the late ASSIGN), then the activation played to its end
  for (const fixed of [false, true]) {
    const g = rolled(fixed ? 'Y6-9' : null);
    g.setFp((L) => { L.pending_attacks = [{ attacker: 'U_FIGHTER', target: 'U_FOE', weapon: 'test_choppa_melee', models: ['0'] }]; });
    for (let i = 0; i < 12 && g.fp().active_fighter_id !== ''; i++) {
      const a = g.available().find((x) => ['CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'ALLOCATE_SAVES', 'APPLY_MELEE_SAVES'].includes(String(x.type)));
      assert.ok(a, `step ${i}: ${g.available().map((x) => x.type).join(',')}`);
      const r = g.exec({ ...a, player: a.player ?? (String(a.type).includes('SAVES') && !String(a.type).startsWith('CONTINUE') ? 2 : 1) } as Action);
      assert.ok(r.success, JSON.stringify(r).slice(0, 200));
    }
    assert.equal(g.fp().active_fighter_id, '', 'the activation ended');
    assert.equal((g.fp().pending_attacks as unknown[]).length, fixed ? 0 : 1, `${fixed}: pending_attacks after the activation`);
  }
});

test('Y6-5: END_FIGHT is offered while 12.08 forced fights are pending (faithful), not (fixed) — Y1 net human-game cf_g01 seq 604', () => {
  for (const fixed of [false, true]) {
    const d = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/y1-consolidate-seq604.json.gz', import.meta.url))).toString('utf8')) as Obj;
    const st = d.state as State;
    const ctx = engineContextFor({ initialState: st });
    if (fixed) fix({ ctx }, 'Y6-5');
    const acts = (ctx.registry.get(Phase.FIGHT) as unknown as { availableActions(c: unknown, s: State): Obj[] }).availableActions(ctx, st).map((a) => String(a.type));
    assert.ok(acts.includes('SELECT_FIGHTER'), 'the forced fight is offered');
    assert.equal(acts.includes('END_FIGHT'), !fixed, `${fixed}: ${acts.join(', ')}`);
  }
});

test('Y6-10: the COUNTER-OFFENSIVE offer lists a unit already targeted by a stratagem this phase (faithful), not (fixed: 15.01)', () => {
  for (const fixed of [false, true]) {
    const { ctx, state } = counterOffensiveOfferState();
    if (fixed) fix({ ctx }, 'Y6-10');
    const s = state as Obj;
    s.stratagem_manager ??= {};
    s.stratagem_manager.usage_history ??= {};
    s.stratagem_manager.usage_history['1'] ??= [];
    s.stratagem_manager.usage_history['1'].push({ stratagem_id: 'probe', target_unit_id: 'U_TELEMON_HEAVY_DREADNOUGHT_I', turn: battleRound(state), phase: currentPhase(state), active_player: activePlayer(state) });
    const offered = (ctx.registry.get(Phase.FIGHT) as unknown as { availableActions(c: unknown, s: State): Obj[] }).availableActions(ctx, state).filter((a) => a.type === 'USE_COUNTER_OFFENSIVE').map((a) => String(a.unit_id));
    assert.equal(offered.includes('U_TELEMON_HEAVY_DREADNOUGHT_I'), !fixed, `${fixed}: ${offered.join(', ')}`);
    assert.ok(offered.includes('U_CUSTODIAN_GUARD_B'), 'the other unit stays offered');
  }
});

test('D-DMG-4: a unit revived and destroyed again in the Fight phase is reported again (fixed), once only (faithful)', () => {
  for (const fixed of [false, true]) {
    const g = fightGame(duel(2, 2), { activePlayer: 1, battleRound: 2 });
    if (fixed) fix(g, 'D-DMG-4');
    const set = (i: number, alive: boolean): Obj => ({ op: 'set', path: `units.U_FOE.models.${i}.alive`, value: alive });
    const destroyed: string[] = [];
    g.live((rt) => {
      const step = (ch: Obj[]): void => {
        rt.apply(ch as never);
        destroyed.push(...checkKillDiffs(rt, ch).destroyed);
      };
      step([set(0, false), set(1, false)]); // destroyed
      rt.apply([set(0, true), set(1, true)] as never); // both models revived (a resurrection effect)
      step([set(0, false)]); // one model killed: the unit is alive in the scan (Shooting forgets the report here)
      step([set(1, false)]); // destroyed again
    });
    assert.deepEqual(destroyed, fixed ? ['U_FOE', 'U_FOE'] : ['U_FOE'], `${fixed}`);
  }
});

test('R1: a pile-in that turns a non-round-base model costs 2" (faithful), nothing (fixed, 03.01) — both copies of the cap', () => {
  for (const fixed of [false, true]) {
    const g = fightGame(duel(1, 1), { activePlayer: 1, battleRound: 2 });
    if (fixed) fix(g, 'R1');
    const u = g.state.units.U_FIGHTER as Obj;
    const m = u.models[0];
    m.base_type = 'oval';
    m.rotation = 0;
    const turn = { '0': 1.0 };
    const want = fixed ? 3 : 1;
    assert.equal(previewMoveCap(g.ctx, g.state, u, m, turn, '0'), want, `${fixed}: phases/fight (validate.ts) copy`);
    assert.equal(g.live((rt) => rulesMoveCap(rt.env, u, m, turn, '0')), want, `${fixed}: rules/movement.ts copy`);
    assert.equal(previewMoveCap(g.ctx, g.state, u, m, {}, '0'), 3, 'no turn, no cost');
  }
});

test('X4: the below-half +A reads the board being resolved (fixed), not the live state (faithful)', () => {
  const attacks: number[] = [];
  for (const fixed of [false, true]) {
    const g = fightGame(duel(3, 1), { activePlayer: 1, battleRound: 2 });
    if (fixed) fix(g, 'X4');
    const f = (g.state.units as Obj).U_FIGHTER.flags;
    f.effect_plus_attacks = 1;
    f.effect_plus_attacks_below_half = 3;
    attacks.push(g.live((rt) => {
      // the board resolved on: two of three models gone (below half); the live state: all three alive
      const board = structuredClone(rt.state) as Obj;
      board.units.U_FIGHTER.models[1].alive = false;
      board.units.U_FIGHTER.models[2].alive = false;
      const r = resolveMeleeAssignmentHits(rt.attackEnv, { attacker: 'U_FIGHTER', target: 'U_FOE', weapon: 'test_choppa_melee', models: ['0'] }, 'U_FIGHTER', board, rt.makeRng());
      const hit = r.dice.find((d) => String(d.context).startsWith('hit_roll')) as Obj;
      return Number(hit.total_attacks);
    }));
  }
  assert.deepEqual(attacks, [2 + 1, 2 + 3], 'A2 + 1 (live: full strength) vs A2 + 3 (the board: below half)');
});

test('X6: swing-back writes alive / fought_this_phase in place only (faithful); as diffs too (fixed)', () => {
  for (const fixed of [false, true]) {
    const g = fightGame(duel(1, 2), { activePlayer: 1, battleRound: 2 });
    if (fixed) fix(g, 'X6');
    const diffs = g.live((rt) => {
      const board = structuredClone(rt.state) as Obj;
      board.units.U_FOE.models[0].alive = false; // killed by the assignment, had not fought
      return resolveSwingBackBeforeRemove(rt.attackEnv, 'U_FOE', 'U_FIGHTER', [true, true], board, rt.makeRng(), 'always').diffs as Obj[];
    });
    const fought = diffs.some((d) => d.path === 'units.U_FOE.models.0.flags.fought_this_phase' && d.value === true);
    assert.equal(fought, fixed, `${fixed}: ${JSON.stringify(diffs.map((d) => d.path))}`);
  }
});

test('Y6-6: another seat\'s activation step: accepted (faithful), refused (fixed); a human defender still reveals an AI fighter\'s hits', () => {
  // human seats: P2 continuing P1's activation
  const other = { type: 'CONTINUE_TO_WOUNDS', player: 2 } as Action;
  assert.equal(rolled(null).validate(other).valid, true, 'faithful: any seat');
  const v = rolled('Y6-6').validate(other);
  assert.ok(!v.valid && /active fighter U_FIGHTER is Player 1's/.test((v.errors ?? []).join(' ')), JSON.stringify(v));
  assert.equal(rolled('Y6-6').validate({ type: 'CONTINUE_TO_WOUNDS', player: 1 } as Action).valid, true, 'the owner continues');
  // P1 an AI seat, P2 human: the defender's "Show Wound Roll ▶" (the room's stagedRevealDefender) stays legal
  const g = rolled('Y6-6');
  (g.ctx as Obj).seats = { isAi: (p: number) => p === 1, networked: true };
  assert.equal(g.validate(other).valid, true, 'the human defender reveals the AI fighter\'s hits');
});

test('Y6-6: SELECT_FIGHTER for another seat\'s unit: accepted (faithful), refused (fixed)', () => {
  for (const fixed of [false, true]) {
    const g = fightGame(duel(), { activePlayer: 1, battleRound: 2 });
    if (fixed) fix(g, 'Y6-6');
    g.exec({ type: 'END_PILE_IN', player: 1 } as Action);
    g.exec({ type: 'END_PILE_IN', player: 2 } as Action);
    const v = g.validate({ type: 'SELECT_FIGHTER', unit_id: 'U_FIGHTER', player: 2 } as Action);
    assert.equal(v.valid, !fixed, `${fixed}: ${JSON.stringify(v)}`);
    assert.equal(g.validate({ type: 'SELECT_FIGHTER', unit_id: 'U_FIGHTER', player: 1 } as Action).valid, true, 'its owner selects it');
  }
});
