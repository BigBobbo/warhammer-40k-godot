// The Node APIs the AI-lab runner uses beyond @w40k/ai's minimal shim (packages/ai/types/node-shim.d.ts).
declare module 'node:fs' {
  export function mkdirSync(path: string, opts?: { recursive?: boolean }): void;
  export function readSync(fd: number, buffer: Uint8Array, offset: number, length: number, position: number | null): number;
  export function statSync(path: string): { isDirectory(): boolean };
  export function appendFileSync(path: string, data: string): void;
}
declare module 'node:module' {
  export function createRequire(url: string): (id: string) => unknown;
}
declare module 'node:path' {
  export function extname(p: string): string;
  export function isAbsolute(p: string): boolean;
}
declare module 'node:os' {
  export function homedir(): string;
  export function platform(): string;
}
declare module 'node:crypto' {
  export function createHash(alg: string): { update(data: string | Uint8Array): { digest(enc: 'hex'): string } };
}
