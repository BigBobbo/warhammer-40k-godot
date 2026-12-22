// Vite's import.meta.glob (the demo lists 40k/armies/*.json with it).
interface ImportMeta {
  glob(pattern: string, options?: { query?: string; import?: string; eager?: boolean }): Record<string, unknown>;
}
