// The multiplayer core against a recorded Godot game (codex-free cf_g01): two
// in-process clients (P1, P2) play the game's opening through a server Room
// — every recorded action plus the unrecorded phase-ending ones, each sent by
// its player over a JSON transport. After every result:
//   * the room's state hashes (state + extended) equal Godot's recording;
//   * each connected client's state hashes equal the room's, and its whole
//     state equals the room's (not only the hashed parts).
// Then: a client is killed mid-game and rejoins (catch-up from its last
// seq), a client that lost its state rejoins from a snapshot, a corrupted
// client detects the desync and resyncs, and the room survives a server
// restart (rebuilt from the store) and plays on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startPhase } from '@w40k/engine/core';
import { cloneValue } from '@w40k/engine/core';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InProcessLink, KvRoomStore, MemoryRoomStore, Room, stateHashes } from '../src/index.ts';
import type { RoomRecord, RoomStore } from '../src/index.ts';
import { openNodeSqliteStore } from '../src/node-sqlite.ts';
import { GodotCursor, freshContext, loadOpening, localEffect } from './support/cf-opening.ts';

type Dict = { [key: string]: any };

const opening = loadOpening();
const TOKENS = { '1': 'tok-p1', '2': 'tok-p2' };

test('the opening script: battle round 1 of cf_g01 as the engine replays it (recorded actions, phase-ending ones included)', () => {
  const s = opening.script;
  assert.ok(s.length >= 90, `${s.length} actions`);
  assert.ok(s.every((e) => e.round === 1));
  // exporter 2.1.0 records the phase-completing actions (END_COMMAND, END_MOVEMENT, ...); a 2.0.0 bundle had them inferred
  const phaseEnding = s.filter((e) => /^END_/.test(String(e.action.type)));
  assert.ok(phaseEnding.length >= 2, `${phaseEnding.length} phase-ending actions (END_COMMAND, END_MOVEMENT, ...)`);
  const inferred = s.filter((e) => e.step === undefined).length;
  if (opening.source.recordsPhaseCompletions === true) {
    assert.equal(inferred, 0, 'every action of a 2.1.0 bundle is a recorded step');
    // the phases that complete inside process_action (Godot never passed these on before 2.1.0); END_SCORING is an ordinary step
    const completing = phaseEnding.filter((e) => /^END_(COMMAND|MOVEMENT|SHOOTING|CHARGE|FIGHT)$/.test(String(e.action.type)));
    assert.ok(completing.length >= 5);
    assert.deepEqual(completing.filter((e) => (opening.source.steps[e.step!] as { phaseCompleting?: boolean }).phaseCompleting !== true).map((e) => `${e.action.type}@${e.step}`), [], 'recorded as phase completions');
  } else {
    assert.ok(inferred >= 2, `${inferred} unrecorded phase-ending actions`);
  }
  // the recorded ones are Godot's actions in order
  const steps = s.filter((e) => e.step !== undefined).map((e) => e.step!);
  assert.deepEqual(steps, [...steps].sort((a, b) => a - b));
});

function newRoom(store: RoomStore = new MemoryRoomStore()): { room: Room; store: RoomStore } {
  const state = cloneValue(opening.source.initialState);
  const room = Room.create({ room: 'cf_g01', ctx: freshContext(opening.source), state, tokens: TOKENS, store, rngSeeds: 'none', localEffect, snapshotEvery: 25, keepResults: 40, config: { bundle: 'cf_g01' }, spectators: {} });
  return { room, store };
}

function links(room: Room): { [p: number]: InProcessLink } {
  return { 1: new InProcessLink(room, { player: 1, token: TOKENS['1'], localEffect }), 2: new InProcessLink(room, { player: 2, token: TOKENS['2'], localEffect }) };
}

