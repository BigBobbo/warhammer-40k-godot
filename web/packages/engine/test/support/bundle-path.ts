// Where a recorded Godot batch bundle lives: test/fixtures/replay/ (the committed
// corpus the coverage meter and batch tests scan), else test/fixtures/replay-extra/
// (bundles that replay/MANIFEST.json keeps manifest-only but another oracle was
// exported against; byte-identical, same sha256 as the manifest), else
// test/fixtures/replay-astartes/ (the Space Marines / Space Wolves games g25-g45,
// scanned by the batch tests too; its own MANIFEST.json).
import { existsSync } from 'node:fs';

const FIXTURES = new URL('../fixtures/', import.meta.url);

/** URL of `<id>.json.gz` (or of a `replay/<id>.json.gz` path), or null when neither directory has it. */
export function bundleUrl(idOrFile: string): URL | null {
  const name = idOrFile.split('/').pop()!.replace(/(\.json\.gz)?$/, '.json.gz');
  for (const dir of ['replay/', 'replay-extra/', 'replay-astartes/']) {
    const u = new URL(dir + name, FIXTURES);
    if (existsSync(u)) return u;
  }
  return null;
}
