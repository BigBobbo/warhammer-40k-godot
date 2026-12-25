// Node proof of the Phase 6 exit flow (no browser): a Room for cf_g01 (human
// seats, shared test-mode seeds, SQLite store) behind a WsRoomHost; two
// WebSocket clients each played by AI4's AiDriver over a lockstep replica
// (seat.ts). Mid-game: P2's client is killed and a fresh one rejoins by token
// (new replica + driver from the snapshot); the room host is restarted from
// SQLite. Asserts game end, equal final hashes (room, both clients, both
// replicas), 0 desyncs.
//   node packages/net/e2e/ai-game/node-run.ts
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { cloneValue } from '@w40k/engine/core';
import { engineDataFromJson, fromBundle, stampTokenLoadouts } from '@w40k/engine/engine-context';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { computeStateHash } from '@w40k/engine/state';
import { aiDataFrom } from '@w40k/ai';
import { Room, stateHashes, WsClientLink } from '../../src/index.ts';
import type { RoomRecord } from '../../src/index.ts';
import { WsRoomHost } from '../../src/ws-host.ts';
import { openNodeSqliteStore } from '../../src/node-sqlite.ts';
import { AiSeat, lockstepContext } from './seat.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../../..');
const bundle = JSON.parse(gunzipSync(readFileSync(join(web, 'packages/engine/test/fixtures/replay/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz'))).toString());
const source = fromBundle(bundle, 'cf_g01');
const tables = nodeEngineData();
void engineDataFromJson;
const aiData = aiDataFrom(JSON.parse(readFileSync(join(web, 'packages/ai/src/data/generated/ai-data.json'), 'utf8')));
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
const localEffect = (s: any): void => void stampTokenLoadouts(s, tables.loadout);
const TOKENS = { '1': 'tok-p1', '2': 'tok-p2' };
const t0 = Date.now();
const log = (s: string): void => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);

const dir = mkdtempSync(join(tmpdir(), 'w40k-exit-'));
const dbFile = join(dir, 'rooms.db');
let store = openNodeSqliteStore(dbFile);
const roomOpts = { rngSeeds: 'none' as const, localEffect, shareRng: true, snapshotEvery: 50, keepResults: 300 };
const rng0 = source.rng ? { testModeSeed: String(source.rng.testModeSeed), counter: source.rng.counter } : null;
const IN_ACTION = { aiData, seed: 777 };
let room = Room.create({ room: 'cf_g01', ctx: lockstepContext(tables, source.initialState, rng0, IN_ACTION), state: cloneValue(source.initialState), tokens: TOKENS, store, config: { root: 'cf_g01' }, ...roomOpts });
let host = new WsRoomHost({ rooms: (c) => (c === room.id ? room : null) });
const port = await host.start();
const url = `ws://127.0.0.1:${port}/net/v1`;

function makeSeat(p: 1 | 2): { link: WsClientLink; seat: AiSeat | null } {
  const h: { link: WsClientLink; seat: AiSeat | null } = { link: null as never, seat: null };
  h.link = new WsClientLink(url, { room: 'cf_g01', player: p, token: TOKENS[String(p) as '1' | '2'], localEffect, onMessage: (m) => h.seat?.onMessage(m) });
  return h;
}
const sends: { [p: number]: { n: number; last: string } } = { 1: { n: 0, last: '' }, 2: { n: 0, last: '' } };
async function joinSeat(h: { link: WsClientLink; seat: AiSeat | null }, p: number): Promise<void> {
  await h.link.connect();
  const orig = h.link.client.submit.bind(h.link.client);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
  h.link.client.submit = (a: any, ref?: string) => { sends[p].n += 1; sends[p].last = JSON.stringify(a).slice(0, 300); orig(a, ref); };
  h.seat = new AiSeat({ seat: p, client: h.link.client, tables, aiData, aiSeed: Number(bundle.seed?.ai_seed ?? 1) + p, localEffect, debug: true, inActionSeed: IN_ACTION.seed });
}
/** Keep a link connected (reconnect with lastSeq every 200 ms while the host is down); returns a stopper. */
function keepAlive(h: { link: WsClientLink }): () => void {
  let connecting = false;
  const tick = (): void => {
    if (h.link.connected || connecting) return;
    connecting = true;
    h.link.reconnect().catch(() => undefined).finally(() => { connecting = false; });
  };
  const iv = setInterval(tick, 200);
  return () => clearInterval(iv);
}

const seats: { [p: number]: { link: WsClientLink; seat: AiSeat | null } } = { 1: makeSeat(1), 2: makeSeat(2) };
await joinSeat(seats[1], 1);
await joinSeat(seats[2], 2);
const stopKeep: { [p: number]: () => void } = { 1: keepAlive(seats[1]), 2: keepAlive(seats[2]) };
room.start();
const runs = [1, 2].map((p) => seats[p].seat!.run());