function assertInSync(room: Room, ls: { [p: number]: InProcessLink }, where: string): void {
  const rh = stateHashes(room.state);
  for (const p of [1, 2]) {
    const l = ls[p];
    if (!l.connected) continue;
    assert.equal(l.client.seq, room.currentSeq, `${where}: P${p} seq`);
    assert.deepEqual(l.client.hashes(), rh, `${where}: P${p} hashes`);
    assert.deepEqual(l.client.desyncs, [], `${where}: P${p} desyncs`);
  }
}

/**
 * Where Godot's recording is after the room's result: a recorded action moves
 * the cursor to its own step; every phase the dispatch entered (phase_changed
 * events) is the next phase step. The hash there must be the room's.
 */
function checkGodot(room: Room, cur: GodotCursor, e: { step?: number } | null, last: boolean, where: string): void {
  const res = room.lastResult();
  const at = cur.advance(e?.step, res.events);
  if (last && opening.lastEntersUnportedPhase) return; // the final dispatch enters an unported phase
  const st = opening.source.steps[at];
  const h = stateHashes(room.state);
  assert.equal(h.state, st.hashAfter, `${where}: room state hash vs Godot step ${at}`);
  if (st.extendedHashAfter !== undefined) assert.equal(h.extended, st.extendedHashAfter, `${where}: room extended hash vs Godot step ${at}`);
}

/** Play script[from..to) through the clients; each entry is sent by its action's player. */
function play(room: Room, ls: { [p: number]: InProcessLink }, from: number, to: number, cur: GodotCursor): void {
  for (let i = from; i < to; i++) {
    const e = opening.script[i];
    const p = Math.trunc(Number(e.action.player ?? room.state.meta.active_player));
    const link = ls[p];
    assert.ok(link.connected, `script ${i} ${e.action.type}: P${p} is not connected`);
    const before = room.currentSeq;
    link.client.submit(e.action, `s${i}`);
    assert.deepEqual(link.client.rejections, [], `script ${i} ${e.action.type} (P${p}) rejected`);
    assert.equal(room.currentSeq, before + 1, `script ${i} ${e.action.type}: one result`);
    checkGodot(room, cur, e, i === opening.script.length - 1, `script ${i} ${e.action.type}`);
    assertInSync(room, ls, `script ${i} ${e.action.type}`);
  }
}

function begin(room: Room, ls: { [p: number]: InProcessLink }): GodotCursor {
  assert.ok(ls[1].connect() && ls[2].connect());
  assert.ok(room.start().ok);
  const cur = new GodotCursor(opening.source);
  checkGodot(room, cur, null, false, 'START_GAME');
  assertInSync(room, ls, 'start');
  return cur;
}

test('two clients play the cf_g01 opening through a Room: every hash equals the recording, clients equal the room', () => {
  const { room } = newRoom();
  const ls = links(room);
  const watcher = new InProcessLink(room, { player: 0, token: '', localEffect, spectator: { id: 'spectator' } });
  assert.ok(watcher.connect());
  const cur = begin(room, ls);
  play(room, ls, 0, opening.script.length, cur);
  for (const p of [1, 2]) assert.deepEqual(ls[p].client.state, JSON.parse(JSON.stringify(room.state)), `P${p} whole state equals the room's`);
  assert.deepEqual(watcher.client.state, JSON.parse(JSON.stringify(room.state)), "the spectator's state equals the room's");
  assert.deepEqual(watcher.client.desyncs, []);
  assert.ok(room.currentSeq >= 90);
  // results carry the handler's result data for the UI (Godot's action result: dice, log text, ...), never `changes`
  const results = ls[2].received.filter((m) => m.t === 'result') as unknown as Array<{ action: { type: string }; result?: { [k: string]: unknown } }>;
  assert.ok(results.length >= 90);
  for (const r of results.filter((x) => x.action.type !== 'START_GAME')) {
    assert.equal(typeof r.result, 'object', `${r.action.type} carries its result`);
    assert.equal('changes' in r.result!, false);
  }
  assert.ok(results.some((r) => Array.isArray(r.result?.dice) && (r.result!.dice as unknown[]).length > 0), 'some result carries dice');
});

