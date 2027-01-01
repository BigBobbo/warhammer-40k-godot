// Three things the published text says differently from Godot, in the Command phase and as the turn ends
// (.llm/defect-fix-plan.md SHOCK-REROLL, SECONDARY-SWAP, DISCARD-BEFORE-SCORE), both profiles:
//
//   15.02 COMMAND RE-ROLL: "WHEN: Any phase, just after you make one of the following rolls for a friendly unit or model:
//     Advance roll, Charge roll, Damage roll, Hazard roll, Hit roll, Save roll, Wound roll, A roll to determine the number
//     of attacks generated with a weapon."
//   Warhammer Event Companion, Select Secondary Missions: "(Once per battle) At the end of your Command phase, you can
//     spend 1CP to discard one of your active Secondary Mission cards and draw one new Secondary Mission card."
//   Warhammer Event Companion, Achieving Secondary Missions: "First, if you met the conditions on one or more Secondary
//     Missions, you can gain the VP specified on that card. If you do, and if you are using Tactical Secondary Missions,
//     discard that Secondary Mission – it is achieved. Then, if it is your turn and you are using Tactical Secondary
//     Missions, you can discard one or more of your active Secondary Missions. If you do, you gain 1CP."
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/engine/context.ts';
import type { EngineContext } from '../src/engine/context.ts';
import { godotDefectsForState, rulesProfileChange } from '../src/engine/defects.ts';
import { dispatch, startPhase } from '../src/core/pipeline.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { engineRegistry } from '../src/replay/index.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { commandAvailableActions, commandPhase } from '../src/phases/command/index.ts';
import type { CommandMissionsPort } from '../src/phases/command/index.ts';
import { createActiveMission, missionById, secondaryStateDefaults } from '../src/missions/secondary/index.ts';
import { missionStateDefaults } from '../src/missions/state.ts';
import { scoringPhase } from '../src/phases/scoring/scoring.ts';
import { CARD_CTX } from './support/mission-cards.ts';

type Obj = { [key: string]: any };
const PRIMARY_NOOP: Partial<CommandMissionsPort> = {
  on_turn_start_11e: () => {},
  score_primary_objectives: () => {},
  get_pending_condemn_choice_11e: () => ({}),
  get_pending_relic_setup_11e: () => ({}),
};

/** A Command (or Scoring) phase of round 2; `shaken` units of player 1 must take a battle-shock test they cannot pass. */
function game(fixed: boolean, shaken = 0, phase: number = Phase.COMMAND): { ctx: EngineContext; s: Obj; act: (a: Obj) => Obj; refusal: (a: Obj) => string; offers: (t: string) => Obj[] } {
  const units: Obj = {};
  for (let i = 0; i < 2; i++) for (const owner of [1, 2]) {
    const id = `U${owner}_${i}`;
    const weak = owner === 1 && i < shaken;
    units[id] = {
      id, owner, status: UnitStatus.DEPLOYED, flags: {}, meta: { name: id, keywords: ['INFANTRY'], abilities: [], stats: { leadership: weak ? 13 : 7, move: 6 } },
      models: Array.from({ length: 10 }, (_, m) => ({ id: `m${m}`, alive: !weak || m < 3, wounds: 1, current_wounds: !weak || m < 3 ? 1 : 0, base_mm: 32, base_type: 'circular', position: { x: 300 + (m % 5) * 55, y: owner * 800 + i * 200 + Math.floor(m / 5) * 55 } })),
    };
  }
  const s: Obj = {
    meta: { phase, battle_round: 2, active_player: 1, first_turn_player: 1, game_config: {}, ...(fixed ? { rules_profile: rulesProfileChange()[0]!.value } : {}) },
    board: { objectives: [{ id: 'obj_center', position: { x: 880, y: 1200 }, zone: 'no_mans_land' }], terrain_features: [], deployment_zones: [] },
    units,
    players: { '1': { cp: 3, vp: 0, primary_vp: 0, secondary_vp: 0, bonus_cp_gained_this_round: 0 }, '2': { cp: 3, vp: 0, primary_vp: 0, secondary_vp: 0, bonus_cp_gained_this_round: 0 } },
    factions: {}, mission_manager: missionStateDefaults(), secondary_missions: secondaryStateDefaults(),
    stratagem_manager: { usage_history: { '1': [], '2': [] }, active_effects: [], player_faction_stratagems: { '1': [], '2': [] } },
    phase_log: [], history: [],
  };
  const ctx = createContext({ registry: engineRegistry(), data: nodeEngineData(), seeds: new SeedSource({ testModeSeed: 7 }), services: { CommandMissions: PRIMARY_NOOP }, settings: { godotDefects: godotDefectsForState(s) } as never });
  const offers = (t: string): Obj[] => (commandAvailableActions(ctx, s as never) as Obj[]).filter((a) => a.type === t);
  return {
    ctx, s, offers,
    act: (a) => { const r = dispatch(ctx, s as never, { player: 1, ...a } as never) as Obj; assert.equal(r.success, true, `${a.type}: ${r.error}`); return r.result; },
    refusal: (a) => String((phase === Phase.SCORING ? scoringPhase : commandPhase).validate(ctx, s as never, { player: 1, ...a } as never).errors?.[0] ?? ''),
  };
}
const cards = (s: Obj): Obj => s.secondary_missions.player_state['1'];

