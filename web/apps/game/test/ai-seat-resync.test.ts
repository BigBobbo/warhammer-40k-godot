// The in-page AI seat after a replica resync (AI4, Z4-4). A resync drops the answers the driver
// queued on its speculative state (driver.deferred); the room may still wait on one of them (an
// unanswered Command Re-roll looped BEGIN_ADVANCE x250). The seat re-raises its own open room
// decisions to the driver as the decision_required events they opened from, so the answer is
// recomputed on the authoritative state; another seat's decisions are left alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { stampTokenLoadouts } from '@w40k/engine/engine-context';
import type { DispatchResult, State } from '@w40k/engine/core';
import { aiDataFrom } from '@w40k/ai';
import { InProcessLink, Room } from '@w40k/net';
import type { Decision } from '@w40k/net';
import { AiSeat, lockstepContext } from '../src/ui/ai-seat.ts';

const web = fileURLToPath(new URL('../../../', import.meta.url));
const tables = nodeEngineData();
const aiData = aiDataFrom(JSON.parse(readFileSync(`${web}packages/ai/src/data/generated/ai-data.json`, 'utf8')));
const localEffect = (s: State): void => void stampTokenLoadouts(s, tables.loadout);
// a game in progress (Z1's Orks vs Custodes play-test, round 2 Command phase)
const state = (): State => {
  const s = JSON.parse(gunzipSync(readFileSync(`${web}packages/engine/test/fixtures/z1-oc-cloned-terrain-r2.json.gz`)).toString()) as State;
  localEffect(s);
  return s;
};

function seatOnRoom(): { seat: AiSeat; link: InProcessLink } {
  const s = state();
  const room = Room.create({ room: 'resync', ctx: lockstepContext(tables, s, null, { aiData, seed: 7 }, [1]), state: s, tokens: { '1': 'a', '2': 'b' }, localEffect });
  const link = new InProcessLink(room, { player: 2, token: 'b' });
  assert.ok(link.connect());
  const seat = new AiSeat({ seat: 2, client: link.client, tables, aiData, aiSeed: 3, inActionSeed: 7, humanSeats: [1], started: true, localEffect });
  return { seat, link };
}

const decision = (id: string, player: number, kind: string, data: { [k: string]: unknown }): Decision => ({ id, kind, player, actingPlayer: player, phase: 6, data, answers: [] } as unknown as Decision);

test('a resync re-raises this seat\'s open room decisions (and only its own) to the driver', () => {
  const { seat, link } = seatOnRoom();
  const mine = { unit_id: 'U_CALADIUS_GRAV-TANK_E', player: 2, roll_context: { roll_type: 'advance_roll', total: 2, original_rolls: [2], unit_id: 'U_CALADIUS_GRAV-TANK_E' } };
  link.client.decisions.set('d9.0', decision('d9.0', 2, 'command_reroll', mine));
  link.client.decisions.set('d9.1', decision('d9.1', 1, 'reactive_stratagem', { defending_player: 1 }));
  const seen: DispatchResult[] = [];
  seat.driver.observe = (r: DispatchResult): void => void seen.push(r);
  seat.driver.deferred.push(() => undefined);
  seat.replica.resync();
  assert.equal(seat.driver.deferred.length, 0, 'answers queued on the speculative state are dropped');
  assert.equal(seat.pendingRederive, true, 'and the open decisions are re-raised before the next step');
  assert.equal(seat.reraiseOpenDecisions(), 1);
  assert.equal(seat.pendingRederive, false);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].events, [{ type: 'decision_required', kind: 'command_reroll', player: 2, data: mine }]);
  assert.match(seat.ring.at(-1) ?? '', /re-raising 1 open decision\(s\): command_reroll/);
});

test('the re-raised decision goes through the driver\'s own listener and queues an answer again', () => {
  const { seat, link } = seatOnRoom();
  // a free advance re-roll (Codex: Orks Waaagh!): AIPlayer._on_command_reroll_opportunity always answers it
  link.client.decisions.set('d9.0', decision('d9.0', 2, 'command_reroll', { unit_id: 'U_CALADIUS_GRAV-TANK_E', player: 2, roll_context: { roll_type: 'advance_roll', total: 2, original_rolls: [2], free_ability_name: 'Waaagh!' } }));
  seat.replica.resync();
  assert.equal(seat.driver.deferred.length, 0);
  seat.reraiseOpenDecisions();
  assert.equal(seat.driver.deferred.length, 1, 'the answer is queued again (drained on the seat\'s next step)');
  assert.equal(seat.reraiseOpenDecisions(), 1, 'nothing else changes without a resync but the call itself');
});

test('no open decision for the seat: nothing is raised', () => {
  const { seat } = seatOnRoom();
  seat.replica.resync();
  assert.equal(seat.reraiseOpenDecisions(), 0);
  assert.equal(seat.driver.deferred.length, 0);
});
