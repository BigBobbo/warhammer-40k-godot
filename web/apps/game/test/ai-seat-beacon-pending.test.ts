// A human's when-drawn card left pending (Beacon) must not hold the AI seat in the AI's own turn (wave 12 release blocker:
// calc e2e-calc-whatif "the AI seat (Player 2) acts in the handed-over game"). vs AI, P1 human, P2 AI. P1 drew Beacon
// and its END_COMMAND left it pending_interaction: true. In P2's Command phase:
//   - the room holds no decision for it (secondary_interaction.open: inDrawersCommand, the drawer's own Command
//     phase) and refuses P1's RESOLVE_BEACON_UNIT ("Not your turn");
//   - the AI's gate (AIPlayer._human_secondary_interaction_pending) counted every pending card at any time, so
//     evaluateAndAct idled forever: a deadlock.
// Now the gate, decisionOwner and the HUD's interactionRequests / beaconRequest use the room's own predicate
// (engine missions/secondary inDrawersCommand / answerableInteractions): the AI plays its turn, and P1 is asked
// in its next Command phase, where the room re-raises the carried card (carriedInteractionEvents) and takes the answer.
// Fixture: Z2's cf_g01 seq-439 room state (tactical secondaries), seats flipped (P1 human, P2 AI).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { stampTokenLoadouts } from '@w40k/engine/engine-context';
import { startPhase, type State } from '@w40k/engine/core';
import { beaconEligibleUnits, createActiveMission, missionById } from '@w40k/engine/missions/secondary';
import { aiDataFrom } from '@w40k/ai';
import { humanSecondaryInteractionPending } from '@w40k/ai/driver/gates';
import { InProcessLink, Room } from '@w40k/net';
import type { ServerMessage } from '@w40k/net';
import { beaconRequest, interactionRequests } from '@w40k/ui-kit';
import { AiSeat, lockstepContext } from '../src/ui/ai-seat.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts

const web = fileURLToPath(new URL('../../../', import.meta.url));
const tables = nodeEngineData();
const aiData = aiDataFrom(JSON.parse(readFileSync(`${web}packages/ai/src/data/generated/ai-data.json`, 'utf8')));
const localEffect = (s: State): void => void stampTokenLoadouts(s, tables.loadout);
const FIX = JSON.parse(gunzipSync(readFileSync(`${web}packages/ai/test/fixtures/z2-ri-dead-reserves-cf_g01-seq439.json.gz`)).toString()) as Dict;
const COMMAND = 6;
const HUMAN = [1];
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const ctxFor = (s: State) => lockstepContext(tables, s, { testModeSeed: '11', counter: 0 }, { aiData, seed: 7 }, HUMAN);

/** The fixture at the start of `active`'s Command phase, P1 holding a pending Beacon (left pending at its END_COMMAND). */
function commandPhaseOf(active: number, enter = true): State {
  const s = structuredClone(FIX.state) as Dict;
  s.meta.phase = COMMAND;
  s.meta.active_player = active;
  s.phase_state = {};
  localEffect(s as State);
  const beacon = { ...createActiveMission(missionById(ctxFor(s as State), 'beacon')), pending_interaction: true, interaction_type: 'drawer_selects_unit' };
  (s.secondary_missions.player_state['1'].active as Dict[]).push(beacon);
  if (enter) startPhase(ctxFor(s as State), s as State);
  return s as State;
}

test('the fixture: P1 holds a pending Beacon with eligible units', () => {
  const s = commandPhaseOf(2) as Dict;
  assert.ok((s.secondary_missions.player_state['1'].active as Dict[]).some((m) => m.id === 'beacon' && m.pending_interaction === true));
  assert.ok(beaconEligibleUnits(s, 1).length > 0);
  assert.equal(Number(s.meta.phase), COMMAND);
  assert.equal(Number(s.meta.active_player), 2);
});

test('gate: in the AI\'s Command phase the human\'s pending Beacon does not hold the AI; in the human\'s own Command phase it does', () => {
  const isAi = (p: number): boolean => !HUMAN.includes(p);
  assert.equal(humanSecondaryInteractionPending(commandPhaseOf(2), isAi), false, 'P2\'s Command phase: P1 cannot answer now');
  assert.equal(humanSecondaryInteractionPending(commandPhaseOf(1), isAi), true, 'P1\'s Command phase: P1 answers it');
});