// ── SHOCK-REROLL ────────────────────────────────────────────────────────

test('GODOT DEFECT SHOCK-REROLL (faithful): a failed battle-shock roll stops for a Command Re-roll', () => {
  const { ctx, s, act } = game(false, 1);
  startPhase(ctx, s as never);
  assert.equal(act({ type: 'BATTLE_SHOCK_TEST', unit_id: 'U1_0' }).awaiting_reroll, true);
});

test('SHOCK-REROLL fixed: 15.02 does not list battle-shock rolls, so the failed roll stands and no CP can be spent on it', () => {
  const { ctx, s, act, offers, refusal } = game(true, 1);
  startPhase(ctx, s as never);
  const r = act({ type: 'BATTLE_SHOCK_TEST', unit_id: 'U1_0' });
  assert.equal(r.awaiting_reroll, undefined);
  assert.equal(r.test_passed, false);
  assert.equal(s.units.U1_0.flags.battle_shocked, true, 'battle-shocked at once');
  assert.equal(offers('USE_COMMAND_REROLL').length, 0);
  assert.match(refusal({ type: 'USE_COMMAND_REROLL' }), /Not awaiting a Command Re-roll decision/);
});

// ── SECONDARY-SWAP ──────────────────────────────────────────────────────

test('GODOT DEFECT SECONDARY-SWAP (faithful): the card goes back into the deck, and next round there is another swap', () => {
  const { ctx, s, act, offers } = game(false, 1);
  startPhase(ctx, s as never);
  const r = act({ type: 'REPLACE_SECONDARY_MISSION', mission_index: 0 });
  assert.ok(cards(s).deck.includes(r.replaced_id) && !cards(s).discard.includes(r.replaced_id));
  s.meta.battle_round = 3;
  startPhase(ctx, s as never);
  assert.ok(offers('REPLACE_SECONDARY_MISSION').length > 0);
});

test('SECONDARY-SWAP fixed: after the battle-shock tests, any active card, 1 CP; the card is discarded and one is drawn', () => {
  const { ctx, s, act, offers, refusal } = game(true, 1);
  startPhase(ctx, s as never);
  s.phase_state.command._newly_drawn_missions = []; // as with cards kept from an earlier turn
  const swap = { type: 'REPLACE_SECONDARY_MISSION', mission_index: 1 };
  assert.equal(offers(swap.type).length, 0, 'not while a test is still to be taken');
  assert.match(refusal(swap), /battle-shock tests first.*end of your Command phase/);
  act({ type: 'BATTLE_SHOCK_TEST', unit_id: 'U1_0' });
  const held = cards(s).active.length;
  assert.equal(offers(swap.type).length, held, 'every active card, not only the new ones');
  const [deck, cp] = [cards(s).deck.length, s.players['1'].cp];
  const r = act(swap);
  assert.ok(cards(s).discard.includes(r.replaced_id), 'discarded');
  assert.ok(!cards(s).deck.includes(r.replaced_id), 'not back in the deck');
  assert.equal(cards(s).active.length, held);
  assert.ok(cards(s).deck.length < deck);
  assert.equal(s.players['1'].cp, cp - 1);
});

test('SECONDARY-SWAP fixed: it is the end of the Command phase: only the end is left, and it says why', () => {
  const { ctx, s, act, refusal } = game(true);
  startPhase(ctx, s as never);
  act({ type: 'REPLACE_SECONDARY_MISSION', mission_index: 0 });
  assert.deepEqual((commandAvailableActions(ctx, s as never) as Obj[]).map((a) => a.type), ['END_COMMAND']);
  assert.match(refusal({ type: 'USE_STRATAGEM', stratagem_id: 'insane_bravery', target_unit_id: 'U1_0' }), /end of your Command phase: end the phase now/);
  assert.match(refusal({ type: 'REPLACE_SECONDARY_MISSION', mission_index: 0 }), /already swapped a secondary card in round 2: it can be done once per battle/);
  assert.equal(refusal({ type: 'END_COMMAND' }), '');
  act({ type: 'END_COMMAND' });
  assert.equal(s.meta.phase, Phase.MOVEMENT);
});

