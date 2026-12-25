// Minimal ambient types for the Node built-ins packages/sim uses (the Node
// executor, its worker entry, tests and the bench script). The workspace has no
// @types/node; this keeps `tsc` strict without adding a dependency to the lock
// file (same approach as packages/ai/types/node-shim.d.ts).
declare module 'node:worker_threads' {
  export interface WorkerOptions {
    workerData?: unknown;
    execArgv?: string[];
  }
  export class Worker {
    constructor(filename: string | URL, options?: WorkerOptions);
    postMessage(value: unknown): void;
    on(event: 'message', listener: (value: unknown) => void): this;
    on(event: 'error', listener: (err: Error) => void): this;
    on(event: 'exit', listener: (code: number) => void): this;
    terminate(): Promise<number>;
    unref(): void;
  }
  export interface MessagePort {
    postMessage(value: unknown): void;
    on(event: 'message', listener: (value: unknown) => void): this;
  }
  export const parentPort: MessagePort | null;
  export const isMainThread: boolean;
  export const workerData: unknown;
}
declare module 'node:os' {
  export function availableParallelism(): number;
  export function cpus(): unknown[];
}
declare module 'node:perf_hooks' {
  export const performance: { now(): number };
}
declare module 'node:url' {
  export function fileURLToPath(url: string | URL): string;
  export function pathToFileURL(path: string): URL;
}
declare module 'node:fs' {
  export function readFileSync(path: string): Uint8Array;
  export function readFileSync(path: string, enc: 'utf8'): string;
  export function writeFileSync(path: string, data: string | Uint8Array): void;
  export function existsSync(path: string): boolean;
  export function mkdirSync(path: string, opts?: { recursive?: boolean }): void;
}
declare module 'node:zlib' {
  export function gunzipSync(buf: Uint8Array): Uint8Array;
  export function gzipSync(buf: Uint8Array | string): Uint8Array;
}
declare module 'node:http' {
  interface Req { url?: string }
  interface Res { writeHead(code: number, headers?: Record<string, string>): void; end(body?: string | Uint8Array): void }
  interface Server { listen(port: number, host: string, cb: () => void): void; address(): unknown; close(): void }
  export function createServer(handler: (req: Req, res: Res) => void): Server;
}
declare module 'node:path' {
  export function join(...parts: string[]): string;
  export function dirname(p: string): string;
  export function resolve(...parts: string[]): string;
  export function extname(p: string): string;
}
declare module 'node:test' {
  type Fn = (t: { name: string }) => void | Promise<void>;
  export function test(name: string, fn: Fn): Promise<void>;
  export function test(name: string, opts: { timeout?: number; skip?: boolean | string }, fn: Fn): Promise<void>;
  export function describe(name: string, fn: () => void): void;
  export default test;
}
declare module 'node:assert/strict' {
  interface Assert {
    (value: unknown, message?: string): asserts value;
    ok(value: unknown, message?: string): asserts value;
    equal(actual: unknown, expected: unknown, message?: string): void;
    notEqual(actual: unknown, expected: unknown, message?: string): void;
    deepEqual(actual: unknown, expected: unknown, message?: string): void;
    notDeepEqual(actual: unknown, expected: unknown, message?: string): void;
    throws(fn: () => unknown, expected?: unknown, message?: string): void;
    rejects(p: Promise<unknown> | (() => Promise<unknown>), expected?: unknown, message?: string): Promise<void>;
    fail(message?: string): never;
    match(value: string, re: RegExp, message?: string): void;
  }
  const assert: Assert;
  export default assert;
}
declare const process: {
  argv: string[];
  env: Record<string, string | undefined>;
  exit(code?: number): never;
  exitCode?: number;
  stdout: { write(s: string): boolean };
};
