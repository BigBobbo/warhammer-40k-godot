// src/moves.ts (move_unit_to and the turn helpers) through window.__game over a real @w40k/net Room,
// the way web/apps/game's test-host installs it: the Orks vs Custodes save of scripts/app-turn.ts,
// one Custodes player turn (Normal moves, a refused move reset, the opponent's window declined, the
// end-of-turn 03.03 removals), with a connected client hash-equal with the room at the end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
import { declinePendingWindows, moveUnitTo, PX_PER_INCH, resolveCoherencyRemovals } from '../src/moves.ts';
import { katahPolicyDiffs, prepareLoadedState, scenarioContext } from '../src/scenario.ts';
import type { Scenario } from '../src/scenario.ts';
import { engineData } from './support/node-data.ts';

const REPO = fileURLToPath(new URL('../../../../', import.meta.url));
const SC = JSON.parse(readFileSync(new URL('../scripts/app-turn.scenario.json', import.meta.url), 'utf8')) as Scenario;

function roomGame(): { api: GameTestApi; room: Room; link: InProcessLink } {
  const data = engineData();
  const r = loadSave(readFileSync(join(REPO, '40k/tests/saves', `${String(SC.fixture)}.w40ksave`)), { codec: nodeGzipCodec });
  assert.ok(r.ok, 'fixture loads');
  const state = r.state as Dict;
  prepareLoadedState(state as never, SC, data);
  let api: GameTestApi | null = null;
  const logger = { debug: () => {}, info: () => {}, warn: (m: string) => api?.log('warning', m, 'engine'), error: (m: string) => api?.log('error', m, 'engine') };
  const ctx = scenarioContext(state as never, SC, data, logger);
  const localEffect = (s: Dict): void => void (data.loadout && stampTokenLoadouts(s as never, data.loadout));
  const room = Room.create({ room: 't-moves', ctx, state: state as never, tokens: { '1': 'a', '2': 'b' }, rngSeeds: 'none', shareRng: true, localEffect: localEffect as never });
  const link = new InProcessLink(room, { player: 1, token: 'a', localEffect });
  assert.ok(link.connect(), 'seat 1 connects');
  assert.ok(room.start().ok, 'START_GAME');
  const rl = room as unknown as RoomLike;
  applyRoomSystemWrites(rl, 'katah_policy', katahPolicyDiffs(rl.state, SC)); // (the app's scenario boot)
  let selected: string | null = null;
  const host = createRoomHost(() => rl, { id: 'test-moves', selectUnit: (id) => ((selected = id), true), selectedUnit: () => selected });
  api = installGameTestApi(host, fakeWindow() as never);
  (globalThis as unknown as { __game: GameTestApi }).__game = api;
  return { api, room, link };
}

const end = async (d: GameDriver, type: string): Promise<void> => {
  const r = await d.dispatch({ type, player: 1 });
  assert.equal(r.success, true, `${type}: ${r.error}`);
};

test('moveUnitTo / declinePendingWindows / resolveCoherencyRemovals: a whole Custodes turn over a net Room', async () => {
  const { api, room, link } = roomGame();
  const d = new GameDriver(inProcessPage());
  assert.equal((await d.phase()).name, 'COMMAND');
  const declined = await declinePendingWindows(d); // (the room opens P1's own Command-phase window at START_GAME)
  await end(d, 'END_COMMAND');
  // the Orks' war-cry window (no seat answers it with the AI off): StratagemDialog Decline
  declined.push(...(await declinePendingWindows(d)));
  assert.ok(declined.includes('P2 ork11e_war_cry'), declined.join(', '));
  assert.equal((await d.phase()).name, 'MOVEMENT');

  // a 3" Normal move: every model shifted alike, then confirmed
  const before = ((await d.path('units.U_BLADE_CHAMPION_A.models')) as Dict[])[0].position as { x: number; y: number };
  await declinePendingWindows(d); // (the Movement-phase start window)
  const ok = await moveUnitTo(d, 'U_BLADE_CHAMPION_A', { dx: 0, dy: 3 });
  assert.equal(ok.success, true, `${ok.error} after ${ok.steps.map((s) => `${s.action.type}:${s.summary.success}`).join(' ')}`);
  assert.deepEqual(ok.steps.map((s) => s.action.type), ['BEGIN_NORMAL_MOVE', 'STAGE_MODEL_MOVE', 'CONFIRM_UNIT_MOVE']);
  const after = ((await d.path('units.U_BLADE_CHAMPION_A.models')) as Dict[])[0].position as { x: number; y: number };
  assert.ok(Math.abs(after.y - before.y - 3 * PX_PER_INCH) < 1e-6 && Math.abs(after.x - before.x) < 1e-6, `moved 3" down: ${JSON.stringify([before, after])}`);
  assert.equal(await d.path('units.U_BLADE_CHAMPION_A.flags.moved'), true);

  // a refused move (beyond M) is reset: nothing staged is left, and END_MOVEMENT is not held by it
  await declinePendingWindows(d);
  const far = await moveUnitTo(d, 'U_CUSTODIAN_GUARD_B', { dx: 0, dy: 20 });
  assert.equal(far.success, false);
  assert.match(String(far.error), /exceed|cap|move/i);
  assert.equal(far.reset, true, 'RESET_UNIT_MOVE accepted');
  assert.equal(far.steps.at(-1)?.action.type, 'RESET_UNIT_MOVE');
  // ... and the same unit moves again after the reset, by explicit per-model destinations
  const models = ((await d.path('units.U_CUSTODIAN_GUARD_B.models')) as Dict[]).filter((m) => m.alive !== false);
  const dest = Object.fromEntries(models.map((m) => [String(m.id), [m.position.x, m.position.y + PX_PER_INCH] as [number, number]]));
  await declinePendingWindows(d);
  const again = await moveUnitTo(d, 'U_CUSTODIAN_GUARD_B', dest);
  assert.equal(again.success, true, again.error);
  await declinePendingWindows(d);
  await end(d, 'END_MOVEMENT');
  for (const t of ['END_SHOOTING', 'END_CHARGE', 'END_FIGHT']) {
    await declinePendingWindows(d);
    await end(d, t);
  }
  assert.equal((await d.phase()).name, 'SCORING');

  // END_SCORING opens the 03.03 choice (the save's Ork blobs break the 9" envelope): the dialog's answers
  await declinePendingWindows(d);
  const es = await d.dispatch({ type: 'END_SCORING', player: 1 });
  assert.equal(es.result?.trigger_coherency_removal, true, 'coherency removal offered');
  const removed = await resolveCoherencyRemovals(d);
  assert.ok(removed.length > 0 && removed.every((r) => r.startsWith('U_')), removed.join(','));
  assert.equal(await d.path('phase_state.scoring._awaiting_coherency_removal'), false);
  await declinePendingWindows(d);
  await end(d, 'END_SCORING');
  const ph = await d.phase();
  assert.equal(ph.activePlayer, 2, `the Orks' turn: ${JSON.stringify(ph)}`);
  assert.equal(ph.name, 'COMMAND');

  assert.deepEqual(api.errors(), []);
  assert.deepEqual(syncHashes(link.client.state as never), syncHashes(room.state as never), 'the client stays hash-equal with the room');
});
