// Port of 40k/tests/test_secondary_score_or_hold_11e.gd (Godot: 27 passed,
// 0 failed, 2026-12-22): the manager half, same setup and asserted values.
//
// Not ported (9 checks): the "ScoringPhase: human Tactical defers, END_TURN
// resolves" and "ScoringPhase: AI still scores on entry" sections drive
// phases/ScoringPhase.gd (_on_phase_enter, HOLD_SECONDARY validate/process,
// _resolve_pending_secondary_scores), which belongs to src/phases/scoring
// (not ported in this item): "phase entry scored nothing (human)",
// "HOLD_SECONDARY offered per met card", "HOLD_SECONDARY validates",
// "HOLD_SECONDARY succeeds", "HOLD_SECONDARY rejected for unknown card",
// "END_TURN resolve scored only the unheld card", "held card survives
// END_TURN", "AI scored both cards on entry", "AI gets no pending offers".
import { CARD_CTX } from './support/mission-cards.ts';
import { test } from 'node:test';
import {
  canVoluntarilyDiscard,
  createActiveMission,
  getPendingSecondaryScores,
  initializeForGame,
  missionById,
  offerSecondaryScoringChoices,
  onTurnStart,
  resolvePendingSecondaryScores,
  scoreSecondaryMissionsForPlayer,
  setSecondaryScoreHeld,
  setupTacticalDeck,
  TIMING_END_OF_EITHER_TURN,
} from '../src/missions/secondary/index.ts';
import type { SmmWork } from '../src/missions/secondary/index.ts';
import { autoloads, Checks, liveView } from './support/smm-harness.ts';

type Obj = { [k: string]: any };

/** _timed_card: Display of Might's timing shape, gated on a kill. */
function timedCard(cardId: string): Obj {
  const m: Obj = createActiveMission(missionById(CARD_CTX, 'display_of_might'));
  m.id = cardId;
  m.name = cardId;
  m.scoring = {
    when: TIMING_END_OF_EITHER_TURN,
    conditions: [
      { check: 'enemy_unit_destroyed', params: {}, vp: 2, timing: 'your_turn' },
      { check: 'enemy_unit_destroyed', params: {}, vp: 5, timing: 'opponent_turn' },
    ],
  };
  return m;
}

function reset(gs: Obj, w: SmmWork): Obj {
  gs.meta.active_player = 1;
  gs.meta.battle_round = 2;
  gs.players['1'].vp = 0;
  gs.players['1'].secondary_vp = 0;
  initializeForGame(w);
  setupTacticalDeck(w, 1);
  setupTacticalDeck(w, 2);
  const s1: Obj = w.d.player_state['1'];
  s1.active = [timedCard('card_a'), timedCard('card_b')];
  s1.secondary_vp = 0;
  s1.secondary_vp_this_turn = 0;
  w.d.player_state['2'].active = [];
  w.d.units_destroyed_this_turn.length = 0;
  w.d.units_destroyed_this_turn.push({ unit_id: 'U_ENEMY', owner: 2 });
  return s1;
}

const ids = (s: Obj): string[] => s.active.map((m: Obj) => m.id);

test('test_secondary_score_or_hold_11e (18 of 27 checks; see header)', () => {
  const { gs, w } = autoloads();
  const C = new Checks();
  const check = C.check.bind(C);
  const pending = (p: number) => getPendingSecondaryScores(liveView(gs, w), p);
  check('autoloads present', typeof w.d === 'object' && typeof gs.meta === 'object');
  gs.meta.game_config = { player1_type: 'HUMAN', player2_type: 'HUMAN' };

  // -- manager: offer does not score --
  let s1 = reset(gs, w);
  const offers = offerSecondaryScoringChoices(w, 1);
  check('both met cards offered', offers.length === 2, offers);
  check('offer is the your-turn payout (2 VP)', offers.length === 2 && offers[0].vp === 2);
  check('no VP awarded by the offer', s1.secondary_vp === 0, s1.secondary_vp);
  check('both cards still active', ids(s1).length === 2);
  check('pending list exposes both', pending(1).length === 2);

  // -- manager: hold one, default-score the other --
  const holdRes = setSecondaryScoreHeld(w, 1, 'card_a', true);
  check('hold accepted', holdRes.success, holdRes);
  check('hold rejected for a card with nothing pending', !setSecondaryScoreHeld(w, 1, 'nope', true).success);
  const results = resolvePendingSecondaryScores(w, 1);
  check('only the undecided card scored', results.length === 1 && results[0].mission_id === 'card_b', results);
  check('2 VP awarded', s1.secondary_vp === 2, s1.secondary_vp);
  check('held card still active, scored card discarded', JSON.stringify(ids(s1)) === JSON.stringify(['card_a']), ids(s1));
  check('pending offer cleared', pending(1).length === 0);
  check('held card never marked achieved', !(s1.active[0].achieved ?? false));
  check('held card can still be discarded for CP', canVoluntarilyDiscard(liveView(gs, w), 1, 0).allowed);

  // -- held card scores the bigger payout at end of opponent's turn --
  onTurnStart(w, 2);
  w.d.units_destroyed_this_turn.push({ unit_id: 'U_ENEMY2', owner: 2 });
  gs.meta.active_player = 2;
  const oppResults = scoreSecondaryMissionsForPlayer(w, 1);
  check('held card scores 5 VP at end of opponent\'s turn', oppResults.length === 1 && oppResults[0].vp_earned === 5, oppResults);
  check('total 7 VP (2 + 5)', s1.secondary_vp === 7, s1.secondary_vp);

  // -- un-hold restores scoring --
  s1 = reset(gs, w);
  offerSecondaryScoringChoices(w, 1);
  setSecondaryScoreHeld(w, 1, 'card_a', true);
  setSecondaryScoreHeld(w, 1, 'card_a', false);
  check('un-held card scores at resolve', resolvePendingSecondaryScores(w, 1).length === 2);

  // -- stale offers never survive a new turn --
  s1 = reset(gs, w);
  offerSecondaryScoringChoices(w, 1);
  onTurnStart(w, 2);
  check('on_turn_start clears offers', pending(1).length === 0);

  if (C.passed !== 18) throw new Error(`expected 18 ported checks, ran ${C.passed}`);
});
