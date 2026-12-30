// The new AI's seat as the game app runs it (NewAiPlayer): over a NetClient, against a real Room, both seats new AI.
// One action at a time, each after the room's reply; Pause / Step / Step-by-step as for the current AI's seat; and it
// carries on in a game already under way (a resumed game).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyChanges } from '@w40k/engine/core';
import { rulesProfileChange } from '@w40k/engine/engine';
import { createEngineContext, stampTokenLoadouts } from '@w40k/engine/engine-context';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { SeedSource } from '@w40k/engine/rng';
import type { State } from '@w40k/engine/core';
import { buildNewGame } from '@w40k/board/setup';
import { InProcessLink, Room } from '@w40k/net';
import { armyText, setupTables } from './support/tables.ts';
import { NewAiPlayer } from '../src/ui/new-ai-seat.ts';
import { aiSeatsOf, humanSeatsOf, isAiPlayer, newAiSeatsOf } from '../src/core/seats.ts';
import { normalizeSettings } from '../src/core/settings.ts';

const data = nodeEngineData();
const localEffect = (s: State): void => void stampTokenLoadouts(s, data.loadout);

function table(): Room {
  const { state } = buildNewGame(setupTables(), {
    armies: { 1: { name: 'custodes_moritoi', text: armyText('custodes_moritoi') }, 2: { name: 'multiple_orkasms', text: armyText('multiple_orkasms') } },
    dispositions: { 1: 'take_and_hold', 2: 'purge_the_foe' }, terrain: 'ec14_take_and_hold_vs_purge_the_foe_a', deployment: 'hammer_anvil', seed: 5, gameId: 'new-ai', createdAt: 0,
  });
  applyChanges(state as never, rulesProfileChange() as never);
  const ctx = createEngineContext(data, { initialState: state as never }, { seeds: new SeedSource({ testModeSeed: 5n, counter: 0 }), seats: { isAi: () => false, networked: false } });
  const room = Room.create({ room: 'new-ai', ctx, state: state as State, tokens: { '1': 'a', '2': 'b' }, localEffect, rngSeeds: 'none', shareRng: true });
  return room;
}

function sit(room: Room, seat: 1 | 2, log: string[]): NewAiPlayer {
  let p: NewAiPlayer | null = null;
  const link = new InProcessLink(room, { player: seat, token: seat === 1 ? 'a' : 'b', localEffect, onMessage: (m) => p?.onMessage(m) });
  assert.ok(link.connect());
  p = new NewAiPlayer({ seat, client: link.client, data, seed: seat, started: room.currentSeq > 0, log: (l) => void log.push(l) });
  return p;
}

const until = async (what: string, f: () => boolean, ms = 60_000): Promise<void> => {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};
const quiet = (): Promise<unknown> => new Promise((r) => setTimeout(r, 700));

test('two new AIs set up over the network client; pause, step and step-by-step hold them; a fresh seat takes over mid-game', async () => {
  const room = table();
  const log: string[] = [];
  let ai = [sit(room, 1, log), sit(room, 2, log)];
  let runs = ai.map((a) => a.run());
  try {
    assert.ok(room.start().ok, 'the game starts');
    await until('both seats act', () => ai.every((a) => a.seat.stats.actions > 2));
    for (const a of ai) a.pause();
    await quiet();
    const held = room.currentSeq;
    await quiet();
    assert.equal(room.currentSeq, held, 'paused: nothing sent');
    assert.ok(ai.every((a) => a.status.status === 'paused'));

    for (const a of ai) a.step();
    await until('a step', () => room.currentSeq > held);
    await quiet();
    assert.equal(ai.reduce((n, a) => n + a.seat.stats.actions, 0), room.currentSeq - 1, 'every action got its reply');
    assert.ok(room.currentSeq - held <= 2, 'one action per seat at most');

    for (const a of ai) { a.setStepByStep(true); a.resume(); }
    await until('step-by-step waits', () => ai.some((a) => a.status.stepWaiting === true));
    await quiet();
    const at = room.currentSeq;
    await quiet();
    assert.equal(room.currentSeq, at, 'waiting for Continue');
    for (const a of ai) a.continueStep();
    await until('continue', () => room.currentSeq > at);

    // a resumed game: new seats that know nothing but what the room sends them
    for (const a of ai) a.stop();
    await Promise.all(runs);
    ai = [sit(room, 1, log), sit(room, 2, log)];
    runs = ai.map((a) => a.run());
    await until('the battle starts', () => Number(room.state.meta?.battle_round ?? 0) >= 1 && Number(room.state.meta?.phase) >= 6, 100_000);
    assert.deepEqual(ai.flatMap((a) => a.seat.stats.refused), [], 'nothing refused');
    assert.equal(ai.reduce((n, a) => n + a.seat.stats.fallbacks + a.resyncs, 0), 0);
    assert.ok(log.some((l) => /win chance \d+%/.test(l)), 'every step is explained in the log');
  } finally {
    for (const a of ai) a.stop();
    await Promise.all(runs);
  }
});

test('the new AI is a choice per seat; the current AI stays the default', () => {
  assert.deepEqual(normalizeSettings({}).newGame.aiKinds, { 1: '', 2: '' });
  assert.deepEqual(normalizeSettings({ newGame: { aiKinds: { 1: 'new', 2: 'x' } } }).newGame.aiKinds, { 1: 'new', 2: '' });
  assert.deepEqual(newAiSeatsOf('watch', undefined, { 2: 'new' }), [2]);
  assert.deepEqual(normalizeSettings({ newGame: { aiKinds: { 1: 'new_deep' } } }).newGame.aiKinds, { 1: 'new_deep', 2: '' });
  assert.deepEqual(newAiSeatsOf('watch', undefined, { 1: 'new_deep', 2: 'new' }), [1, 2]);
  assert.deepEqual(newAiSeatsOf('vs_ai', 1, { 1: 'new', 2: 'new' }), [1]);
  assert.deepEqual(newAiSeatsOf('hotseat', undefined, { 1: 'new' }), []);
  assert.deepEqual([aiSeatsOf('vs_ai', 1), humanSeatsOf('vs_ai', 1)], [[1], [2]]);
  assert.ok(isAiPlayer({ player1_type: 'HUMAN', player1_ai: 'new' }, 1) && isAiPlayer({ player2_type: 'AI' }, 2) && !isAiPlayer({ player1_type: 'HUMAN' }, 1));
});
