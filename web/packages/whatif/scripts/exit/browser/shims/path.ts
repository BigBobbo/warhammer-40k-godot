// HARNESS-ONLY stand-in for node:path (see fs.ts).
export function join(...parts: string[]): string {
  return parts.join('/').replace(/\/+/g, '/');
}
export const resolve = join;
export function dirname(p: string): string {
  return p.replace(/\/[^/]*$/, '') || '/';
}
export function basename(p: string): string {
  return p.replace(/^.*\//, '');
}
export function extname(p: string): string {
  const m = /\.[^./]*$/.exec(p);
  return m ? m[0] : '';
}
export function relative(_a: string, b: string): string {
  return b;
}
export const sep = '/';
export default { join, resolve, dirname, basename, extname, relative, sep };
