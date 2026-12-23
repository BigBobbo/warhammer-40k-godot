// The legacy relay's WebSocket protocol, transcribed from server/relay-server.js
// (generateCode :946, handleCreate :1009, handleJoin :1030, handleRelay :1061,
// handleDisconnect :1075, send :1107) — the same frames and rules, without the
// HTTP API and SQLite (server/'s dependencies are not installed in web/). Tests
// of src/relay.ts run against this; `RELAY_URL=ws://... node --test` runs the
// same test against a real relay-server.js instead.
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;

export class LegacyRelay {
  readonly games = new Map<string, { host: WebSocket; guest: WebSocket | null }>();
  private readonly clientGames = new Map<WebSocket, string>();
  private wss: WebSocketServer | null = null;
  /** Every frame type received (diagnostics). */
  readonly seen: string[] = [];

  start(): Promise<number> {
    return new Promise((resolve) => {
      const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 }, () => resolve((wss.address() as { port: number }).port));
      this.wss = wss;
      wss.on('connection', (ws) => {
        ws.on('message', (data) => {
          let msg: { type?: string; code?: string; data?: unknown };
          try {
            msg = JSON.parse(data.toString());
          } catch {
            return;
          }
          this.seen.push(String(msg.type));
          switch (msg.type) {
            case 'create':
              this.handleCreate(ws);
              break;
            case 'join':
              this.handleJoin(ws, msg.code);
              break;
            case 'relay':
              this.handleRelay(ws, msg.data);
              break;
            default:
          }
        });
        ws.on('close', () => this.handleDisconnect(ws));
      });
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

  private generateCode(): string {
    let code = '';
    for (let i = 0; i < CODE_LENGTH; i++) code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    return code;
  }

  private handleCreate(ws: WebSocket): void {
    let code: string;
    let attempts = 0;
    do {
      code = this.generateCode();
      attempts++;
    } while (this.games.has(code) && attempts < 100);
    if (attempts >= 100) return send(ws, { type: 'error', message: 'Could not generate game code' });
    this.games.set(code, { host: ws, guest: null });
    this.clientGames.set(ws, code);
    send(ws, { type: 'created', code });
  }

  private handleJoin(ws: WebSocket, raw: string | undefined): void {
    if (!raw) return send(ws, { type: 'error', message: 'No code provided' });
    const code = raw.toUpperCase().trim();
    const game = this.games.get(code);
    if (!game) return send(ws, { type: 'error', message: 'Game not found' });
    if (game.guest) return send(ws, { type: 'error', message: 'Game is full' });
    game.guest = ws;
    this.clientGames.set(ws, code);
    send(ws, { type: 'joined', code });
    send(game.host, { type: 'guest_joined' });
  }

  private handleRelay(ws: WebSocket, data: unknown): void {
    const code = this.clientGames.get(ws);
    if (!code) return;
    const game = this.games.get(code);
    if (!game) return;
    const target = ws === game.host ? game.guest : game.host;
    if (target && target.readyState === 1) send(target, { type: 'relay', data });
  }

  private handleDisconnect(ws: WebSocket): void {
    const code = this.clientGames.get(ws);
    if (!code) return;
    const game = this.games.get(code);
    if (!game) {
      this.clientGames.delete(ws);
      return;
    }
    const other = ws === game.host ? game.guest : game.host;
    if (other && other.readyState === 1) send(other, { type: 'opponent_disconnected' });
    if (ws === game.host) {
      if (game.guest) this.clientGames.delete(game.guest);
      this.games.delete(code);
    } else {
      game.guest = null;
    }
    this.clientGames.delete(ws);
  }
}

function send(ws: WebSocket, msg: unknown): void {
  if (ws.readyState === 1) ws.send(JSON.stringify(msg));
}
