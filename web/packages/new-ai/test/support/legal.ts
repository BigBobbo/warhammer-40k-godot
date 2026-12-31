// One whole game under the referee: the test behind "plays complete, legal games".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bestParts, createMovementExpert, createMoveModel } from '../../src/index.ts';
import type { BrainOptions, ExpertTeam } from '../../src/index.ts';
import { anyWeights, trainedWeights } from './move-weights.ts';
import { playGame } from './play.ts';
import type { ArmyId, BoardId, GameSetup, OtherBoard } from './game.ts';
import { Referee } from './referee.ts';
import { randomRoster } from './roster.ts';
import type { Faction } from './roster.ts';

/** Every rule the referee must have had cause to look at in a whole game, so a silent referee cannot pass. */
const LOOKED_AT = ['deploy in own zone', '03.01 on the table', '03.01 not on another model', '13.06 not in a wall', '13.06 not through walls', '03.01 not through enemies', '09 normal distance', '09 ends unengaged', '03.03 coherency', '04.02 in range', '11.02 charge roll is 2D6', '11.04 engaged with every target', '03.03 coherent at the end of the turn'];

/** Primary missions that pay for an action of their own: the AI has to start it to score them. */
const BY_ACTION = ['secure_asset', 'sabotage', 'vanguard_operation', 'gather_intel', 'surveil_the_foe', 'triangulation', 'smoke_and_mirrors', 'vital_link', 'extract_relic', 'death_trap'];

const GAMES = 4;

/** A game of `seed`; when it gave the referee no cause to look at some rule (no charge landed, say), another of the next seed too. */
/** `best`: with the version that plays people (src/best.ts) in both seats, instead of the hand-written parts. */
export function legalGame(board: BoardId | OtherBoard, first: ArmyId, seed: number, best = false): void {
  test(`board ${board}, ${first} in seat 1${best ? ', best version' : ''}: both seats play a complete, legal game (seed ${seed})`, () => {
    const looked = new Set<string>();
    for (let s = seed; s < seed + GAMES && (s === seed || LOOKED_AT.some((r) => !looked.has(r))); s++) {
      for (const [rule, n] of Object.entries(oneGame(board, first, s, best ? bestParts() : {}))) if (n > 0) looked.add(rule);
    }
    for (const rule of LOOKED_AT) assert.ok(looked.has(rule), `the referee never checked: ${rule}`);
  });
}

/** One game in which `expert` offers three times its usual ideas and both seats often take another than the best: the odd ones have to be legal too. */
export function legalWideGame(expert: keyof ExpertTeam, board: BoardId, first: ArmyId, seed: number): void {
  test(`${expert}: three times the ideas, chosen loosely, still a complete, legal game (seed ${seed})`, () => { oneGame(board, first, seed, { ...bestParts(), wide: { expert, times: 3 }, noise: 0.03 }); });
}

/** One game in which the movement model scores the moves, guides and all. Without `trained`: weights made up on the spot, so that the oddest moves come up. */
export function legalModelGame(board: BoardId, first: ArmyId, seed: number, trained: boolean): void {
  const weights = trained ? trainedWeights() : anyWeights(302, 160, seed);
  test(`the movement model${trained ? '' : ' with made-up weights'} on board ${board}, ${first} in seat 1: a complete, legal game (seed ${seed})`, () => {
    assert.ok(weights, 'there are no trained weights');
    oneGame(board, first, seed, { ...bestParts(), experts: { movement: createMovementExpert({ model: createMoveModel(weights), guides: true, keep: trained ? 2 : 3 }) }, ...(trained ? {} : { noise: 0.03 }) });
  });
}

/** One game between two random lists (test/support/roster.ts), units nobody built the AI around: just as complete and legal. */
export function legalListGame(one: Faction, two: Faction, seed: number, points = 2000, parts: Partial<BrainOptions> = bestParts()): void {
  test(`random lists, ${one} against ${two}, ${points} points: a complete, legal game (seed ${seed})`, () => {
    oneGame((['A', 'B', 'C'] as const)[seed % 3]!, 'custodes', seed, parts, [randomRoster(one, seed, { points }), randomRoster(two, seed + 500000, { points })]);
  });
}

/** Plays one game to the end, asserts that it was legal, and returns how often the referee looked at each rule. */
function oneGame(board: BoardId | OtherBoard, first: ArmyId, seed: number, parts: Partial<BrainOptions>, lists?: GameSetup['lists']): Record<string, number> {
  let referee: Referee | null = null;
  const started = { 1: 0, 2: 0 };
  const r = playGame({ board, first, seed, ...(lists ? { lists } : {}) }, {
    brain: () => parts,
    onSend: (seat, action, before, room, ok) => {
      referee ??= new Referee(before);
      if (ok) referee.saw(action, room.state);
      if (ok && action.type === 'START_ACTION') started[seat]++;
    },
  });
  assert.ok(r.ended, `seed ${seed}: the game stopped in round ${r.round} after ${r.actions} actions`);
  assert.equal(r.round, 5);
  assert.ok(referee);
  assert.deepEqual((referee as Referee).breaches, [], `seed ${seed}: the referee saw broken rules`);
  for (const seat of [1, 2] as const) {
    assert.deepEqual(r.stats[seat].refused, [], `seat ${seat}: the game refused an action`);
    assert.equal(r.stats[seat].fallbacks, 0, `seat ${seat}: an expert had no answer`);
    assert.ok(r.stats[seat].actions > (lists ? 20 : 50), `seat ${seat} hardly played (${r.stats[seat].actions} actions)`);
    const card = String((r.room.state as { mission_manager?: { player_primary_missions?: Record<string, { id?: string }> } }).mission_manager?.player_primary_missions?.[seat]?.id);
    if (BY_ACTION.includes(card)) assert.ok(started[seat] > 0, `seat ${seat} never started the action of ${card}`);
  }
  assert.ok(lists ? r.vp[1] + r.vp[2] > 0 : r.vp[1] > 0 && r.vp[2] > 0, `victory points ${r.vp[1]}-${r.vp[2]}`);
  return (referee as Referee).checked;
}
