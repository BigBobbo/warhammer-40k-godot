// The AI seat's Web Worker: an AiSeatWorker over the browser environment.
import { serveAiSeat } from '../../src/seat/index.ts';
import type { HostMessage } from '../../src/seat/index.ts';
import { browserSeatEnv } from './env.ts';

declare const self: {
  postMessage(m: unknown): void;
  addEventListener(t: 'message', f: (ev: { data: unknown }) => void): void;
  removeEventListener(t: 'message', f: (ev: { data: unknown }) => void): void;
};

// messages that arrive while the tables load are kept and replayed in order
const early: unknown[] = [];
const hold = (ev: { data: unknown }): void => void early.push(ev.data);
self.addEventListener('message', hold);
const env = await browserSeatEnv();
self.removeEventListener('message', hold);
const w = serveAiSeat(self, env, () => performance.now());
for (const m of early.splice(0)) w.receive(m as HostMessage);
