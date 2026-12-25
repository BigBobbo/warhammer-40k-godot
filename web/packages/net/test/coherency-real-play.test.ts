// 03.03 unit coherency through a Room on REAL play: g103 (Orks P1 vs Custodes P2, AI vs AI) is a recorded Godot game
// in which P1's Kommandos end P2's turn (battle round 1) out of coherency; Godot's PhaseManager auto-removed m7
// (ISS-042, AI seats). Played through a Room action by action with every hash checked against the recording:
//   * AI seats (as recorded): the same END_SCORING removes m7, hash-equal to Godot;
//   * P1 human from that END_SCORING on (the game app's vs-AI layout; P2 stays the AI, so its own end-of-turn card
//     action is resolved inside END_SCORING as recorded): the real ScoringPhase raises the 03.03 removal for P1's
//     unit, the room gives it to the unit's OWNER (P1, not the active P2: Godot ScoringController filters by
//     entry.player); P2 may not remove P1's model; P1 removes Godot's choice (m7) out of turn; P2's turn then ends
//     with the same units as Godot's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue } from '@w40k/engine/core';
import { Phase } from '@w40k/engine/state';
import { InProcessLink, Room, stateHashes } from '../src/index.ts';
import { GodotCursor, freshContext, loadOpening, localEffect } from './support/cf-opening.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
type Dict = { [key: string]: any };

const G103 = new URL('../../engine/test/fixtures/replay-coverage/g103_ovc_purge_the_foe_vs_reconnaissance_2_5103.json.gz', import.meta.url);
const opening = loadOpening(G103, 'g103');
const UNIT = 'U_KOMMANDOS_A';
const GODOT_REMOVED = 'm7';
// P2's END_SCORING of battle round 1 (the second END_SCORING of the round)
const K = opening.script.findIndex((e, i) => e.action.type === 'END_SCORING' && e.round === 1 && opening.script.slice(0, i).some((x) => x.action.type === 'END_SCORING'));

const alive = (room: Room, m: string): boolean => (room.state.units[UNIT].models as Dict[]).find((x) => String(x.id) === m)!.alive !== false;

/** The recorded game through a Room (AI seats, as recorded) up to script[to), every hash checked against Godot. */
function playRecorded(to: number): { room: Room; cur: GodotCursor } {
  const ctx = freshContext(opening.source);
  const room = Room.create({ room: 'g103', ctx, state: cloneValue(opening.source.initialState), tokens: { '1': 'a', '2': 'b' }, rngSeeds: 'none', localEffect });
  assert.ok(room.start().ok);
  const cur = new GodotCursor(opening.source);
  cur.advance(undefined, room.lastResult().events);
  for (let i = 0; i < to; i++) {
    const e = opening.script[i];
    const seq = room.currentSeq;
    const r = room.submit(Math.trunc(Number(e.action.player ?? room.state.meta.active_player)), e.action);
    assert.equal(room.currentSeq, seq + 1, `script ${i} ${String(e.action.type)}: ${JSON.stringify(r)}`);
    const at = cur.advance(e.step, room.lastResult().events);
    assert.equal(stateHashes(room.state).state, opening.source.steps[at].hashAfter, `script ${i} ${String(e.action.type)}: room hash vs Godot step ${at}`);
  }
  return { room, cur };
}

test('g103 (recorded, AI seats) through a Room: P2\'s round-1 END_SCORING removes the out-of-coherency Kommandos m7, hash-equal to Godot', () => {
  assert.ok(K > 0, 'the round-1 P2 END_SCORING is in the opening');
  assert.equal(opening.script[K].action.player, 2);
  const { room } = playRecorded(K);
  assert.equal(Number(room.state.meta.active_player), 2);
  assert.equal(Number(room.state.meta.phase), Phase.SCORING);
  assert.equal(Number(room.state.units[UNIT].owner), 1, "the Kommandos are P1's (the non-active player)");
  assert.ok(alive(room, GODOT_REMOVED), 'm7 alive before the turn ends');
  const { room: after } = playRecorded(K + 1); // Godot's ISS-042 auto-removal inside END_SCORING (hash-checked)
  assert.equal(alive(after, GODOT_REMOVED), false, 'Godot removed m7');
});

test('g103 with P1 human from P2\'s round-1 END_SCORING: the 03.03 removal is P1\'s decision (the owner), P1 removes Godot\'s model out of turn, units equal Godot\'s', () => {
  const { room } = playRecorded(K); // real play up to the turn end, hash-equal to Godot
  const { room: godot } = playRecorded(K + 1);
  // P1 becomes human from here on (the recording is AI vs AI): Room seats + meta.game_config (ScoringPhase reads it)
  room.ctx.seats = { isAi: (p: number) => p === 2, networked: true };
  room.state.meta.game_config = { ...room.state.meta.game_config, player1_type: 'HUMAN' };
  const a = new InProcessLink(room, { player: 1, token: 'a', localEffect });
  const b = new InProcessLink(room, { player: 2, token: 'b', localEffect });
  assert.ok(a.connect() && b.connect());
  b.client.submit(opening.script[K].action); // P2 ends its turn
  assert.equal(b.client.rejections.length, 0, JSON.stringify(b.client.rejections));
  assert.equal(room.state.phase_state.scoring._awaiting_coherency_removal, true, 'END_TURN blocked on the 03.03 removal');
  const open = room.openDecisions();
  assert.deepEqual(open.map((d) => [d.kind, d.player, (d.data.pending as Dict[]).map((e) => String(e.unit_id))]), [['coherency_removal', 1, [UNIT]]], "one decision, P1's (the Kommandos' owner), not the active P2's");
  const pend = (open[0].data.pending as Dict[])[0];
  assert.equal(String((pend.offenders as string[])[0]), GODOT_REMOVED, "the most isolated offender first: Godot's ISS-042 choice");
  assert.deepEqual([[...a.client.decisions.keys()], b.client.decisions.size], [[open[0].id], 0]);
  assert.equal(room.waitingOn(), 1, 'the room waits on P1');
  // the active P2 may not remove P1's model
  b.client.submit({ type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: UNIT, model_id: GODOT_REMOVED });
  assert.match(b.client.rejections.at(-1)!.reason, /(Player 1's unit|is P1's to answer)/);
  // P1 removes Godot's model in P2's turn
  a.client.decide(open[0].id, { type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: UNIT, model_id: GODOT_REMOVED });
  assert.equal(a.client.rejections.length, 0, JSON.stringify(a.client.rejections));
  assert.deepEqual(room.openDecisions(), []);
  assert.equal(room.state.phase_state.scoring._awaiting_coherency_removal, false);
  // P2's turn then ends: battle round 2, P1's Command phase — the same units as Godot's auto-removal
  b.client.submit(opening.script[K].action);
  assert.equal(Number(room.state.meta.battle_round), Number(godot.state.meta.battle_round));
  assert.equal(Number(room.state.meta.active_player), Number(godot.state.meta.active_player));
  assert.deepEqual(room.state.units, godot.state.units, "units equal Godot's after its ISS-042 removal");
  // and the whole state but the seat types (meta.game_config) and the action history: Godot's
  const strip = (st: Dict): Dict => { const { history: _h, ...rest } = cloneValue(st) as Dict; rest.meta = { ...rest.meta, game_config: undefined }; return rest; };
  assert.deepEqual(strip(room.state), strip(godot.state), "the state equals Godot's (seat types and history aside)");
  assert.deepEqual([a.client.desyncs, b.client.desyncs], [[], []], 'hash-equal after every result');
  for (const l of [a, b]) assert.deepEqual(l.client.hashes(), stateHashes(room.state));
});