test('HUD: no Beacon prompt for P1 in P2\'s Command phase (the room would refuse it); offered in P1\'s own', () => {
  const s2 = commandPhaseOf(2);
  const c2 = ctxFor(s2);
  assert.equal(beaconRequest(c2, s2, 1), null);
  assert.deepEqual(interactionRequests(c2, s2).filter((r) => r.key.includes('beacon')), []);
  const s1 = commandPhaseOf(1);
  const r = beaconRequest(ctxFor(s1), s1, 1);
  assert.ok(r !== null && r.options.length > 0, 'P1 is asked in its own Command phase');
});

test('real Room + AI seat: in P2\'s Command phase the AI acts (no idle on P1\'s pending Beacon); the room refuses P1\'s answer then', async () => {
  const s = commandPhaseOf(2);
  const room = Room.create({ room: 'beacon', ctx: ctxFor(s), state: s, tokens: { '1': 'a', '2': 'b' }, localEffect, rngSeeds: 'none', shareRng: true });
  assert.deepEqual(room.openDecisions().filter((d) => d.kind === 'secondary_interaction'), [], 'no room decision outside P1\'s Command phase');
  assert.equal(room.waitingOn(), 2);
  const eligible = beaconEligibleUnits(s as Dict, 1)[0].unit_id;
  const refused = room.submit(1, { type: 'RESOLVE_BEACON_UNIT', player: 1, unit_id: eligible }) as Dict;
  assert.equal(refused.ok, false, `P1 cannot answer in P2's turn: ${JSON.stringify(refused)}`);
  let fwd: (m: ServerMessage) => void = () => undefined;
  const link = new InProcessLink(room, { player: 2, token: 'b', onMessage: (m) => fwd(m) });
  assert.ok(link.connect());
  const seat = new AiSeat({ seat: 2, client: link.client, tables, aiData, aiSeed: 3, inActionSeed: 7, humanSeats: HUMAN, started: true, localEffect });
  fwd = (m) => seat.onMessage(m);
  seat.setDelay(0);
  const run = seat.run();
  try {
    const t0 = Date.now();
    while (Number(room.state.meta?.phase) === COMMAND && Date.now() - t0 < 30_000) await sleep(20);
    assert.notEqual(Number(room.state.meta?.phase), COMMAND, `the AI ended its Command phase (seq ${room.currentSeq}, outcome ${seat.lastOutcome}, steps ${seat.steps})`);
    assert.ok(room.currentSeq > 0);
    assert.equal(seat.replica.resyncs, 0, JSON.stringify(seat.replica.mismatches));
  } finally {
    seat.stop();
    await run;
  }
});

test('P1\'s next Command phase: the room re-raises the carried Beacon for P1 (phase entry) and accepts its answer', () => {
  const s = commandPhaseOf(1, false);
  const room = Room.create({ room: 'beacon-p1', ctx: ctxFor(s), state: s, tokens: { '1': 'a', '2': 'b' }, localEffect, rngSeeds: 'none', shareRng: true });
  const started = room.start() as Dict;
  assert.notEqual(started.ok, false, JSON.stringify(started));
  const d = room.openDecisions().find((x) => x.kind === 'secondary_interaction' && x.player === 1);
  assert.ok(d !== undefined, `the Beacon is P1's open decision: ${JSON.stringify(room.openDecisions().map((x) => [x.kind, x.player]))}`);
  assert.equal(room.waitingOn(), 1);
  const unit = beaconEligibleUnits(room.state as Dict, 1)[0].unit_id;
  const out = room.decide(1, d!.id, { type: 'RESOLVE_BEACON_UNIT', player: 1, unit_id: unit }) as Dict;
  assert.notEqual(out.ok, false, JSON.stringify(out));
  const beacon = (room.state as Dict).secondary_missions.player_state['1'].active.find((m: Dict) => m.id === 'beacon');
  assert.equal(beacon.pending_interaction, false);
  assert.equal(beacon.mission_data.beacon_unit_id, unit);
});
