// GODOT DEFECT Z3-4 (fix plan §6): online games never offer the Custodes "start / end of any phase" windows.
// Godot's CustodesAbilities.phase_start_entries (:897-899) and PhaseManager._on_phase_completed (:446-448) return
// nothing when NetworkManager.is_networked(), because "a window opened outside an action result cannot be mirrored".
// The web engine opens both from inside the dispatching action (the phase's entry / completion run in its Tx), so the
// room's result carries the window: fixed, a networked room offers them and the other seat's mirror gets the same
// pending window, the decision is routed to its owner, and both mirrors stay equal to the room.
//   phase_start: cus11e_c7_round1 entered (START_GAME) -> Sword of the Throne at the round 1 Command start;
//   phase_end:   g68 (Guardians of the Throne vs Orks) SHOOTING before a recorded END_SHOOTING -> SUPERHUMAN FOCUS.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { cloneValue } from '@w40k/engine/core';
import type { EngineContext, State } from '@w40k/engine/core';
import { godotDefectsFor } from '@w40k/engine/engine';
import { getPendingStratagemWindow, hasPendingStratagemWindow } from '@w40k/engine/engine/windows';
import { createEngineContext, engineContextFor, fromBundle, replayPhaseSegments } from '@w40k/engine/replay';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { computeStateHash, loadSave, Phase } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { InProcessLink, Room } from '../src/index.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON
type Dict = { [key: string]: any };
const SAVES = new URL('../../../../40k/tests/saves/', import.meta.url);
const G68 = new URL('../../engine/test/fixtures/replay-extra/g68_cvo_purge_the_foe_vs_purge_the_foe_3_4068.json.gz', import.meta.url);

const profileFor = (fixed: boolean): Dict => (fixed ? { fixed: ['Z3-4'] } : {});
const seatsNet = { isAi: () => false, networked: true };

/** A networked room on `state` (rules profile already set) with both seats connected. */
function online(ctx: EngineContext, state: State, id: string): { room: Room; p1: InProcessLink; p2: InProcessLink } {
  const room = Room.create({ room: id, ctx, state, tokens: { '1': 'a', '2': 'b' } });
  const p1 = new InProcessLink(room, { player: 1, token: 'a' });
  const p2 = new InProcessLink(room, { player: 2, token: 'b' });
  assert.ok(p1.connect() && p2.connect(), 'both seats join');
  return { room, p1, p2 };
}

const pendingOf = (st: Dict | null): Dict | null => (st !== null && hasPendingStratagemWindow(st as State) ? (getPendingStratagemWindow(st as State) as Dict) : null);
const offerIds = (w: Dict | null): string[] => ((w?.offers ?? []) as Dict[]).map((o) => String(o.stratagem_id));

function c7Round1(fixed: boolean): { room: Room; p1: InProcessLink; p2: InProcessLink } {
  const r = loadSave(readFileSync(new URL('cus11e_c7_round1.w40ksave', SAVES)), { codec: nodeGzipCodec });
  assert.ok(r.ok, 'fixture loads');
  const st = r.state as State;
  if (fixed) st.meta.rules_profile = profileFor(true);
  const ctx = createEngineContext(nodeEngineData(), { initialState: st, rng: { testModeSeed: 4242n, counter: 0 } }, { seats: seatsNet, settings: { godotDefects: godotDefectsFor(st.meta.rules_profile) } });
  ctx.windowDecider = null;
  return online(ctx, st, `c7-${fixed ? 'fixed' : 'faithful'}`);
}

test('Godot-faithful (GODOT DEFECT Z3-4 copied): the networked room opens no phase_start window (Sword of the Throne)', () => {
  const { room, p2 } = c7Round1(false);
  assert.ok(room.start().ok !== false);
  assert.equal(room.state.meta.phase, Phase.COMMAND);
  assert.equal(pendingOf(room.state as Dict), null);
  assert.equal(pendingOf(p2.client.state), null);
});

test('Z3-4 fixed: the phase_start window opens online, and the guest\'s mirror receives it (same window, same state)', () => {
  const { room, p1, p2 } = c7Round1(true);
  room.start();
  const w = pendingOf(room.state as Dict);
  assert.ok(w !== null, 'the room has a pending window');
  assert.equal(w!.window_id, 'phase_start');
  assert.ok(offerIds(w).includes('cus11e_ab_sword_of_the_throne'), JSON.stringify(offerIds(w)));
  for (const [who, link] of [['P1', p1], ['P2', p2]] as const) {
    const mw = pendingOf(link.client.state);
    assert.ok(mw !== null, `${who}'s mirror has the window`);
    assert.deepEqual([mw!.window_id, mw!.player, offerIds(mw)], [w!.window_id, w!.player, offerIds(w)], who);
    assert.equal(computeStateHash(link.client.state as never), computeStateHash(room.state as never), `${who}: mirror == room`);
  }
  assert.equal(room.waitingOn(), Number(w!.player), 'the room waits on the window\'s player');
  // the owner declines through the room; every mirror follows
  const decline = room.submit(Number(w!.player), { type: 'DECLINE_WINDOW_STRATAGEM', player: Number(w!.player) });
  assert.ok(decline.ok !== false, JSON.stringify(decline));
  for (const link of [p1, p2]) assert.equal(computeStateHash(link.client.state as never), computeStateHash(room.state as never));
});

