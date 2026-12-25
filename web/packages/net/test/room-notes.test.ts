// Game Log notes over the net (Godot NetworkManager.send_log_note -> log_note_received, GameEventLog.add_player_note):
// sanitized, numbered, broadcast to every seat (sender included) and spectator, re-sent on rejoin (each n once), and
// kept across a host restart from the store (roomState.notes; a snapshot is written when a note is posted).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InProcessLink, MemoryRoomStore, NOTE_MAX_LENGTH, Room, sanitizeNote } from '../src/index.ts';
import { ctxFor, makeRoom, seats } from './support/toy.ts';

test('notes: sanitized, numbered, to every seat and spectator (sender too); empty notes are not sent; a rejoin and a restart keep them', () => {
  const store = new MemoryRoomStore();
  const room = makeRoom({ store, spectators: {}, room: 'n' });
  const [a, b] = seats(room);
  const w = new InProcessLink(room, { player: 1, token: 'a', spectator: { id: 'w' } });
  assert.ok(w.connect());
  assert.equal(a.client.sendNote('  \n  '), false, 'empty after sanitizing: nothing sent');
  assert.equal(a.client.sendNote('  gl\nhf  '), true);
  a.client.submit({ type: 'ADD', n: 1 });
  assert.equal(room.currentSeq, 1, JSON.stringify(a.client.rejections));
  b.client.sendNote('x'.repeat(300));
  const long = sanitizeNote('x'.repeat(300));
  assert.equal(long.length, NOTE_MAX_LENGTH);
  const expect = [
    { player: 1, text: 'gl hf', seq: 0, n: 1 },
    { player: 2, text: long, seq: 1, n: 2 },
  ];
  for (const l of [a, b, w]) assert.deepEqual(l.client.notes, expect, 'every seat and the spectator, the sender included');
  assert.deepEqual(room.noteLog(), expect);
  // a rejoin (catch-up) gets the notes again, each kept once
  b.kill();
  const b2 = new InProcessLink(room, { player: 2, token: 'b' });
  assert.ok(b2.connect());
  assert.deepEqual(b2.client.notes, expect, 'a fresh client after rejoin');
  // a host restart from the store keeps them (posted after the last result: the note wrote a snapshot)
  a.client.sendNote('after the last result');
  const restored = Room.restore(store, 'n', () => ctxFor(), { rngSeeds: 'none' });
  assert.deepEqual(restored.noteLog().map((x) => [x.n, x.text, x.seq]), [[1, 'gl hf', 0], [2, long, 1], [3, 'after the last result', 1]]);
  const c = new InProcessLink(restored, { player: 1, token: 'a' });
  assert.ok(c.connect());
  assert.deepEqual(c.client.notes.map((x) => x.n), [1, 2, 3]);
});
