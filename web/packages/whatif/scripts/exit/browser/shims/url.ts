// HARNESS-ONLY stand-in for node:url (see fs.ts).
export function fileURLToPath(u: string | URL): string {
  return new URL(String(u)).pathname;
}
export function pathToFileURL(p: string): URL {
  return new URL(p, self.location.href);
}
export default { fileURLToPath, pathToFileURL };
