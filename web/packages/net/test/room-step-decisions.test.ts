// A decision the engine moves past without its seat's own action (Z1's custodes-codex-game MODE=online, R3 #651):
// P2 idles through the TurnTimer in its half of the 11e Consolidate step, the timer's auto END_FIGHT (by 0) ends
// that half and the engine raises P1's. The room must close P2's consolidate decision and wait on P1, not keep
// P2's (a GENERIC decision used to close only on its own seat's action) — else the game is stuck. A toy Fight
// phase with the engine's step semantics (fight/flow.ts advanceConsolidationStep / processEndFight: the
// consolidating player's half, the other's after it, decision_required consolidate for each half).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, PhaseRegistry } from '@w40k/engine/core';
import type { Action, PhaseHandler, State } from '@w40k/engine/core';
import { SeedSource } from '@w40k/engine/rng';
import { Phase } from '@w40k/engine/state';
import { Room, TurnTimer } from '../src/index.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, actions)
type Dict = { [key: string]: any };

const other = (p: number): number => (p === 1 ? 2 : 1);
const fight = (s: State): Dict => (s.phase_state as Dict).fight as Dict;
/** The consolidating player's half ends (END_CONSOLIDATION / END_FIGHT): the other's half opens, else the step ends. */
function endHalf(s: State, tx: { emit(e: Dict): void }): Dict[] {
  const f = fight(s);
  const p = Number(f.consolidating_player_11e);
  const done = { ...f.consolidation_done_players_11e, [String(p)]: true };
  const o = other(p);
  if (done[String(o)] !== true) {
    tx.emit({ type: 'decision_required', kind: 'consolidate', player: o, data: { consolidating_player: o, eligible_units: { [`U${o}`]: {} } } });
    return [{ op: 'set', path: 'phase_state.fight', value: { ...f, consolidating_player_11e: o, consolidation_done_players_11e: done } }];
  }
  return [{ op: 'set', path: 'phase_state.fight', value: { ...f, consolidation_step_11e: 2, consolidation_done_players_11e: done } }];
}
const toyFight: PhaseHandler = {
  phase: Phase.FIGHT,
  actionTypes: new Set(['BEGIN_CONSOLIDATION', 'CONSOLIDATE', 'END_CONSOLIDATION', 'END_FIGHT', 'SWEEP_OFFER', 'MOVE_ON']),
  validate: (_c: unknown, s: State, a: Action) => {
    const f = fight(s);
    if (a.type === 'END_CONSOLIDATION' && Number(a.player) !== Number(f.consolidating_player_11e)) return { valid: false, errors: [`not Player ${String(a.player)}'s consolidation half`] };
    return { valid: true };
  },
  process: (_ctx: unknown, s: State, a: Action, tx: { emit(e: Dict): void }) => {
    const f = fight(s);
    switch (a.type) {
      case 'BEGIN_CONSOLIDATION': // engine beginConsolidationStep: the active player (2) first
        tx.emit({ type: 'decision_required', kind: 'consolidate', player: 2, data: { consolidating_player: 2, eligible_units: { U2: {} } } });
        return { success: true, changes: [{ op: 'set', path: 'phase_state.fight', value: { ...f, consolidation_step_11e: 1, consolidating_player_11e: 2, consolidation_done_players_11e: {} } }] };
      case 'END_CONSOLIDATION':
      case 'END_FIGHT':
        return { success: true, changes: endHalf(s, tx) };
      case 'SWEEP_OFFER': // a GENERIC kind (no net spec): an offer to P2 the opponent's next action moves past
        tx.emit({ type: 'decision_required', kind: 'sweeping_advance', player: 2, data: { unit_id: 'U2' } });
        return { success: true, changes: [{ op: 'set', path: 'meta.sweep_offered', value: true }] };
      case 'MOVE_ON':
        return { success: true, changes: [{ op: 'set', path: 'meta.sweep_offered', value: false }, { op: 'set', path: 'meta.moved_on', value: true }] };
      default:
        return { success: true, changes: [] };
    }
  },
  // FightPhase.get_available_actions in the step: the consolidating player's units and its END_CONSOLIDATION
  availableActions: (_c: unknown, s: State) => {
    const f = fight(s);
    if ((s.meta as Dict).sweep_offered === true) return [{ type: 'SWEEPING_ADVANCE', player: 2 }, { type: 'MOVE_ON', player: 1 }];
    if ((s.meta as Dict).moved_on === true) return [{ type: 'END_FIGHT', player: 1 }];
    if (Number(f.consolidation_step_11e) !== 1) return [{ type: 'END_FIGHT', player: 2 }];
    const p = Number(f.consolidating_player_11e);
    return [{ type: 'CONSOLIDATE', unit_id: `U${p}` }, { type: 'END_CONSOLIDATION', player: p }];
  },
} as unknown as PhaseHandler;

