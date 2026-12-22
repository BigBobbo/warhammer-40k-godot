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

`g68_cvo_purge_the_foe_vs_purge_the_foe_3_4068.json.gz`: Adeptus Custodes (Guardians of the
Throne, 40k/armies/adeptus_custodes.json, with the Shield-Captain on Dawneagle Jetbike) vs
Orks, exporter 2.1.0 from 3c7ffc3, re-exported IDENTICAL; replays hash-exact in recorded
mode. The only recorded SWEEPING_ADVANCE (Sweeping Advance oracle, Z3): action 522
(steps[568] of fromBundle; phase_completing, processed in FIGHT, R4 P1), after the Jetbike
fights (actions 507-521). batch-matrix row g68 (milestone jetbike_sweeping_advance; g46-g49,
g66, g67, g69 recorded no offer).

