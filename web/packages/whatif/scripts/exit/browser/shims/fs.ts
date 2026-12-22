// HARNESS-ONLY stand-in for node:fs in the browser workers (until C1's
// browser-safe engine context): the engine's Node data loaders read
// src/data/generated/*.json with readFileSync; here that is a synchronous
// XMLHttpRequest (allowed in workers) to the harness server, which serves the
// engine's generated directory under any ".../generated/" path.
export function readFileSync(path: string, enc?: string): string {
  const xhr = new XMLHttpRequest();
  xhr.open('GET', path, false);
  xhr.send();
  if (xhr.status !== 200) throw new Error(`readFileSync shim: GET ${path} -> ${xhr.status}`);
  void enc;
  return xhr.responseText;
}
export function existsSync(): boolean {
  return false;
}
export function writeFileSync(): never {
  throw new Error('writeFileSync is not available in the browser');
}
export function readdirSync(): string[] {
  return [];
}
export default { readFileSync, existsSync, writeFileSync, readdirSync };
