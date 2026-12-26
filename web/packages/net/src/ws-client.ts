// A NetClient over a standard WebSocket (the browser API; Node 22 has it as
// a global too). One link = one NetClient; `reconnect()` opens a new socket
// for the same client, which says hello with its last seq (catch-up).

import { NetClient } from './client.ts';
import type { ClientOptions } from './client.ts';
import type { ServerMessage } from './protocol.ts';

/** The part of the WHATWG WebSocket a link uses. */
export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export type WebSocketCtor = new (url: string) => WebSocketLike;

export interface WsClientOptions extends Omit<ClientOptions, 'send'> {
  /** WebSocket constructor (default: globalThis.WebSocket). */
  WebSocket?: WebSocketCtor;
  /** The socket closed (any reason; reconnect policy is the caller's). */
  onClose?: (ev: { code: number; reason: string }) => void;
}

const OPEN = 1;

export class WsClientLink {
  readonly url: string;
  readonly client: NetClient;
  /** Every message received, in order (diagnostics). */
  readonly received: ServerMessage[] = [];
  /** Close codes of the sockets this link had (4002 = replaced, ...). */
  readonly closes: Array<{ code: number; reason: string }> = [];
  private ws: WebSocketLike | null = null;
  private readonly onClose?: (ev: { code: number; reason: string }) => void;
  private readonly Ctor: WebSocketCtor;
  private waiters: Array<{ pred: () => boolean; resolve: () => void }> = [];

  constructor(url: string, o: WsClientOptions) {
    this.url = url;
    const g = (globalThis as unknown as { WebSocket?: WebSocketCtor }).WebSocket;
    const Ctor = o.WebSocket ?? g;
    if (Ctor === undefined) throw new Error('WsClientLink: no WebSocket implementation');
    this.Ctor = Ctor;
    const { WebSocket: _ws, onClose, ...co } = o;
    this.onClose = onClose;
    this.client = new NetClient({
      ...co,
      send: (msg) => {
        if (this.ws !== null && this.ws.readyState === OPEN) this.ws.send(JSON.stringify(msg));
      },
      connected: () => this.connected,
    });
  }

  get connected(): boolean {
    return this.ws !== null && this.ws.readyState === OPEN;
  }

  /** Open a socket and say hello; resolves when the room answered (snapshot / catch-up), rejects on error or close. */
  connect(): Promise<void> {
    const before = this.received.length;
    return new Promise((resolve, reject) => {
      const ws = new this.Ctor(this.url);
      this.ws = ws;
      let settled = false;
      ws.onopen = () => ws.send(JSON.stringify(this.client.hello()));
      ws.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data)) as ServerMessage;
        this.received.push(msg);
        this.client.receive(msg);
        if (!settled && this.received.length > before) {
          if (msg.t === 'snapshot' || msg.t === 'catch_up') {
            settled = true;
            resolve();
          } else if (msg.t === 'error') {
            settled = true;
            reject(new Error(msg.reason));
          }
        }
        this.wake();
      };
      ws.onclose = (ev) => {
        this.closes.push({ code: ev.code, reason: ev.reason });
        if (this.ws === ws) this.ws = null;
        this.client.linkDown();
        this.onClose?.({ code: ev.code, reason: ev.reason });
        if (!settled) {
          settled = true;
          reject(new Error(`closed ${ev.code} ${ev.reason}`));
        }
        this.wake();
      };
      ws.onerror = () => {
        if (!settled) {
          settled = true;
          reject(new Error('socket error'));
        }
      };
    });
  }

  /** Close the socket (graceful); resolves when it is closed. */
  close(): Promise<void> {
    const ws = this.ws;
    if (ws === null) return Promise.resolve();
    return new Promise((resolve) => {
      const prev = ws.onclose;
      ws.onclose = (ev) => {
        prev?.(ev);
        resolve();
      };
      ws.close(1000, 'bye');
    });
  }

  /** A new socket for the same client (hello with lastSeq -> catch-up, or a snapshot). */
  reconnect(): Promise<void> {
    return this.connect();
  }

  /** Resolves once `pred` holds (checked now and after every message / close); rejects after `timeoutMs`. */
  until(pred: () => boolean, timeoutMs = 10_000, what = 'condition'): Promise<void> {
    if (pred()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.resolve !== done);
        reject(new Error(`WsClientLink: timed out waiting for ${what}`));
      }, timeoutMs);
      const done = (): void => {
        clearTimeout(t);
        resolve();
      };
      this.waiters.push({ pred, resolve: done });
    });
  }

  private wake(): void {
    const ready = this.waiters.filter((w) => w.pred());
    if (ready.length === 0) return;
    this.waiters = this.waiters.filter((w) => !ready.includes(w));
    for (const w of ready) w.resolve();
  }
}