test('SECONDARY-SWAP fixed: once per battle, by each player; not with Fixed Missions; not without CP or cards', () => {
  const { ctx, s, act, offers, refusal } = game(true);
  startPhase(ctx, s as never);
  const swap = { type: 'REPLACE_SECONDARY_MISSION', mission_index: 0 };
  s.players['1'].cp = 0;
  assert.match(refusal(swap), /Not enough CP/);
  s.players['1'].cp = 3;
  cards(s).mode = 'fixed';
  assert.match(refusal(swap), /Fixed Missions cannot be swapped/);
  cards(s).mode = 'tactical';
  const deck = cards(s).deck;
  cards(s).deck = [];
  assert.match(refusal(swap), /Deck is empty/);
  cards(s).deck = deck;
  act(swap);
  act({ type: 'END_COMMAND' });
  Object.assign(s.meta, { phase: Phase.COMMAND, battle_round: 3 });
  startPhase(ctx, s as never);
  assert.equal(offers(swap.type).length, 0, 'not again in round 3');
  assert.match(refusal(swap), /once per battle/);
  assert.equal(refusal({ type: 'BEGIN_BATTLE_SHOCK_STEP' }), '', 'the rest of a later Command phase is as always');
  s.meta.active_player = 2;
  startPhase(ctx, s as never);
  assert.ok(offers(swap.type).length > 0, 'player 2 still has theirs');
});

// ── DISCARD-BEFORE-SCORE ────────────────────────────────────────────────

/** End of player 1's turn with one card met (2 VP) and one not met. */
function turnEnd(fixed: boolean): ReturnType<typeof game> & { discards: () => number[] } {
  const g = game(fixed, 0, Phase.SCORING);
  const card = (id: string, check: string): Obj => ({ ...createActiveMission(missionById(CARD_CTX, 'display_of_might')), id, name: id, scoring: { when: 'end_of_either_turn', conditions: [{ check, params: {}, vp: 2, timing: 'your_turn' }] } });
  Object.assign(cards(g.s), { initialized: true, mode: 'tactical', active: [card('met', 'enemy_unit_destroyed'), card('not_met', 'no_such_check')] });
  g.s.secondary_missions.units_destroyed_this_turn = [{ unit_id: 'U_GONE', owner: 2 }];
  startPhase(g.ctx, g.s as never);
  assert.deepEqual(cards(g.s).active.map((c: Obj) => Number(c.pending_score_vp ?? 0)), [2, 0], 'one card waits for its points');
  return { ...g, discards: () => ((scoringPhase as Obj).availableActions(g.ctx, g.s) as Obj[]).filter((a) => a.type === 'DISCARD_SECONDARY').map((a) => Number(a.mission_index)) };
}

test('GODOT DEFECT DISCARD-BEFORE-SCORE (faithful): the met card can be thrown away and its points are lost', () => {
  const { s, act, discards } = turnEnd(false);
  assert.deepEqual(discards(), [0, 1]);
  act({ type: 'DISCARD_SECONDARY', mission_index: 0 });
  act({ type: 'END_SCORING' });
  assert.notEqual(s.meta.active_player, 1, 'the turn ended');
  assert.equal(s.players['1'].secondary_vp, 0);
});

test('DISCARD-BEFORE-SCORE fixed: a met card is scored first; another card may be discarded', () => {
  const { s, act, refusal, discards } = turnEnd(true);
  assert.deepEqual(discards(), [1]);
  assert.match(refusal({ type: 'DISCARD_SECONDARY', mission_index: 0 }), /scores 2 VP as this turn ends.*choose Hold first/);
  act({ type: 'DISCARD_SECONDARY', mission_index: 1 });
  act({ type: 'END_SCORING' });
  assert.notEqual(s.meta.active_player, 1, 'the turn ended');
  assert.equal(s.players['1'].secondary_vp, 2);
  assert.ok(cards(s).discard.includes('met') && cards(s).discard.includes('not_met'));
});

test('DISCARD-BEFORE-SCORE fixed: a card the player holds back is theirs to discard', () => {
  const { s, act, refusal, discards } = turnEnd(true);
  act({ type: 'HOLD_SECONDARY', mission_id: 'met', hold: true });
  assert.deepEqual(discards(), [0, 1]);
  assert.equal(refusal({ type: 'DISCARD_SECONDARY', mission_index: 0 }), '');
  act({ type: 'HOLD_SECONDARY', mission_id: 'met', hold: false });
  assert.deepEqual(discards(), [1], 'and no longer once it is to score again');
  act({ type: 'HOLD_SECONDARY', mission_id: 'met', hold: true });
  act({ type: 'DISCARD_SECONDARY', mission_index: 0 });
  act({ type: 'END_SCORING' });
  assert.notEqual(s.meta.active_player, 1, 'the turn ended');
  assert.equal(s.players['1'].secondary_vp, 0);
});
