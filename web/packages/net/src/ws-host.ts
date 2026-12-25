// A minimal WebSocket transport for Rooms (Node, `ws` package): frames are
// the protocol's JSON messages (protocol.ts), one per frame. This is the
// adapter the relay server will mount (see .llm/net-relay-wiring.md); it is
// kept out of the package index so browser bundles never import `ws`.
//
// Per connection: the first frame must be `hello` (a seat) or `watch` (a
// spectator) within `helloTimeoutMs`, else the socket is closed (4001).
// A bad hello gets the room's `error` and close 4001; an unknown room close
// 4003. A newer connection for the same seat replaces the old one (4002).
// A dropped socket is Room.disconnect / Room.unwatch.

import { WebSocketServer } from 'ws';
import type { RawData, WebSocket } from 'ws';
import type { ClientMessage, ServerMessage } from './protocol.ts';
import type { Room } from './room.ts';

export const CLOSE_BAD_HELLO = 4001;
export const CLOSE_REPLACED = 4002;
export const CLOSE_NO_ROOM = 4003;

export interface WsRoomHostOptions {
  /** Port to listen on (0 = any free port; `start()` returns the one chosen). */
  port?: number;
  host?: string;
  /** URL path the sockets connect to (default '/net/v1'). */
  path?: string;
  /** Room lookup by code (the server loads / restores rooms here). */
  rooms: (code: string) => Room | null;
  helloTimeoutMs?: number;
  /** Largest client frame accepted (default 64 KiB; snapshots only go server -> client). */
  maxPayload?: number;
  logger?: { info(msg: string): void; warn(msg: string): void };
}

type Binding = { room: Room; kind: 'seat'; player: number } | { room: Room; kind: 'watch'; id: string };

export class WsRoomHost {
  private readonly o: WsRoomHostOptions;
  private wss: WebSocketServer | null = null;
  /** room code + seat -> the live socket of that seat. */
  private readonly seatSockets = new Map<string, WebSocket>();
  private readonly bindings = new Map<WebSocket, Binding>();

  constructor(o: WsRoomHostOptions) {
    this.o = o;
  }

  /** Listen; resolves with the port. */
  start(): Promise<number> {
    return new Promise((resolve, reject) => {
      const wss = new WebSocketServer({ port: this.o.port ?? 0, host: this.o.host ?? '127.0.0.1', path: this.o.path ?? '/net/v1', maxPayload: this.o.maxPayload ?? 64 * 1024 });
      this.wss = wss;
      wss.on('error', reject);
      wss.on('listening', () => {
        const a = wss.address();
        resolve(typeof a === 'object' && a !== null ? a.port : 0);
      });
      wss.on('connection', (ws) => this.handleConnection(ws));
    });
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      const wss = this.wss;
      if (wss === null) return resolve();
      for (const ws of wss.clients) ws.terminate();
      wss.close(() => resolve());
      this.wss = null;
    });
  }

  /** Drop a seat's socket without a close handshake (a network failure, for tests and admin). */
  dropSeat(room: string, player: number): boolean {
    const ws = this.seatSockets.get(`${room}#${player}`);
    if (ws === undefined) return false;
    ws.terminate();
    return true;
  }

  /**
   * Serve one socket (also the entry point when the relay owns the HTTP server and
   * its upgrade handler: `wss.handleUpgrade(...) => host.handleConnection(ws)`).
   */
  handleConnection(ws: WebSocket): void {
    const timer = setTimeout(() => {
      if (!this.bindings.has(ws)) ws.close(CLOSE_BAD_HELLO, 'no hello');
    }, this.o.helloTimeoutMs ?? 10_000);
    ws.on('message', (data: RawData) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(data.toString()) as ClientMessage;
      } catch {
        this.o.logger?.warn('WsRoomHost: frame is not JSON');
        return;
      }
      const b = this.bindings.get(ws);
      if (b === undefined) {
        clearTimeout(timer);
        this.bind(ws, msg);
      } else if (b.kind === 'seat') {
        b.room.receive(b.player, msg);
      } else {
        b.room.receiveSpectator(b.id, msg);
      }
    });
    ws.on('close', () => {
      clearTimeout(timer);
      this.unbind(ws);
    });
    ws.on('error', (err: Error) => this.o.logger?.warn(`WsRoomHost: socket error ${err.message}`));
  }

  private bind(ws: WebSocket, msg: ClientMessage): void {
    if (msg.t !== 'hello' && msg.t !== 'watch') {
      ws.close(CLOSE_BAD_HELLO, 'first frame must be hello or watch');
      return;
    }
    const room = this.o.rooms(String(msg.room));
    if (room === null) {
      ws.send(JSON.stringify({ t: 'error', reason: `unknown room ${String(msg.room)}` } satisfies ServerMessage));
      ws.close(CLOSE_NO_ROOM, 'unknown room');
      return;
    }
    const sink = (m: ServerMessage): void => {
      if (ws.readyState === 1) ws.send(JSON.stringify(m));
    };
    if (msg.t === 'watch') {
      // Bind before the room answers, so a message it sends during watch() is not lost.
      this.bindings.set(ws, { room, kind: 'watch', id: String(msg.id) });
      if (!room.watch(msg, sink)) {
        this.bindings.delete(ws);
        ws.close(CLOSE_BAD_HELLO, 'refused');
      }
      return;
    }
    const player = Math.trunc(Number(msg.player));
    const key = `${room.id}#${player}`;
    const prev = this.seatSockets.get(key);
    this.bindings.set(ws, { room, kind: 'seat', player });
    if (!room.connect(msg, sink)) {
      this.bindings.delete(ws);
      ws.close(CLOSE_BAD_HELLO, 'refused');
      return;
    }
    this.seatSockets.set(key, ws);
    if (prev !== undefined && prev !== ws) {
      this.bindings.delete(prev); // its close must not disconnect the seat it no longer holds
      prev.close(CLOSE_REPLACED, 'replaced by a newer connection');
    }
    this.o.logger?.info(`WsRoomHost: P${player} connected to ${room.id}`);
  }

  private unbind(ws: WebSocket): void {
    const b = this.bindings.get(ws);
    if (b === undefined) return;
    this.bindings.delete(ws);
    if (b.kind === 'watch') {
      b.room.unwatch(b.id);
      return;
    }
    const key = `${b.room.id}#${b.player}`;
    if (this.seatSockets.get(key) === ws) {
      this.seatSockets.delete(key);
      b.room.disconnect(b.player);
      this.o.logger?.info(`WsRoomHost: P${b.player} disconnected from ${b.room.id}`);
    }
  }
}
