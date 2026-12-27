// The legacy relay's WebSocket protocol, transcribed from server/relay-server.js
// (generateCode :946, handleCreate :1009, handleJoin :1030, handleRelay :1061,
// replaceDeadGuest, handleDisconnect :1075, send :1107) — the same frames and rules, without
// SQLite (server/'s dependencies are not installed in web/). Of the HTTP API it
// answers only what a page asks on its own (the game app's new-game screen lists
// the cloud armies): GET /api/armies (none saved), GET /api/armies/<name> and
// /api/game-player-id (404), with the relay's CORS headers (setCORSHeaders :202)
// and its OPTIONS preflight. Tests of src/relay.ts run against this;
// `RELAY_URL=ws://... node --test` runs the same test against a real
// relay-server.js instead.
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;

export class LegacyRelay {
  readonly games = new Map<string, { host: WebSocket; guest: WebSocket | null }>();
  private readonly clientGames = new Map<WebSocket, string>();
  private wss: WebSocketServer | null = null;
  private http: Server | null = null;
  /** Sockets that are dead without a close (a phone that slept): nothing goes in or out, a ping is not answered. */
  readonly dead = new Set<WebSocket>();
  /** relay-server.js RELAY_GUEST_PING_MS. */
  guestPingMs = 3000;
  /** Every frame type received (diagnostics). */
  readonly seen: string[] = [];

  start(): Promise<number> {
    return new Promise((resolve) => {
      const http = createServer((req, res) => answerHttp(req, res));
      const wss = new WebSocketServer({ server: http });
      this.http = http;
      this.wss = wss;
      http.listen(0, '127.0.0.1', () => resolve((http.address() as { port: number }).port));
      wss.on('connection', (ws) => {
        ws.on('message', (data) => {
          if (this.dead.has(ws)) return;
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
      const http = this.http;
      if (wss === null) return resolve();
      for (const ws of wss.clients) ws.terminate();
      wss.close(() => (http === null ? resolve() : http.close(() => resolve())));
      this.wss = null;
      this.http = null;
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
    if (game.guest) return this.replaceDeadGuest(ws, code, game.guest);
    game.guest = ws;
    this.clientGames.set(ws, code);
    send(ws, { type: 'joined', code });
    send(game.host, { type: 'guest_joined' });
  }

  private replaceDeadGuest(ws: WebSocket, code: string, old: WebSocket): void {
    const alive = (): void => {
      if (this.dead.has(old)) return;
      clearTimeout(timer);
      send(ws, { type: 'error', message: 'Game is full' });
    };
    const timer = setTimeout(() => {
      old.off('pong', alive);
      if (ws.readyState !== 1) return;
      if (this.games.get(code)?.guest === old) {
        this.handleDisconnect(old);
        old.terminate();
      }
      this.handleJoin(ws, code);
    }, this.guestPingMs);
    old.on('pong', alive);
    old.ping();
  }

  private handleRelay(ws: WebSocket, data: unknown): void {
    const code = this.clientGames.get(ws);
    if (!code) return;
    const game = this.games.get(code);
    if (!game) return;
    const target = ws === game.host ? game.guest : game.host;
    if (target && target.readyState === 1 && !this.dead.has(target)) send(target, { type: 'relay', data });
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

/** relay-server.js handleHttp for the army reads (handleArmies :782 with nothing saved, handleGamePlayerId :896 without the file). */
function answerHttp(req: IncomingMessage, res: ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Player-ID');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }
  const path = (req.url ?? '/').split('?')[0];
  const json = (status: number, body: unknown): void => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (req.method === 'GET' && path === '/api/armies') return json(200, { armies: [] });
  if (req.method === 'GET' && path.startsWith('/api/armies/')) return json(404, { error: 'Army not found' });
  if (req.method === 'GET' && path === '/api/game-player-id') return json(404, { error: 'Game player ID file not found. Launch the game at least once first.' });
  json(404, { error: 'Not found' });
}
