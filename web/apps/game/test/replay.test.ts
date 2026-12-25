// Replays (src/core/replay.ts, Godot ReplayManager): a hot-seat game on the cf_g01 opening is recorded
// from its seats' message streams, through a reload (the recording resumes), and played back: the
// replayed state at every recorded step hashes as the room's state did then. A parity recording
// bundle plays through bundleSource (state at each step = @w40k/board stateAtAction, Godot's state).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { cloneValue } from '@w40k/engine/core';
import { parseGodotJson } from '@w40k/engine/state';
import { stateHashes } from '@w40k/net';
import type { ServerMessage } from '@w40k/net';
import { stateAtAction } from '@w40k/board/bundle';
import { LocalGame } from '../src/core/online.ts';
import { bundleSource, describeAction, FILTERED_ACTIONS, formatSpeed, isBundle, isStoredReplay, MAX_REPLAYS, memoryReplayStore, nextSpeed, Playback, ReplayRecorder, replaySource, saveCapped } from '../src/core/replay.ts';
import type { StoredReplay } from '../src/core/replay.ts';
import { freshContext, loadOpening, localEffect } from '@w40k/net/test-support/cf-opening';

const opening = loadOpening();

class MapKv {
  readonly m = new Map<string, string>();
  getItem(k: string): string | null {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.m.set(k, String(v));
  }
  removeItem(k: string): void {
    this.m.delete(k);
  }
}

test('a hot-seat game is recorded from its message streams (through a reload) and replays hash-exact', async () => {
  const kv = new MapKv();
  let rec = ReplayRecorder.start('local-r', 'cf_g01 hot-seat', 'hotseat', 1000, localEffect);
  const feed = (_p: number, m: ServerMessage): void => rec.onMessage(m, 2000);
  const opts = { roomId: 'local-r', kv, ctxFor: () => freshContext(opening.source), localEffect, humanSeats: [1, 2], onMessage: feed };
  let g = LocalGame.create(opts, cloneValue(opening.source.initialState), { bundle: 'cf_g01' });
  // the room's state hashes after every result, by seq: seq 0 (the seats' snapshot), START_GAME, the script
  g.connect();
  const roomHash = new Map<number, unknown>([[g.room.currentSeq, stateHashes(g.room.state)]]);
  g.startIfNew();
  roomHash.set(g.room.currentSeq, stateHashes(g.room.state));
  const s = opening.script;
  const play = (from: number, to: number): void => {
    for (let i = from; i < to; i++) {
      const p = Math.trunc(Number(s[i].action.player ?? g.room.state.meta.active_player));
      const before = g.room.currentSeq;
      g.client(p).submit(s[i].action);
      assert.equal(g.room.currentSeq, before + 1, `script ${i}`);
      roomHash.set(g.room.currentSeq, stateHashes(g.room.state));
    }
  };
  play(0, 40);
  assert.equal(rec.lastSeq, g.room.currentSeq, 'every result recorded once (both seats fed)');
  assert.equal(rec.replay.meta.results, g.room.currentSeq - Number(rec.replay.initial.__seq));
  assert.match(rec.replay.meta.title, / vs /);

  // reload: the recording is stored, the game resumes, the recorder continues it
  const store = memoryReplayStore();
  await store.save(rec.replay);
  g.close();
  rec = ReplayRecorder.resume((await store.load('local-r'))!, localEffect);
  g = LocalGame.resume(opts)!;
  g.begin();
  play(40, 80);
  assert.equal(rec.lastSeq, g.room.currentSeq);
  assert.equal(rec.replay.meta.gaps, 0, 'the resumed seat snapshot is the recorded seq: no gap');
  g.concede(2);
  assert.equal(rec.replay.meta.status, 'complete');
  assert.equal(rec.replay.meta.winner, 1);

  // playback: every entry's state hashes as the room's did at that seq
  const r: StoredReplay = JSON.parse(JSON.stringify(rec.replay));
  const src = replaySource(r);
  for (let k = 0; k <= r.entries.length; k++) {
    const seq = k === 0 ? Number(r.initial.__seq) : r.entries[k - 1].seq;
    assert.deepEqual(stateHashes(src.stateAtEntry(k) as never), roomHash.get(seq), `entry ${k} (seq ${seq})`);
  }
  // steps skip the filtered actions; the last step is the final state
  const filtered = r.entries.filter((e) => e.kind === 'result' && FILTERED_ACTIONS.includes(String(e.action.type))).length;
  assert.equal(src.count, r.entries.length - filtered);
  assert.equal(r.meta.steps, src.count);
  assert.deepEqual(stateHashes(src.stateAt(src.count) as never), stateHashes(g.room.state));
  assert.equal(src.step(0).kind, 'initial_state');
  for (let k = 1; k <= src.count; k++) {
    const st = src.step(k);
    assert.match(st.text, /^P[12]: /, `step ${k}`);
    assert.equal(st.text.slice(1, 2), String(st.activePlayer), `step ${k}: coloured by the player who acted (${st.text})`);
  }
  assert.ok(isStoredReplay(r) && !isBundle(r));
});