function makeRoom(): Room {
  const ctx = createContext({ registry: new PhaseRegistry([toyFight]), seeds: new SeedSource({ freshSeed: () => 1 }), seats: { isAi: () => false, networked: true } });
  const state: State = { meta: { phase: Phase.FIGHT, active_player: 2, battle_round: 3 }, players: { '1': { vp: 0 }, '2': { vp: 0 } }, units: { U1: { owner: 1 }, U2: { owner: 2 } }, factions: {}, board: {}, phase_log: [], history: [], phase_state: { base: { _window_pending: {} }, fight: { consolidation_step_11e: 0 } } } as unknown as State;
  return Room.create({ room: 'toy-steps', ctx, state, tokens: { '1': 'a', '2': 'b' }, rngSeeds: 'none', spectators: {} });
}

test("P2 idles through the timer in its consolidation half: the timer's END_FIGHT (by 0) closes P2's decision, P1's half opens, the game continues", () => {
  const room = makeRoom();
  room.submitSystem({ type: 'BEGIN_CONSOLIDATION' });
  assert.deepEqual(room.openDecisions().map((d) => [d.kind, d.player]), [['consolidate', 2]]);
  assert.equal(room.waitingOn(), 2);
  const seen: Array<{ type: string; by: number }> = [];
  room.observe((res) => seen.push({ type: String(res.action?.type ?? ''), by: res.by }));
  const c = { now: 0 };
  const t = new TurnTimer(room, { clock: () => c.now, maxConsecutiveTimeouts: 5 });
  t.start();
  c.now = t.deadline;
  const r = t.tick()!;
  assert.deepEqual({ player: r.player, outcome: r.outcome, actions: r.actions }, { player: 2, outcome: 'auto_end', actions: ['END_FIGHT'] });
  assert.deepEqual(seen.at(-1), { type: 'END_FIGHT', by: 0 }, 'the timer acted (by 0), not P2');
  assert.deepEqual(fight(room.state).consolidation_done_players_11e, { '2': true });
  // the engine moved on to P1's half: the room follows it
  assert.deepEqual(room.openDecisions().map((d) => [d.kind, d.player]), [['consolidate', 1]], "P2's consolidate is closed, P1's is open");
  assert.equal(room.waitingOn(), 1, 'the room waits on P1 (the engine offers P1 only)');
  t.stop();
  // P1 ends its half: the step is over, nothing open, the game goes on
  const out = room.submit(1, { type: 'END_CONSOLIDATION', player: 1 });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(fight(room.state).consolidation_step_11e, 2);
  assert.deepEqual(room.openDecisions(), []);
});

test("P2's own END_CONSOLIDATION still closes its decision and opens P1's (the deciding seat's answer)", () => {
  const room = makeRoom();
  room.submitSystem({ type: 'BEGIN_CONSOLIDATION' });
  const out = room.submit(2, { type: 'END_CONSOLIDATION', player: 2 });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(room.openDecisions().map((d) => [d.kind, d.player]), [['consolidate', 1]]);
  assert.equal(room.waitingOn(), 1);
});

test("a decision the state cannot describe (GENERIC kind) closes when the game moves on without its seat and the engine offers that seat nothing", () => {
  const room = makeRoom();
  room.submitSystem({ type: 'SWEEP_OFFER' });
  assert.deepEqual(room.openDecisions().map((d) => [d.kind, d.player]), [['sweeping_advance', 2]]);
  // an action that is not P2's, while the engine still offers P2 something: kept
  room.submitSystem({ type: 'NOOP' });
  assert.deepEqual(room.openDecisions().map((d) => [d.kind, d.player]), [['sweeping_advance', 2]], 'P2 is still offered SWEEPING_ADVANCE: kept');
  // the engine moves on (P2 offered nothing any more): closed, the room follows the engine's offers
  room.submitSystem({ type: 'MOVE_ON' });
  assert.deepEqual(room.openDecisions(), []);
});
