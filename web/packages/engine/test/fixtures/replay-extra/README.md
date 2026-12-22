# replay-extra

Batch bundles that `test/fixtures/replay/` keeps manifest-only (see its
`MANIFEST.json`, same sha256) but that other oracles were exported against:

| bundle | needed by |
|---|---|
| g02, g06 | `godot-movement-fight-goldens.json.gz` (2.7), `godot-targeting-goldens.json.gz` (2.2), `scripts/bench-engagement.ts` |
| g08 | `godot-targeting-goldens.json.gz` (2.2) |

Restored byte-identical from 866b301. Kept out of `replay/` so the coverage
meter and the batch replay tests (which scan `replay/`) are unchanged. Tests
find a bundle in either directory through `test/support/bundle-path.ts`.
