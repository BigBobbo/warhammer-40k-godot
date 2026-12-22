// A toy phase and room helpers shared by the policy tests and the store-contract script.
import assert from 'node:assert/strict';
import { createContext, PhaseRegistry } from '@w40k/engine/core';
import type { Action, EngineContext, PhaseHandler, State } from '@w40k/engine/core';
import { SeedSource } from '@w40k/engine/rng';
import { Phase, UnitStatus } from '@w40k/engine/state';
import { InProcessLink, Room } from '../../src/index.ts';
import type { RoomStore } from '../../src/index.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
export type Dict = { [key: string]: any };

export function toyPhase(phase: number, extra: Partial<PhaseHandler> = {}): PhaseHandler {
  return {
    phase,
    actionTypes: new Set(['ADD', 'END_TURN', 'END_MOVEMENT', 'END_DEPLOYMENT', 'DECLINE_WINDOW_STRATAGEM', 'PLACE_IN_RESERVES']),
    validate: () => ({ valid: true }),
    process: (_ctx, state, a: Action) => {
      const p = String(a.player);
      switch (a.type) {
        case 'ADD':
          return { success: true, changes: [{ op: 'set', path: `players.${p}.vp`, value: Number(state.players[p].vp) + Number(a.n ?? 1) }] };
        case 'END_TURN':
          return { success: true, changes: [{ op: 'set', path: 'meta.active_player', value: state.meta.active_player === 1 ? 2 : 1 }] };
        case 'END_MOVEMENT':
          return { success: true, changes: [{ op: 'set', path: 'meta.ended', value: Number(state.meta.ended ?? 0) + 1 }] };
        case 'DECLINE_WINDOW_STRATAGEM':
          return { success: true, changes: [{ op: 'set', path: 'phase_state.base._window_pending', value: {} }, { op: 'set', path: 'meta.declined', value: a.window_id }] };
        case 'PLACE_IN_RESERVES':
          return { success: true, changes: [{ op: 'set', path: `units.${String(a.unit_id)}.status`, value: UnitStatus.IN_RESERVES }] };
        default:
          return { success: true, changes: [] };
      }
    },
    ...extra,
  };
}

export function toyState(phase: number = Phase.MOVEMENT, units: Dict = {}): State {
  return { meta: { phase, active_player: 1, battle_round: 1 }, players: { '1': { vp: 0 }, '2': { vp: 0 } }, units, factions: {}, board: {}, phase_log: [], history: [], phase_state: { base: { _window_pending: {} } } };
}

export const ctxFor = (handler: PhaseHandler = toyPhase(Phase.MOVEMENT)): EngineContext => createContext({ registry: new PhaseRegistry([handler]), seeds: new SeedSource({ freshSeed: () => 1 }) });

export function makeRoom(o: { store?: RoomStore; handler?: PhaseHandler; state?: State; spectators?: { token?: string; max?: number }; room?: string } = {}): Room {
  return Room.create({ room: o.room ?? 'toy', ctx: ctxFor(o.handler), state: o.state ?? toyState(), tokens: { '1': 'a', '2': 'b' }, store: o.store, rngSeeds: 'none', snapshotEvery: 3, keepResults: 2, spectators: o.spectators });
}

export function seats(room: Room): [InProcessLink, InProcessLink] {
  const a = new InProcessLink(room, { player: 1, token: 'a' });
  const b = new InProcessLink(room, { player: 2, token: 'b' });
  assert.ok(a.connect() && b.connect());
  return [a, b];
}

/** P1 adds, ends its turn, P2 adds, ends — `n` times. */
export function playSome(a: InProcessLink, b: InProcessLink, n: number): void {
  for (let i = 0; i < n; i++) {
    a.client.submit({ type: 'ADD', n: i + 1 });
    a.client.submit({ type: 'END_TURN' });
    b.client.submit({ type: 'ADD', n: 2 });
    b.client.submit({ type: 'END_TURN' });
  }
  assert.deepEqual([...a.client.rejections, ...b.client.rejections], []);
}