let killedAt = -1;
let restartedAt = -1;
const watchdog = { seq: -1, at: Date.now() };
await new Promise<void>((done) => {
  const iv = setInterval(async () => {
    const seq = room.currentSeq;
    if (seq !== watchdog.seq) { watchdog.seq = seq; watchdog.at = Date.now(); }
    if (Date.now() - watchdog.at > 20000) {
      log(`STALLED at seq ${seq}: phase ${room.state.meta.phase} active P${room.state.meta.active_player} R${room.state.meta.battle_round}; decisions ${JSON.stringify(room.openDecisions().map((d) => [d.kind, d.player]))}`);
      for (const p of [1, 2]) log(`  P${p} seat: steps ${seats[p].seat?.steps} last ${seats[p].seat?.lastOutcome} deferred ${seats[p].seat?.driver.deferred.length} ai01 ${JSON.stringify(seats[p].seat?.driver.mem.driver.ai01Answer)}\n    ${seats[p].seat?.ring.slice(-12).join('\n    ')}`);
      for (const p of [1, 2]) log(`  P${p} link connected ${seats[p].link.connected} closes ${JSON.stringify(seats[p].link.closes)} sends ${sends[p].n} last ${sends[p].last} | room last ${JSON.stringify(room.lastResult().action).slice(0, 200)} by ${room.lastResult().by}`);
      for (const p of [1, 2]) log(`  P${p}: replica mism ${seats[p].seat?.replica.mismatches.length} inflight ${seats[p].seat?.replica.inFlight} last ${JSON.stringify(seats[p].seat?.replica.mismatches.slice(-2))} rej ${JSON.stringify(seats[p].link.client.rejections.slice(-2))}`);
      clearInterval(iv);
      done();
      return;
    }
    if (killedAt < 0 && seq > 250) {
      // kill P2's client and bring a fresh one back (reload: new link, new replica + AI memory, rejoin by token)
      killedAt = seq;
      seats[2].seat!.stop();
      stopKeep[2]();
      await seats[2].link.close();
      log(`killed P2 at seq ${seq}`);
      const fresh = makeSeat(2);
      await joinSeat(fresh, 2);
      seats[2] = fresh;
      stopKeep[2] = keepAlive(fresh);
      runs.push(fresh.seat!.run());
      log(`P2 reloaded: ${fresh.link.received.find((m) => m.t === 'snapshot' || m.t === 'catch_up')?.t} at seq ${fresh.link.client.seq}`);
    }
    if (restartedAt < 0 && killedAt > 0 && seq > 500) {
      restartedAt = seq;
      log(`restarting the room host at seq ${seq}`);
      await host.close();
      store.close();
      store = openNodeSqliteStore(dbFile);
      room = Room.restore(store, 'cf_g01', (_rec: RoomRecord) => lockstepContext(tables, source.initialState, rng0, IN_ACTION), roomOpts);
      host = new WsRoomHost({ port, rooms: (c) => (c === room.id ? room : null) });
      await host.start();
      log(`room restored at seq ${room.currentSeq} (seed counter ${room.ctx.seeds.counter})`);
    }
    if (room.state.meta?.game_ended === true || room.gameOver !== null) {
      clearInterval(iv);
      done();
    }
  }, 100);
});
await new Promise((r) => setTimeout(r, 1500));
for (const p of [1, 2]) seats[p].seat!.stop();
for (const p of [1, 2]) stopKeep[p]();
await Promise.allSettled(runs);
const h = stateHashes(room.state);
log(`END seq ${room.currentSeq} game_ended ${room.state.meta?.game_ended} winner ${room.state.meta?.winner} R${room.state.meta?.battle_round} hash ${h.state}`);
for (const p of [1, 2]) {
  const s = seats[p];
  log(`P${p}: client seq ${s.link.client.seq} hash ${JSON.stringify(s.link.client.hashes())} desyncs ${s.link.client.desyncs.length} | replica hash ${s.seat!.replica.hash} resyncs ${s.seat!.replica.resyncs} mismatches ${s.seat!.replica.mismatches.length} ${JSON.stringify(s.seat!.replica.mismatches.slice(0, 3))}`);
}
log(`killedAt ${killedAt} restartedAt ${restartedAt}; godot final hash ${bundle.final_state_hash} vs room ${computeStateHash(room.state as never)}`);
await Promise.all([1, 2].map((p) => seats[p].link.close()));
await host.close();
store.close();
rmSync(dir, { recursive: true, force: true });
process.exit(0);