/** First script index where the active player acts alone for a while (P1's COMMAND/MOVEMENT). */
function soloStretch(player: number, min: number): number {
  const s = opening.script;
  for (let i = 0; i < s.length - min; i++) if (s.slice(i, i + min).every((e) => Number(e.action.player) === player)) return i;
  throw new Error('no solo stretch');
}

test('a client killed mid-game rejoins: catch-up from its last seq, then a client without state rejoins from a snapshot', () => {
  const { room } = newRoom();
  const ls = links(room);
  const cur = begin(room, ls);
  const k = soloStretch(1, 12);
  play(room, ls, 0, k, cur);
  // P2's connection dies; P1 plays on alone.
  ls[2].kill();
  assert.equal(ls[1].client.presence.get(2), false, 'P1 is told P2 left');
  const lastSeen = ls[2].client.seq;
  play(room, ls, k, k + 10, cur);
  assert.ok(room.currentSeq > lastSeen);
  // Rejoin with lastSeq: the missed results come as one catch_up.
  assert.ok(ls[2].connect());
  const cu = ls[2].received.at(-1)!;
  assert.equal(cu.t, 'catch_up');
  assert.equal((cu as { results: unknown[] }).results.length, room.currentSeq - lastSeen);
  assertInSync(room, ls, 'after catch-up');
  assert.equal(ls[1].client.presence.get(2), true);
  // A client that lost its state (fresh tab): rejoin from a snapshot.
  ls[2].kill();
  ls[2].client.dropState();
  assert.ok(ls[2].connect());
  assert.equal(ls[2].received.at(-1)!.t, 'snapshot');
  assertInSync(room, ls, 'after snapshot rejoin');
  play(room, ls, k + 10, opening.script.length, cur);
});

test('a rejoin older than the kept log gets a snapshot', () => {
  const { room } = newRoom();
  const ls = links(room);
  const cur = begin(room, ls);
  const k = soloStretch(1, 12);
  play(room, ls, 0, k, cur);
  ls[2].kill();
  // keepResults is 40: fall more than 40 results behind. P2's seat keeps playing from another
  // device (a second connection for the same seat replaces the first, like a new tab).
  const ls1only = { 1: ls[1], 2: new InProcessLink(room, { player: 2, token: TOKENS['2'], localEffect }) };
  ls1only[2].connect();
  play(room, ls1only, k, opening.script.length, cur);
  ls1only[2].kill();
  assert.ok(room.currentSeq - ls[2].client.seq > 40);
  assert.ok(ls[2].connect());
  assert.equal(ls[2].received.at(-1)!.t, 'snapshot');
  assertInSync(room, { 1: ls[1], 2: ls[2] }, 'after an old rejoin');
});

test('a corrupted client detects the desync on the next result and resyncs from a snapshot', () => {
  const { room } = newRoom();
  const ls = links(room);
  const cur = begin(room, ls);
  play(room, ls, 0, 5, cur);
  // Corrupt P2's copy (a lost write).
  const u = Object.keys(ls[2].client.state!.units)[0];
  ls[2].client.state!.units[u].owner = 99;
  const e5 = opening.script[5];
  ls[Number(e5.action.player)].client.submit(e5.action);
  cur.advance(e5.step, room.lastResult().events);
  const kinds = ls[2].client.desyncs.map((d) => d.kind);
  assert.deepEqual(kinds, ['hash']);
  // The client asked for a snapshot and got it: back in sync.
  assert.equal(ls[2].received.at(-1)!.t, 'snapshot');
  assert.deepEqual(ls[2].client.hashes(), stateHashes(room.state));
  ls[2].client.desyncs.length = 0;
  play(room, ls, 6, 20, cur);
});

/** localStorage's API over a Map (what a host page's KvRoomStore writes to). */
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

