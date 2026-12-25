// Where a recorded Godot batch bundle lives: test/fixtures/replay/ (the committed
// corpus the coverage meter and batch tests scan), else test/fixtures/replay-extra/
// (bundles that replay/MANIFEST.json keeps manifest-only but another oracle was
// exported against; byte-identical, same sha256 as the manifest), else
// test/fixtures/replay-astartes/ (the Space Marines / Space Wolves games g25-g45,
// scanned by the batch tests too; its own MANIFEST.json), else test/fixtures/replay-ai-parity/
// (g50-g65: 2 more games per SM/SW pairing for the AI parity measurement; not scanned).
import { existsSync } from 'node:fs';

const FIXTURES = new URL('../fixtures/', import.meta.url);

/** URL of `<id>.json.gz` (or of a `replay/<id>.json.gz` path), or null when neither directory has it. */
export function bundleUrl(idOrFile: string): URL | null {
  const name = idOrFile.split('/').pop()!.replace(/(\.json\.gz)?$/, '.json.gz');
  for (const dir of ['replay/', 'replay-extra/', 'replay-astartes/', 'replay-ai-parity/']) {
    const u = new URL(dir + name, FIXTURES);
    if (existsSync(u)) return u;
  }
  return null;
}

/**
 * The bundle a Godot oracle was exported AGAINST (goldens that address a bundle's snapshots /
 * actions by index: secondary-deck, stratagem-offer, window, targeting, movement-fight goldens).
 * Exporter 2.1.0 re-recordings insert the phase-completing actions, which shifts those indices,
 * so the 2.0.0 recording in test/fixtures/replay-legacy-2.0/ wins when it exists; else bundleUrl.
 */
export function oracleBundleUrl(idOrFile: string): URL | null {
  const name = idOrFile.split('/').pop()!.replace(/(\.json\.gz)?$/, '.json.gz');
  const legacy = new URL('replay-legacy-2.0/' + name, FIXTURES);
  return existsSync(legacy) ? legacy : bundleUrl(idOrFile);
}
