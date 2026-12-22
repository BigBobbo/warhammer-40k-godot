// The lockstep replica (src/replica.ts) on the cf_g01 opening: each seat's
// replica dispatches its own recorded actions locally and sends them; the
// other seat's arrive as room results and are replayed. After every result
// both replicas hash like the room (no resync). A corrupted replica, a refused
// action and a foreign result while ours are in flight all resync it to the
// client's authoritative copy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, startPhase } from '@w40k/engine/core';
import type { State } from '@w40k/engine/core';
import { SeedSource } from '@w40k/engine/rng';
import { diffPaths, InProcessLink, Replica, Room, stateHashes, syncHashes } from '../src/index.ts';
import type { RngShare } from '../src/index.ts';
import { freshContext, loadOpening, localEffect } from './support/cf-opening.ts';

const opening = loadOpening();
const TOKENS = { '1': 'a', '2': 'b' };

function setup(): { room: Room; ls: { [p: number]: InProcessLink }; reps: { [p: number]: Replica } } {
  const room = Room.create({ room: 'r', ctx: freshContext(opening.source), state: cloneValue(opening.source.initialState), tokens: TOKENS, rngSeeds: 'none', localEffect, shareRng: true });
  const reps: { [p: number]: Replica } = {};
  const ls: { [p: number]: InProcessLink } = {};
  for (const p of [1, 2]) {
    ls[p] = new InProcessLink(room, { player: p, token: TOKENS[String(p) as '1' | '2'], localEffect, onMessage: (m) => reps[p]?.onMessage(m) });
    assert.ok(ls[p].connect());
    const ctxFor = (_s: State, rng: RngShare | null) => freshContext(opening.source, rng === null ? undefined : new SeedSource({ testModeSeed: rng.testModeSeed === null ? null : BigInt(rng.testModeSeed), counter: rng.counter }));
    reps[p] = new Replica(ls[p].client, { seat: p, ctxFor, localEffect });
    reps[p].hooks.start = () => void startPhase(reps[p].ctx, reps[p].state);
  }
  return { room, ls, reps };
}

test('two replicas follow the cf_g01 opening in lockstep: own actions local + sent, the other seat\'s replayed, every hash = the room\'s', () => {
  const { room, reps } = setup();
  assert.ok(room.start().ok);
  for (const p of [1, 2]) assert.equal(reps[p].hash, stateHashes(room.state).state, `P${p} after START_GAME`);
  for (const [i, e] of opening.script.entries()) {
    const p = Math.trunc(Number(e.action.player ?? room.state.meta.active_player));
    const r = reps[p].act(structuredClone(e.action));
    assert.ok(r.success, `script ${i} ${String(e.action.type)} locally: ${r.error}`);
    for (const q of [1, 2]) {
      assert.equal(reps[q].inFlight, 0, `script ${i}: P${q} has nothing in flight`);
      assert.equal(reps[q].hash, stateHashes(room.state).state, `script ${i} ${String(e.action.type)}: P${q} replica = room`);
    }
  }
  for (const p of [1, 2]) {
    assert.deepEqual(reps[p].mismatches, [], `P${p} never resynced`);
    assert.equal(reps[p].resyncs, 0);
    assert.deepEqual(reps[p].state, JSON.parse(JSON.stringify(room.state)), `P${p} whole replica state = room's`);
  }
  assert.ok(reps[1].confirmed > 30 && reps[2].replayed > 30);
});

test('a replica resyncs on a hash mismatch, on a refused action, and keeps following afterwards', () => {
  const { room, reps } = setup();
  room.start();
  const s = opening.script;
  for (let i = 0; i < 5; i++) reps[Number(s[i].action.player ?? room.state.meta.active_player)].act(structuredClone(s[i].action));
  // corrupt P2's replica, then P1 acts: P2's replay hashes differently -> resync
  const u = Object.keys(reps[2].state.units)[0];
  reps[2].state.units[u].owner = 99;
  const p5 = Number(s[5].action.player ?? room.state.meta.active_player);
  reps[p5].act(structuredClone(s[5].action));
  const victim = p5 === 1 ? 2 : 1;
  if (victim === 2) {
    assert.equal(reps[2].resyncs, 1);
    assert.match(reps[2].mismatches[0], /hash .* vs room/);
  }
  assert.equal(reps[2].hash, stateHashes(room.state).state, 'back in lockstep');
  // P2 sends an action out of turn: the room refuses it -> P2 resyncs (its local dispatch is undone)
  const before = reps[2].resyncs;
  const local = reps[2].dispatch({ type: 'END_DEPLOYMENT', player: 2 });
  if (local.success) {
    assert.equal(reps[2].resyncs, before + 1, 'refused by the room: resync');
    assert.match(reps[2].mismatches.at(-1)!, /room refused our END_DEPLOYMENT/);
  } else if (local.failure === 'invalid' || local.failure === 'no_handler' || local.failure === 'unported_action') {
    assert.equal(reps[2].resyncs, before, 'refused before the phase processed it: nothing written, no resync');
  } else {
    assert.equal(reps[2].resyncs, before + 1, 'failed inside process (partial writes possible): resync');
  }
  assert.equal(reps[2].syncHash, syncHashes(room.state).state, 'the protocol hash agrees (a refused local dispatch may have resolved loadout memos only)');
  for (let i = 6; i < s.length; i++) reps[Number(s[i].action.player ?? room.state.meta.active_player)].act(structuredClone(s[i].action));
  for (const p of [1, 2]) assert.equal(reps[p].hash, stateHashes(room.state).state, `P${p} at the end: ${JSON.stringify(reps[p].mismatches)} resyncs ${reps[p].resyncs} inflight ${reps[p].inFlight}`);
});

test('diffPaths lists the differing paths (replica debug)', () => {
  assert.deepEqual(diffPaths({ a: 1, b: { c: [1, 2], d: 'x' } }, { a: 1, b: { c: [1, 3], e: true } }), ['b.c.1: 2 vs 3', 'b.d: "x" vs undefined', 'b.e: undefined vs true']);
});