for (const kind of ['memory', 'sqlite', 'kv'] as const) test(`server restart (${kind} store): the room is rebuilt from the store (snapshot + stored results) and play continues hash-exact`, () => {
  const dir = kind === 'sqlite' ? mkdtempSync(join(tmpdir(), 'w40k-net-cf-')) : '';
  try {
  const file = join(dir, 'rooms.db');
  const kv = new MapKv();
  const { room, store: first } = newRoom(kind === 'sqlite' ? openNodeSqliteStore(file) : kind === 'kv' ? new KvRoomStore(kv) : new MemoryRoomStore());
  const ls = links(room);
  const cur = begin(room, ls);
  // Up to the end of the first COMMAND (before any AI window decision of the bundle is consumed).
  const cmdEnd = opening.script.findIndex((e) => e.action.type === 'END_COMMAND');
  assert.ok(cmdEnd > 0);
  play(room, ls, 0, cmdEnd + 1, cur);
  const seq = room.currentSeq;
  const hashes = stateHashes(room.state);
  // The process dies. A new room comes back from the store with a fresh engine context.
  if (kind === 'sqlite') (first as ReturnType<typeof openNodeSqliteStore>).close();
  // (kv: the page reloads — a new store object over the same localStorage)
  const store = kind === 'sqlite' ? openNodeSqliteStore(file) : kind === 'kv' ? new KvRoomStore(kv) : first;
  const room2 = Room.restore(store, 'cf_g01', (rec: RoomRecord) => {
    assert.equal(rec.config.bundle, 'cf_g01');
    return freshContext(opening.source);
  }, { rngSeeds: 'none', localEffect, snapshotEvery: 25, keepResults: 40 });
  assert.equal(room2.currentSeq, seq);
  assert.deepEqual(stateHashes(room2.state), hashes);
  assert.equal(room2.ctx.seeds.counter, room.ctx.seeds.counter, 'the test-seed RNG counter is restored');
  // Both clients reconnect to the new process (catch-up of nothing) and play on.
  const ls2 = { 1: new InProcessLink(room2, { player: 1, token: TOKENS['1'], localEffect }), 2: new InProcessLink(room2, { player: 2, token: TOKENS['2'], localEffect }) };
  ls2[1].client.state = ls[1].client.state;
  ls2[1].client.seq = ls[1].client.seq;
  ls2[2].client.state = ls[2].client.state;
  ls2[2].client.seq = ls[2].client.seq;
  assert.ok(ls2[1].connect() && ls2[2].connect());
  assertInSync(room2, ls2, 'after restart');
  play(room2, ls2, cmdEnd + 1, opening.script.length, cur);
  if (kind === 'sqlite') (store as ReturnType<typeof openNodeSqliteStore>).close();
  } finally {
    if (dir !== '') rmSync(dir, { recursive: true, force: true });
  }
});

test('seat checks: wrong token, wrong player claim, out of turn', () => {
  const { room } = newRoom();
  const bad = new InProcessLink(room, { player: 2, token: 'nope', localEffect });
  assert.equal(bad.connect(), false);
  assert.match(bad.client.errors[0] ?? '', /bad seat or token/);
  const ls = links(room);
  ls[1].connect();
  ls[2].connect();
  room.start();
  const first = opening.script[0].action;
  const owner = Number(first.player);
  const other = owner === 1 ? 2 : 1;
  ls[other].client.submit(first);
  assert.match(ls[other].client.rejections.at(-1)!.reason, /Player ID mismatch/);
  ls[other].client.submit({ ...first, player: other });
  assert.match(ls[other].client.rejections.at(-1)!.reason, /Not your turn/);
  assert.equal(room.currentSeq, 1, 'nothing applied');
  void startPhase;
});

test('no engine write outside its Tx in this opening (Y4 fixed the loadout memo written by the overwatch offer queries)', () => {
  const { room } = newRoom();
  const ls = links(room);
  const cur = begin(room, ls);
  play(room, ls, 0, opening.script.length, cur);
  assert.deepEqual(room.untrackedLog, [], 'the safety net stayed silent');
});
