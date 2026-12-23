// window.__game over a @w40k/net Room (src/room-host.ts: what web/apps/game's
// test-host installs): every ported scenario through the driver against a real
// Room, the scenario's transition and katah writes as room system results, and
// a connected in-process client that stays hash-equal with the room throughout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stampTokenLoadouts } from '@w40k/engine/engine-context';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { Room } from '@w40k/net/room';
import { InProcessLink } from '@w40k/net/in-process';
import { syncHashes } from '@w40k/net/hash';
import { installGameTestApi } from '../src/api.ts';
import type { Dict, GameTestApi } from '../src/api.ts';
import { GameDriver } from '../src/playwright.ts';
import { fakeWindow, inProcessPage } from '../src/inprocess.ts';
import { applyRoomSystemWrites, createRoomHost } from '../src/room-host.ts';
import type { RoomLike } from '../src/room-host.ts';
import { katahPolicyDiffs, prepareLoadedState, scenarioContext } from '../src/scenario.ts';
import type { Scenario } from '../src/scenario.ts';
import { engineData } from './support/node-data.ts';

const REPO = fileURLToPath(new URL('../../../../', import.meta.url));
const SCENARIOS = fileURLToPath(new URL('../scenarios/', import.meta.url));
const scenarios: Scenario[] = readdirSync(SCENARIOS).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(join(SCENARIOS, f), 'utf8')) as Scenario);

function fixture(name: string): Dict {
  for (const d of ['40k/tests/saves', '40k/saves']) {
    try {
      const r = loadSave(readFileSync(join(REPO, d, `${name}.w40ksave`)), { codec: nodeGzipCodec });
      if (r.ok) return r.state as Dict;
    } catch {
      // next directory
    }
  }
  throw new Error(`fixture ${name}`);
}

/** The app's scenario boot (web/apps/game/src/ui/test-host.ts) on a bare Room, plus a client seat 1. */
function roomGame(sc: Scenario): { api: GameTestApi; room: Room; link: InProcessLink } {
  const data = engineData();
  const state = fixture(String(sc.fixture));
  prepareLoadedState(state as never, sc, data);
  let api: GameTestApi | null = null;
  const logger = { debug: () => {}, info: () => {}, warn: (m: string) => api?.log('warning', m, 'engine'), error: (m: string) => api?.log('error', m, 'engine') };
  const ctx = scenarioContext(state as never, sc, data, logger);
  // the peer-local TokenVisual stamping both sides make (web/apps/game localEffectFor)
  const localEffect = (s: Dict): void => void (data.loadout && stampTokenLoadouts(s as never, data.loadout));
  const room = Room.create({ room: `t-${sc.id}`, ctx, state: state as never, tokens: { '1': 'a', '2': 'b' }, rngSeeds: 'none', shareRng: true, localEffect: localEffect as never });
  const link = new InProcessLink(room, { player: 1, token: 'a', localEffect });
  assert.ok(link.connect(), 'seat 1 connects');
  assert.ok(room.start().ok, 'START_GAME');
  const r = room as unknown as RoomLike;
  applyRoomSystemWrites(r, 'katah_policy', katahPolicyDiffs(r.state, sc));
  let selected: string | null = null;
  const host = createRoomHost(() => r, {
    id: 'test-room',
    afterTransition: (rr, tx) => tx.apply('phase_enter', katahPolicyDiffs(rr.state, sc)),
    // the app selects on its board (BoardUI.select); here a plain selection
    selectUnit: (id) => ((selected = id), true),
    selectedUnit: () => selected,
  });
  if (typeof sc.transition_to_phase === 'number') host.transitionToPhase!(sc.transition_to_phase);
  api = installGameTestApi(host, fakeWindow() as never);
  (globalThis as unknown as { __game: GameTestApi }).__game = api;
  return { api, room, link };
}

for (const sc of scenarios) {
  test(`scenario ${sc.id} through a net Room (room-host): passes, the client stays hash-equal`, async () => {
    const { api, room, link } = roomGame(sc);
    assert.equal(Number(room.state.meta.phase), sc.transition_to_phase, 'transition_to_phase reached the room state');
    const rep = await new GameDriver(inProcessPage()).runScenario(sc, { shotDir: '/shots', viewport: 'node' });
    const bad = rep.steps.find((s) => s.status !== 'pass');
    assert.equal(rep.status, 'pass', bad ? `step ${bad.index} ${bad.act}: ${bad.detail}` : JSON.stringify(rep.verify));
    assert.deepEqual(api.errors(), []);
    // Nothing outside a result but the engine's in-place loadout memo (TokenVisual stamping
    // re-run mid-action; .llm/net-design.md lists it), which the room ships as an `untracked` batch.
    const untracked = room.untrackedLog.flatMap((u) => u.paths.filter((p) => !/\._loadout_(version|checked)$/.test(p)).map((p) => `${u.actionType}: ${p}`));
    assert.deepEqual(untracked, [], 'no writes outside the results (system writes included)');
    assert.deepEqual(syncHashes(link.client.state as Dict), syncHashes(room.state as Dict), 'the client applied every result, system ones included');
  });
}

test('room-host: no room -> empty reads and a failed dispatch; a refused submit is a failed summary', () => {
  let room: RoomLike | null = null;
  const host = createRoomHost(() => room);
  assert.deepEqual(host.getState(), {});
  assert.deepEqual(host.availableActions!(), []);
  assert.equal(host.pendingWindow!(), null);
  const r0 = host.dispatch({ type: 'END_MOVEMENT' });
  assert.equal(r0.success, false);
  assert.match(String(r0.error), /no game is running/);
  const sc = scenarios.find((s) => s.id === 'movement_lock_mode')!;
  room = roomGame(sc).room as unknown as RoomLike;
  const r1 = host.dispatch({ type: 'NOT_AN_ACTION' });
  assert.equal(r1.success, false);
  assert.ok(String(r1.error).length > 0);
  const r2 = host.dispatch({ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'U_BLADE_CHAMPION_A' });
  assert.equal(r2.success, true, String(r2.error));
  assert.ok(r2.changes > 0);
  assert.equal(r2.phaseAfter, 7);
});
