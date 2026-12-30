// The new AI's seat off the main thread. Same messages as ai-worker.ts (the page side is WorkerAiSeat in ai-seat.ts):
// the seat's own NetClient lives here, the page passes its messages to and from the room.
import { stampTokenLoadouts } from '@w40k/engine/engine-context';
import { NetClient } from '@w40k/net';
import type { ToWorker, WorkerInit } from './ai-worker.ts';
import { loadEngineTables } from './engine-data.ts';
import { NewAiPlayer } from './new-ai-seat.ts';

type Dict = { [key: string]: unknown };
declare const self: { postMessage(m: unknown): void; addEventListener(t: 'message', f: (ev: { data: ToWorker }) => void): void };

const queue: ToWorker[] = [];
let handle: ((m: ToWorker) => void) | null = null;
self.addEventListener('message', (ev) => (handle === null ? queue.push(ev.data) : handle(ev.data)));

const tables = await loadEngineTables();
let client: NetClient | null = null;
let player: NewAiPlayer | null = null;
/** Controls sent before the seat started. */
const early: ((p: NewAiPlayer) => void)[] = [];
const control = (f: (p: NewAiPlayer) => void): void => { if (player) f(player); else early.push(f); };

function start(o: WorkerInit): void {
  if (player || !client || client.state === null) return;
  player = new NewAiPlayer({
    seat: o.seat as 1 | 2, client, data: tables as never, seed: o.aiSeed, started: o.started, settings: o.engineSettings, thinkAhead: o.thinkAhead, currentAiSeats: [1, 2].filter((p) => !o.humanSeats.includes(p)),
    onStatus: (status) => self.postMessage({ t: 'status', status }),
    onThinking: (p, blocks) => self.postMessage({ t: 'thinking', player: p, blocks }),
    log: (line) => self.postMessage({ t: 'log', line }),
    now: () => performance.now(),
    settled,
  });
  for (const f of early.splice(0)) f(player);
  void player.run();
}

/** A round trip to the page: what it posted before the reply has arrived. */
const trips = new Map<number, () => void>();
let trip = 0;
const settled = (): Promise<void> => new Promise((r) => { trips.set(++trip, r); self.postMessage({ t: 'sync', n: trip }); });

let init: WorkerInit | null = null;
handle = (m) => {
  switch (m.t) {
    case 'init':
      init = m;
      client = new NetClient({ room: m.room, player: m.seat, token: m.token, send: (msg) => self.postMessage({ t: 'send', msg }), localEffect: (s) => void stampTokenLoadouts(s as never, (tables as Dict).loadout as never) });
      self.postMessage({ t: 'send', msg: { t: 'resync', reason: 'AI worker attached' } });
      break;
    case 'msg':
      client?.receive(m.msg);
      if (player) player.onMessage(m.msg);
      else if (init) start(init);
      break;
    case 'pause': control((p) => p.pause()); break;
    case 'resume': control((p) => p.resume()); break;
    case 'step': control((p) => p.step()); break;
    case 'speed': control((p) => p.setDelay(m.ms)); break;
    case 'stepmode': control((p) => p.setStepByStep(m.on)); break;
    case 'continue': control((p) => p.continueStep()); break;
    case 'synced': trips.get(m.n)?.(); trips.delete(m.n); break;
    case 'stop': player?.stop(); break;
  }
};
for (const m of queue.splice(0)) handle(m);
