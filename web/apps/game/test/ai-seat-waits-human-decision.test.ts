// A human seat's open decision holds the AI seat, however long the human takes (wave 12, Y5's human-game --active,
// desktop + phone: "AI page replica: resyncs 1 (room refused END_MOVEMENT: waiting for P2 rapid_ingress)").
// The AI (P1) ends its Movement phase; the engine offers the human (P2) Rapid Ingress; the room waits on P2. The AI
// seat's deadlock guard (no room progress for FALLBACK_MS: act anyway) made the AI send its next action while the
// human was still deciding: the room refused it and the replica resynced. Godot: the Rapid Ingress dialog is modal on
// the human's screen and AIPlayer does not act for the other seat meanwhile. The guard is for two AI seats only.
// Fixture: Z2's cf_g01 seq-439 room (AI P1's Movement, round 4), rewound to before P1's END_MOVEMENT; P2's Deffkoptas B
// alive again so Rapid Ingress is offered.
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
import { AiSeat, FALLBACK_MS, lockstepContext } from '../src/ui/ai-seat.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts

const web = fileURLToPath(new URL('../../../', import.meta.url));
const tables = nodeEngineData();
const aiData = aiDataFrom(JSON.parse(readFileSync(`${web}packages/ai/src/data/generated/ai-data.json`, 'utf8')));
const localEffect = (s: State): void => void stampTokenLoadouts(s, tables.loadout);
const FIX = JSON.parse(gunzipSync(readFileSync(`${web}packages/ai/test/fixtures/z2-ri-dead-reserves-cf_g01-seq439.json.gz`)).toString()) as Dict;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** P1's Movement before END_MOVEMENT: no Rapid Ingress offered or used yet; P2's Deffkoptas B alive. */
function beforeEndMovement(): State {
  const s = structuredClone(FIX.state) as Dict;
  Object.assign(s.phase_state.movement, { _awaiting_rapid_ingress: false, _rapid_ingress_unit_id: '', _rapid_ingress_eligible_units: [], _rapid_ingress_pending_phase_complete: false });
  const sm = s.stratagem_manager as Dict;
  sm.usage_history['2'] = (sm.usage_history['2'] as Dict[]).filter((u) => !(String(u.stratagem_id).startsWith('rapid_ingress') && Number(u.phase) === 7 && Number(u.turn) === Number(s.meta.battle_round)));
  sm.active_effects = (sm.active_effects as Dict[]).filter((e) => !String(e.stratagem_id).startsWith('rapid_ingress'));
  for (const m of s.units.U_DEFFKOPTAS_B.models as Dict[]) { m.alive = true; m.current_wounds = 4; }
  localEffect(s as State);
  return s as State;
}

test('an AI seat waits for the human seat\'s open Rapid Ingress decision past FALLBACK_MS; the game goes on when the human answers', async () => {
  const s = beforeEndMovement();
  assert.equal(Number(s.meta.active_player), 1);
  assert.equal(Number(s.meta.phase), 7, 'Movement');
  const room = Room.create({ room: 'ri-wait', ctx: lockstepContext(tables, s, { testModeSeed: '11', counter: 0 }, { aiData, seed: 7 }, [2]), state: s, tokens: { '1': 'a', '2': 'b' }, localEffect, rngSeeds: 'none', shareRng: true });
  const refused: string[] = [];
  let fwd: (m: ServerMessage) => void = () => undefined;
  const link = new InProcessLink(room, { player: 1, token: 'a', onMessage: (m) => { if ((m as Dict).t === 'rejected') refused.push(`${String((m as Dict).actionType)}: ${String((m as Dict).reason)}`); fwd(m); } });
  assert.ok(link.connect());
  const seat = new AiSeat({ seat: 1, client: link.client, tables, aiData, aiSeed: 3, inActionSeed: 7, humanSeats: [2], started: true, localEffect });
  fwd = (m) => seat.onMessage(m);
  const riOpen = (): boolean => room.openDecisions().some((d) => d.kind === 'rapid_ingress' && d.player === 2);
  const what = (): string => `seq ${room.currentSeq} waitingOn ${room.waitingOn()} phase ${String(room.state.meta?.phase)} decisions ${JSON.stringify(room.openDecisions().map((d) => [d.kind, d.player]))} status ${seat.status.status} steps ${seat.steps} outcome ${seat.lastOutcome} fallbacks ${seat.fallbacks} resyncs ${seat.replica.resyncs} mismatches ${JSON.stringify(seat.replica.mismatches)} refused ${JSON.stringify(refused)}`;
  seat.setDelay(0);
  const run = seat.run();
  try {
    // the AI ends its Movement (whatever it still moves first): the engine offers P2 Rapid Ingress, the room waits on P2
    const t0 = Date.now();
    while (!riOpen()) {
      if (Date.now() - t0 > 120_000) throw new Error(`no rapid_ingress for P2: ${what()}`);
      await sleep(20);
    }
    assert.equal(room.waitingOn(), 2, what());
    const seqOpen = room.currentSeq;
    // the human takes longer than the seat's deadlock guard
    await sleep(FALLBACK_MS * 2 + 500);
    assert.deepEqual(refused, [], `the room refused nothing: ${what()}`);
    assert.equal(seat.replica.resyncs, 0, `no resync: ${what()}`);
    assert.deepEqual(seat.replica.mismatches, [], what());
    assert.equal(seat.fallbacks, 0, `the seat did not fall back while a human decided: ${what()}`);
    assert.equal(room.currentSeq, seqOpen, `nothing sent while P2 decides: ${what()}`);
    assert.ok(riOpen(), 'the offer is still open');
    // the human declines: the Movement phase ends and the AI plays on
    const d = room.openDecisions().find((x) => x.kind === 'rapid_ingress' && x.player === 2)!;
    const out = room.decide(2, d.id, { type: 'DECLINE_RAPID_INGRESS', player: 2 });
    assert.ok((out as Dict).ok !== false, JSON.stringify(out));
    // (the human declines whatever else the end of the phase offers it: e.g. its end-of-Movement stratagem window)
    const t1 = Date.now();
    while (Number(room.state.meta?.phase) === 7) {
      if (Date.now() - t1 > 60_000) throw new Error(`the game did not leave Movement: ${what()}`);
      for (const x of room.openDecisions().filter((y) => y.player === 2)) {
        const decline = x.responses.find((r) => r.startsWith('DECLINE'));
        if (decline !== undefined) room.decide(2, x.id, { type: decline, player: 2 });
      }
      await sleep(20);
    }
    // the AI plays its Shooting phase: a result from its seat (its first shot opens P2's saves, which the room then waits on)
    const seqShooting = room.currentSeq;
    const t2 = Date.now();
    const aiActed = (): boolean => room.currentSeq > seqShooting || room.openDecisions().some((x) => x.player === 2 && x.kind === 'saves');
    while (!aiActed() && Date.now() - t2 < 30_000) await sleep(20);
    assert.ok(aiActed(), `the AI acts again after the human's answer: ${what()}`);
    assert.deepEqual(refused, [], what());
    assert.equal(seat.replica.resyncs, 0, what());
  } finally {
    seat.stop();
    await run;
  }
});
