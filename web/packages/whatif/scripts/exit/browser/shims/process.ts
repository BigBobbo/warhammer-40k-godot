// HARNESS-ONLY: the engine's data build modules (bundled through the Node data
// loaders) have a CLI guard reading process.argv. Imported first by worker.ts.
const g = globalThis as unknown as { process?: { argv: string[]; env: Record<string, string> } };
g.process ??= { argv: [], env: {} };
export {};
