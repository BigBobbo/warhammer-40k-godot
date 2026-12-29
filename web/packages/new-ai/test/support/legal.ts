// One whole game under the referee: the test behind "plays complete, legal games".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playGame } from './play.ts';
import type { ArmyId, BoardId, OtherBoard } from './game.ts';
import { Referee } from './referee.ts';

/** Every rule the referee must have had cause to look at in a whole game, so a silent referee cannot pass. */
const LOOKED_AT = ['deploy in own zone', '03.01 on the table', '03.01 not on another model', '13.06 not in a wall', '13.06 not through walls', '03.01 not through enemies', '09 normal distance', '09 ends unengaged', '03.03 coherency', '04.02 in range', '11.02 charge roll is 2D6', '11.04 engaged with every target', '03.03 coherent at the end of the turn'];

const GAMES = 4;

/** A game of `seed`; when it gave the referee no cause to look at some rule (no charge landed, say), another of the next seed too. */
export function legalGame(board: BoardId | OtherBoard, first: ArmyId, seed: number): void {
  test(`board ${board}, ${first} in seat 1: both seats play a complete, legal game (seed ${seed})`, () => {
    const looked = new Set<string>();
    for (let s = seed; s < seed + GAMES && (s === seed || LOOKED_AT.some((r) => !looked.has(r))); s++) {
      for (const [rule, n] of Object.entries(oneGame(board, first, s))) if (n > 0) looked.add(rule);
    }
    for (const rule of LOOKED_AT) assert.ok(looked.has(rule), `the referee never checked: ${rule}`);
  });
}

/** Plays one game to the end, asserts that it was legal, and returns how often the referee looked at each rule. */
function oneGame(board: BoardId | OtherBoard, first: ArmyId, seed: number): Record<string, number> {
  let referee: Referee | null = null;
  const r = playGame({ board, first, seed }, {
    onSend: (_seat, action, before, room, ok) => {
      referee ??= new Referee(before);
      if (ok) referee.saw(action, room.state);
    },
  });
  assert.ok(r.ended, `seed ${seed}: the game stopped in round ${r.round} after ${r.actions} actions`);
  assert.equal(r.round, 5);
  assert.ok(referee);
  assert.deepEqual((referee as Referee).breaches, [], `seed ${seed}: the referee saw broken rules`);
  for (const seat of [1, 2] as const) {
    assert.deepEqual(r.stats[seat].refused, [], `seat ${seat}: the game refused an action`);
    assert.equal(r.stats[seat].fallbacks, 0, `seat ${seat}: an expert had no answer`);
    assert.ok(r.stats[seat].actions > 50, `seat ${seat} hardly played (${r.stats[seat].actions} actions)`);
  }
  assert.ok(r.vp[1] > 0 && r.vp[2] > 0, `victory points ${r.vp[1]}-${r.vp[2]}`);
  return (referee as Referee).checked;
}
