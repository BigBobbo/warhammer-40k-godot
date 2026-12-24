// The game's rules profile (meta.rules_profile: the copied Godot defects it plays fixed) in a room
// (defect fix plan wave 0, §1): the room's context must match it, and a client whose build lacks a
// fix the game plays is refused. A Godot-faithful game (no profile) is joined exactly as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, PhaseRegistry } from '@w40k/engine/core';
import type { EngineContext, PhaseHandler, State } from '@w40k/engine/core';
import { godotDefectsFor, GODOT_FAITHFUL } from '@w40k/engine/engine';
import { SeedSource } from '@w40k/engine/rng';
import { InProcessLink, Room, PROTOCOL_VERSION } from '../src/index.ts';
import type { ServerMessage } from '../src/index.ts';

const PHASE = 7;
const toy: PhaseHandler = { phase: PHASE, actionTypes: new Set(['ADD']), validate: () => ({ valid: true }), process: () => ({ success: true, changes: [] }) };
const PROFILE = { fixed: ['Y1-2'] };

function state(profile?: unknown): State {
  const meta: State['meta'] = { phase: PHASE, active_player: 1, battle_round: 1 };
  if (profile !== undefined) meta.rules_profile = profile;
  return { meta, players: { '1': { vp: 0 }, '2': { vp: 0 } }, units: {}, factions: {}, board: {}, phase_log: [], history: [] };
}
function ctx(godotDefects?: ReturnType<typeof godotDefectsFor>): EngineContext {
  return createContext({ registry: new PhaseRegistry([toy]), seeds: new SeedSource({ freshSeed: () => 1 }), ...(godotDefects ? { settings: { godotDefects } } : {}) });
}

test('a Godot-faithful room (no profile) accepts a client that sends no fixes, as before', () => {
  const room = Room.create({ room: 'r0', ctx: ctx(), state: state(), tokens: { '1': 'a', '2': 'b' } });
  assert.ok(new InProcessLink(room, { player: 1, token: 'a' }).connect());
  assert.equal(room.ctx.settings.godotDefects, GODOT_FAITHFUL);
});

test('the room context must play the state\'s rules profile', () => {
  assert.throws(() => Room.create({ room: 'r1', ctx: ctx(), state: state(PROFILE), tokens: { '1': 'a', '2': 'b' } }), /rules_profile/);
  assert.throws(() => Room.create({ room: 'r2', ctx: ctx(godotDefectsFor(PROFILE)), state: state(), tokens: { '1': 'a', '2': 'b' } }), /rules_profile/);
  assert.doesNotThrow(() => Room.create({ room: 'r3', ctx: ctx(godotDefectsFor(PROFILE)), state: state(PROFILE), tokens: { '1': 'a', '2': 'b' } }));
});

test('a client whose build lacks a fix the game plays is refused; one that has it joins', () => {
  const room = Room.create({ room: 'r4', ctx: ctx(godotDefectsFor(PROFILE)), state: state(PROFILE), tokens: { '1': 'a', '2': 'b' } });
  const got: ServerMessage[] = [];
  assert.equal(room.connect({ t: 'hello', v: PROTOCOL_VERSION, room: 'r4', player: 1, token: 'a' }, (m) => got.push(m)), false);
  assert.ok(got.some((m) => m.t === 'error' && /Y1-2/.test(String((m as { reason?: unknown }).reason))), JSON.stringify(got));
  const ok: ServerMessage[] = [];
  assert.equal(room.connect({ t: 'hello', v: PROTOCOL_VERSION, room: 'r4', player: 1, token: 'a', fixes: ['Y1-2'] }, (m) => ok.push(m)), true);
  assert.ok(ok.some((m) => m.t === 'snapshot'), JSON.stringify(ok.map((m) => m.t)));
});
