// Build-time data export: `npm run build:data -w @w40k/engine` (or
// `node src/data/build.ts [domain...]` in web/packages/engine).
//
// Each domain folder src/data/<domain>/build.ts exports
//   buildGenerated(repoRoot: string): Record<string, unknown>
// mapping a file name in src/data/generated/ to its JSON value. It reads the raw
// Godot data under 40k/ with node:fs (build time only: nothing under
// src/data/ except the build.ts files touches the file system), runs the ported
// parsers, and returns what the runtime loaders read. test/data-*.test.ts check
// that the committed files equal a fresh build.
import { writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

export const DOMAINS = ['stratagems', 'loadout', 'army', 'leaders', 'zones', 'terrain', 'missions', 'abilities'] as const;

export const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
export const GENERATED_DIR = fileURLToPath(new URL('./generated/', import.meta.url));

/** Stable text of a generated file (compact JSON + newline). */
export function generatedText(value: unknown): string {
  return JSON.stringify(value) + '\n';
}

export async function buildDomain(domain: string): Promise<Record<string, unknown> | null> {
  const file = fileURLToPath(new URL(`./${domain}/build.ts`, import.meta.url));
  if (!existsSync(file)) return null;
  const mod = (await import(`./${domain}/build.ts`)) as { buildGenerated(root: string): Record<string, unknown> };
  return mod.buildGenerated(REPO_ROOT);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const want = process.argv.slice(2);
  for (const d of want.length ? want : DOMAINS) {
    const files = await buildDomain(d);
    if (!files) {
      console.log(`[build:data] ${d}: no build.ts, skipped`);
      continue;
    }
    for (const [name, value] of Object.entries(files)) {
      const text = generatedText(value);
      writeFileSync(join(GENERATED_DIR, name), text);
      console.log(`[build:data] ${d}: ${name} (${(text.length / 1024).toFixed(0)} KiB)`);
    }
  }
}
