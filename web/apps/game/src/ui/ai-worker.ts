// The AI seat of a vs-AI game, off the main thread: AI4's AiSeat (driver over a lockstep
// Replica, turn-taking on Room.waitingOn) on its own NetClient for the seat. The page bridges
// that client to the Room (WorkerAiSeat in ai-seat.ts): what the client sends goes to
// room.receive(seat), what the Room sends the seat is posted here. The page's own client for
// the seat stays connected (the board shows it); this one is the AI's.
//   page -> worker: init, msg (every ServerMessage for the seat), pause, resume, step, speed (watch mode), stop
//   worker -> page: send (a ClientMessage), status (AiSeatStatus), thinking (a decision's game-log entries), log
import { stampTokenLoadouts } from '@w40k/engine/engine-context';
import type { State } from '@w40k/engine/core';
import type { EngineSettings } from '@w40k/engine/engine';
import { NetClient } from '@w40k/net';
import type { ServerMessage } from '@w40k/net';
import { AiSeat } from './ai-seat.ts';
import { fetchAiData, loadEngineTables } from './engine-data.ts';

type Dict = { [key: string]: unknown };
export interface WorkerInit {
  t: 'init';
  room: string;
  seat: number;
  token: string;
  aiSeed: number;
  inActionSeed: number;
  humanSeats: number[];
  /** AiSeatOptions.newAiSeats. */
  newAiSeats?: number[];
  /** WorkerAiSeatOptions.thinkAhead. */
  thinkAhead?: boolean;
  started: boolean;
  /** AiData.userPlans: the player's own plans (localStorage, which a worker cannot read). */
  userPlans?: Record<string, unknown>;
  /** The seat's AI plan (set_player_plan; watch mode's per-seat plans). */
  plan?: Dict;
  /** Every AI seat's plan (the lockstep context's in-action deciders). */
  plans?: { [seat: number]: Dict };
  /** The room's EngineSettings (the replica's context must match the room's). */
  engineSettings?: Partial<EngineSettings>;
}
export type ToWorker = WorkerInit | { t: 'msg'; msg: ServerMessage } | { t: 'pause' } | { t: 'resume' } | { t: 'step' } | { t: 'speed'; ms: number } | { t: 'stepmode'; on: boolean } | { t: 'continue' } | { t: 'synced'; n: number } | { t: 'stop' };

declare const self: { postMessage(m: unknown): void; addEventListener(t: 'message', f: (ev: { data: ToWorker }) => void): void };

const queue: ToWorker[] = [];
let handle: ((m: ToWorker) => void) | null = null;
self.addEventListener('message', (ev) => (handle === null ? queue.push(ev.data) : handle(ev.data)));

const [tables, aiData] = await Promise.all([loadEngineTables(), fetchAiData()]);
const log = (line: string): void => self.postMessage({ t: 'log', line });

let client: NetClient | null = null;
let seat: AiSeat | null = null;
let init: WorkerInit | null = null;
// pause / speed sent before the seat started (watch mode starts paused or slowed): applied when it starts
let startPaused = false;
let startDelay = 0;
let startStepMode = false;

function startSeat(): void {
  if (seat !== null || client === null || client.state === null || init === null) return;
  const o = init;
  seat = new AiSeat({
    seat: o.seat,
    client,
    tables: tables as never,
    aiData: { ...aiData, userPlans: o.userPlans ?? {} },
    aiSeed: o.aiSeed,
    inActionSeed: o.inActionSeed,
    humanSeats: o.humanSeats,
    newAiSeats: o.newAiSeats,
    started: o.started,
    plan: o.plan,
    plans: o.plans,
    engineSettings: o.engineSettings,
    localEffect: (s: State) => void stampTokenLoadouts(s as never, (tables as Dict).loadout as never),
    log,
    now: () => performance.now(),
    onStatus: (s) => self.postMessage({ t: 'status', status: s }),
    onThinking: (player, blocks) => self.postMessage({ t: 'thinking', player, blocks }),
  });
  if (startDelay > 0) seat.setDelay(startDelay);
  if (startPaused) seat.pause();
  if (startStepMode) seat.setStepByStep(true);
  void seat.run();
}

handle = (m) => {
  if (m.t === 'init') {
    init = m;
    client = new NetClient({ room: m.room, player: m.seat, token: m.token, send: (msg) => self.postMessage({ t: 'send', msg }), localEffect: (s) => void stampTokenLoadouts(s as never, (tables as Dict).loadout as never) });
    // the room answers a resync with the seat's snapshot (posted back as a msg); the client takes
    // any snapshot (NetClient.receive), so no hello: the page's own client holds the seat's connection
    self.postMessage({ t: 'send', msg: { t: 'resync', reason: 'AI worker attached' } });
  } else if (m.t === 'msg') {
    if (client === null) return;
    client.receive(m.msg);
    if (seat === null) startSeat();
    else seat.onMessage(m.msg);
  } else if (m.t === 'pause') {
    startPaused = true;
    seat?.pause();
  } else if (m.t === 'resume') {
    startPaused = false;
    seat?.resume();
  } else if (m.t === 'step') seat?.step();
  else if (m.t === 'speed') {
    startDelay = m.ms;
    seat?.setDelay(m.ms);
  }
  else if (m.t === 'stepmode') {
    startStepMode = m.on;
    seat?.setStepByStep(m.on);
  } else if (m.t === 'continue') seat?.continueStep();
  else if (m.t === 'stop') seat?.stop();
};
for (const m of queue.splice(0)) handle(m);
