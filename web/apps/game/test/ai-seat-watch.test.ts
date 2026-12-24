// Watch mode's controls on the in-page AI seat (AiSeat): Pause holds the seat, Step lets the paused seat
// take one action and pause again, the speed (setDelay) waits after each action. A real Room with both
// seats AI (humanSeats []), Z1's Orks vs Custodes play-test at round 2.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { stampTokenLoadouts } from '@w40k/engine/engine-context';
import type { State } from '@w40k/engine/core';
import { aiDataFrom } from '@w40k/ai';
import { InProcessLink, Room } from '@w40k/net';
import type { ServerMessage } from '@w40k/net';
import { AiSeat, lockstepContext } from '../src/ui/ai-seat.ts';

const web = fileURLToPath(new URL('../../../', import.meta.url));
const tables = nodeEngineData();
const aiData = aiDataFrom(JSON.parse(readFileSync(`${web}packages/ai/src/data/generated/ai-data.json`, 'utf8')));
const localEffect = (s: State): void => void stampTokenLoadouts(s, tables.loadout);
const state = (): State => {
  const s = JSON.parse(gunzipSync(readFileSync(`${web}packages/engine/test/fixtures/z1-oc-cloned-terrain-r2.json.gz`)).toString()) as State;
  localEffect(s);
  return s;
};
let what = (): string => '';
const until = async (f: () => boolean, ms = 60_000): Promise<void> => {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what()}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

test('watch mode: a paused seat takes no action; Step takes exactly one, then it is paused again; Resume runs on', async () => {
  const s = state();
  const active = Math.trunc(Number(s.meta?.active_player ?? 1));
  const room = Room.create({ room: 'watch', ctx: lockstepContext(tables, s, { testModeSeed: '11', counter: 0 }, { aiData, seed: 7 }, []), state: s, tokens: { '1': 'a', '2': 'b' }, localEffect, rngSeeds: 'none', shareRng: true }); // LocalGame.ROOM_OPTS
  // the app forwards every message the room sends the seat to it (PlayScreen.onMessage -> WorkerAiSeat -> AiSeat.onMessage)
  let fwd: (m: ServerMessage) => void = () => undefined;
  const link = new InProcessLink(room, { player: active, token: active === 1 ? 'a' : 'b', onMessage: (m) => fwd(m) });
  assert.ok(link.connect());
  const trace: string[] = [];
  const seat = new AiSeat({ seat: active, client: link.client, tables, aiData, aiSeed: 3, inActionSeed: 7, humanSeats: [], started: true, localEffect, onStatus: (st) => void trace.push(`${st.status}@${seat?.steps}`) });
  fwd = (m) => seat.onMessage(m);
  what = () => `seq ${room.currentSeq} waitingOn ${room.waitingOn()} phase ${String(room.state.meta?.phase)} active ${active} status ${seat.status.status} steps ${seat.steps} outcome ${seat.lastOutcome} inFlight ${seat.replica.inFlight} clientSeq ${link.client.seq} ring ${seat.ring.slice(-3).join(" // ").slice(0, 900)}`;
  seat.setDelay(50);
  assert.equal(seat.delayMs, 50);
  seat.pause();
  const run = seat.run();
  try {
  const seq0 = room.currentSeq;
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(room.currentSeq, seq0, 'paused: nothing sent');
  assert.equal(seat.status.status, 'paused');
  seat.step();
  await until(() => room.currentSeq > seq0 && seat.status.status === 'paused');
  const seq1 = room.currentSeq;
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(room.currentSeq, seq1, `Step took one action (seq ${seq0} -> ${seq1}) and the seat is paused again`);
  assert.equal(seat.status.lastActions, 1);
  seat.resume();
  await until(() => room.currentSeq > seq1 + 1);
  } finally {
    seat.stop();
    await run;
  }
});

test('AI speed Step-by-step (AIPlayer T7-36): the first action of a sequence runs, then the seat waits for Continue before each next one; leaving the preset runs on', async () => {
  const s = state();
  const active = Math.trunc(Number(s.meta?.active_player ?? 1));
  const room = Room.create({ room: 'step', ctx: lockstepContext(tables, s, { testModeSeed: '11', counter: 0 }, { aiData, seed: 7 }, []), state: s, tokens: { '1': 'a', '2': 'b' }, localEffect, rngSeeds: 'none', shareRng: true });
  let fwd: (m: ServerMessage) => void = () => undefined;
  const link = new InProcessLink(room, { player: active, token: active === 1 ? 'a' : 'b', onMessage: (m) => fwd(m) });
  assert.ok(link.connect());
  const seat = new AiSeat({ seat: active, client: link.client, tables, aiData, aiSeed: 3, inActionSeed: 7, humanSeats: [], started: true, localEffect });
  fwd = (m) => seat.onMessage(m);
  what = () => `seq ${room.currentSeq} waitingOn ${room.waitingOn()} status ${seat.status.status} stepWaiting ${seat.stepWaiting} steps ${seat.steps} outcome ${seat.lastOutcome}`;
  seat.setStepByStep(true);
  const seq0 = room.currentSeq;
  const run = seat.run();
  try {
    await until(() => seat.stepWaiting);
    const seq1 = room.currentSeq;
    assert.ok(seq1 > seq0, `the sequence's first action went without a Continue (seq ${seq0} -> ${seq1})`);
    assert.equal(seat.status.status, 'paused');
    assert.equal(seat.status.stepWaiting, true, 'the status says step-by-step waits (the topbar shows Continue ▶)');
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(room.currentSeq, seq1, 'waiting: nothing sent');
    seat.continueStep();
    await until(() => room.currentSeq > seq1 && seat.stepWaiting);
    const seq2 = room.currentSeq;
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(room.currentSeq, seq2, `Continue let exactly one more action through (seq ${seq1} -> ${seq2}), then it waits again`);
    seat.setStepByStep(false);
    assert.equal(seat.stepWaiting, false, 'leaving step-by-step clears the wait');
    await until(() => room.currentSeq > seq2 + 1);
  } finally {
    seat.stop();
    await run;
  }
});
