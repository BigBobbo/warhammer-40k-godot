// Minimal ambient types for the `ws` package (no @types/ws in the workspace):
// only what src/ws-host.ts and the test relay use.
declare module 'ws' {
  export interface RawData {
    toString(): string;
  }
  export class WebSocket {
    static readonly OPEN: number;
    readonly readyState: number;
    send(data: string): void;
    close(code?: number, reason?: string): void;
    terminate(): void;
    on(event: 'message', listener: (data: RawData) => void): this;
    on(event: 'close', listener: (code: number, reason: RawData) => void): this;
    on(event: 'error', listener: (err: Error) => void): this;
    on(event: 'pong', listener: () => void): this;
    off(event: 'pong', listener: () => void): this;
    ping(): void;
  }
  export interface IncomingMessageLike {
    url?: string;
  }
  export interface ServerOptions {
    port?: number;
    host?: string;
    path?: string;
    maxPayload?: number;
    perMessageDeflate?: boolean;
    noServer?: boolean;
    /** An http.Server to share (ws attaches to its 'upgrade' event). */
    server?: import('node:http').Server;
  }
  export class WebSocketServer {
    constructor(options: ServerOptions, callback?: () => void);
    address(): { port: number } | string | null;
    on(event: 'connection', listener: (ws: WebSocket, req: IncomingMessageLike) => void): this;
    on(event: 'listening', listener: () => void): this;
    on(event: 'error', listener: (err: Error) => void): this;
    close(cb?: (err?: Error) => void): void;
    readonly clients: Set<WebSocket>;
  }
}