test('a recorder past a gap waits for the next snapshot and records it as a resync entry', () => {
  const rec = ReplayRecorder.start('x', 'x', 'join', 1);
  const st = cloneValue(opening.source.initialState) as never;
  rec.onMessage({ t: 'snapshot', v: 1, room: 'x', player: 2, seq: 3, state: st, hashes: stateHashes(st), reason: 'join' } as ServerMessage, 1);
  assert.equal(rec.lastSeq, 3);
  rec.onMessage({ t: 'result', seq: 5, action: { type: 'END_DEPLOYMENT' }, by: 1, batches: [], hashes: stateHashes(st), phase: 1, events: [] } as ServerMessage, 2);
  assert.equal(rec.replay.entries.length, 0, 'a result past a gap is not recorded');
  rec.onMessage({ t: 'snapshot', v: 1, room: 'x', player: 2, seq: 7, state: st, hashes: stateHashes(st), reason: 'resync' } as ServerMessage, 3);
  assert.deepEqual(rec.replay.entries.map((e) => [e.kind, e.seq]), [['snapshot', 7]]);
  assert.equal(rec.replay.meta.gaps, 1);
  assert.equal(replaySource(rec.replay).step(1).kind, 'resync');
});

test('the store keeps the newest MAX_REPLAYS (Godot MEM-3 on web: 5)', async () => {
  const store = memoryReplayStore();
  for (let i = 0; i < 7; i++) {
    const r = ReplayRecorder.start(`r${i}`, `game ${i}`, 'hotseat', 100 + i).replay;
    await saveCapped(store, r);
  }
  assert.equal(MAX_REPLAYS, 5);
  assert.deepEqual((await store.list()).map((m) => m.id), ['r6', 'r5', 'r4', 'r3', 'r2']);
});

test('Godot event descriptions, speeds and the playback clock', () => {
  const st = { units: { U_A: { meta: { name: 'Boyz' } }, U_B: { meta: { name: 'Custodian Guard' } } }, meta: { active_player: 2 } };
  assert.equal(describeAction({ type: 'SHOOT', player: 1, unit_id: 'U_A', target_unit_id: 'U_B' }, st), 'P1: Boyz shot at Custodian Guard');
  assert.equal(describeAction({ type: 'END_MOVEMENT' }, st), 'P2: Ended Movement Phase');
  assert.equal(describeAction({ type: 'FOO', player: 1, unit_id: 'U_A' }, st), 'P1: FOO: Boyz');
  assert.equal(describeAction({ type: 'FOO', player: 1 }, st), 'P1: FOO');
  assert.equal(describeAction({ type: 'SHOOT', player: 1, _ai_description: 'AI shoots' }, st), 'P1: AI shoots');
  assert.equal(describeAction({ type: 'SHOOT', player: 1 }, st, 'Boyz hit 3 times'), 'P1: Boyz hit 3 times');
  assert.deepEqual([1, 2, 4, 0.5].map(nextSpeed), [2, 4, 0.5, 1]);
  assert.deepEqual([1, 2, 4, 0.5].map(formatSpeed), ['1x', '2x', '4x', '0.5x']);
  const pb = new Playback(5);
  assert.equal(pb.tick(5000), 0, 'paused: no advance');
  assert.equal(pb.toggle(), true);
  assert.equal(pb.tick(999), 0);
  assert.equal(pb.tick(1), 1, '1x: one step per second');
  pb.cycleSpeed();
  assert.equal(pb.tick(1000), 3, '2x: two per second');
  assert.equal(pb.tick(10_000), 5);
  assert.equal(pb.playing, false, 'stops at the end');
  assert.equal(pb.toggle(), false, 'nothing to play at the end');
  assert.equal(pb.jump(-3), 0);
  assert.equal(pb.jump(99), 5);
});

test('a parity recording bundle plays through bundleSource (Godot state at every step)', () => {
  const file = new URL('../../../packages/engine/test/fixtures/replay-coverage/g207_ovc_disruption_vs_purge_the_foe_1_5207.json.gz', import.meta.url);
  const b = parseGodotJson(gunzipSync(readFileSync(file)).toString('utf8')) as never as { actions: Array<{ action: { type: string }; state_hash_after?: number }>; initial_snapshot: { [k: string]: unknown } };
  assert.ok(isBundle(b));
  const src = bundleSource(b as never);
  assert.equal(src.title, 'Orks vs Adeptus Custodes');
  const visible = b.actions.filter((a) => !FILTERED_ACTIONS.includes(a.action.type)).length;
  assert.equal(src.count, visible);
  assert.deepEqual(src.stateAt(src.count), stateAtAction(b as never, b.actions.length), 'the last step is the final state');
  assert.equal(src.step(0).text, 'Initial state');
  const s1 = src.step(1);
  assert.equal(s1.kind, 'action');
  assert.match(s1.text, /^P[12]: /);
  assert.equal(s1.phase, 0, 'FORMATIONS-start recording');
});