function g68ShootingBeforeEnd(): { st: Dict; end: Dict } {
  const raw = JSON.parse(gunzipSync(readFileSync(G68)).toString()) as Dict;
  const src = fromBundle(raw, 'g68');
  const states = new Map<number, Dict>();
  replayPhaseSegments(src, [Phase.SHOOTING], { atHashPoint: (s, step) => states.set(step.step, cloneValue(s) as Dict) });
  // the first END_SHOOTING whose phase end has a phase_end card (as cus11e-phase-end-window.test.ts)
  const human = engineContextFor(src, { windowDecider: null, seats: { isAi: () => false, networked: false } });
  for (const [k, base] of [...states].sort((a, b) => a[0] - b[0])) {
    const next = src.steps[k + 1]?.kind === 'phase' ? src.steps[k + 2] : src.steps[k + 1];
    const a = next?.action as Dict | undefined;
    if (next?.kind !== 'action' || a?.type !== 'END_SHOOTING') continue;
    const probe = cloneValue(base) as Dict;
    const room = Room.create({ room: `probe-${k}`, ctx: human, state: probe as State, tokens: { '1': 'a', '2': 'b' } });
    room.submitSystem(cloneValue(a));
    if (hasPendingStratagemWindow(room.state)) return { st: base, end: cloneValue(a) };
  }
  throw new Error('no END_SHOOTING with a phase_end offer in g68');
}

function g68Online(fixed: boolean, base: Dict): { room: Room; p1: InProcessLink; p2: InProcessLink } {
  const raw = JSON.parse(gunzipSync(readFileSync(G68)).toString()) as Dict;
  const src = fromBundle(raw, 'g68');
  const st = cloneValue(base) as State;
  if (fixed) st.meta.rules_profile = profileFor(true);
  else delete st.meta.rules_profile;
  const ctx = engineContextFor(src, { windowDecider: null, seats: seatsNet });
  ctx.settings = { ...ctx.settings, godotDefects: godotDefectsFor(st.meta.rules_profile) };
  return online(ctx, st, `g68-${fixed ? 'fixed' : 'faithful'}`);
}

test('phase_end (SUPERHUMAN FOCUS): faithful online completes the phase at once; fixed holds it on the window and mirrors it', () => {
  const { st, end } = g68ShootingBeforeEnd();
  const seat = Number(end.player ?? st.meta.active_player);
  const f = g68Online(false, st);
  assert.ok(f.room.submit(seat, cloneValue(end)).ok !== false);
  assert.equal(f.room.state.meta.phase, Phase.CHARGE, 'faithful: no phase_end window online, the phase completes');
  assert.equal(pendingOf(f.p2.client.state), null);
  const x = g68Online(true, st);
  const r = x.room.submit(seat, cloneValue(end));
  assert.ok(r.ok !== false, JSON.stringify(r));
  const w = pendingOf(x.room.state as Dict);
  assert.ok(w !== null && w.window_id === 'phase_end', 'fixed: the completion is held on the phase_end window');
  assert.equal(x.room.state.meta.phase, Phase.SHOOTING);
  assert.ok(offerIds(w).some((id) => id.includes('superhuman_focus')), JSON.stringify(offerIds(w)));
  for (const [who, link] of [['P1', x.p1], ['P2', x.p2]] as const) {
    const mw = pendingOf(link.client.state);
    assert.ok(mw !== null && mw.window_id === 'phase_end', `${who}'s mirror has the phase_end window`);
    assert.equal(computeStateHash(link.client.state as never), computeStateHash(x.room.state as never), `${who}: mirror == room`);
  }
  // both seats decline through the room: the phase completes into Charge on every mirror
  for (let i = 0; i < 4 && hasPendingStratagemWindow(x.room.state); i++) {
    const p = Number(getPendingStratagemWindow(x.room.state).player);
    assert.equal(x.room.waitingOn(), p, 'the room waits on the window\'s owner');
    assert.ok(x.room.submit(p, { type: 'DECLINE_WINDOW_STRATAGEM', player: p }).ok !== false);
  }
  assert.equal(x.room.state.meta.phase, Phase.CHARGE);
  for (const link of [x.p1, x.p2]) assert.equal(computeStateHash(link.client.state as never), computeStateHash(x.room.state as never));
});
