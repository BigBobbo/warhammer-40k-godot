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

`cf_g06_cvc_priority_assets_vs_reconnaissance_1_4006.records-completions.json.gz`:
the same game re-recorded with exporter 2.1.0 (`records_phase_completions`,
from a08ded1, game code identical to the 2.0.0 recording). It differs from the
2.0.0 `replay/cf_g06_…` only by 50 recorded phase-completing actions
(`40k/tools/parity/compare_phase_completions.py`); two exports are IDENTICAL
under `compare_bundles.py`. Needed by `test/replay-phase-completions.test.ts`.
