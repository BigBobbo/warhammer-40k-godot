# replay-legacy-2.0

The codex-free batch bundles as recorded by `export_replay_bundle.gd` **2.0.0**
(before `records_phase_completions`): actions that completed their phase inside
`process_action` (END_COMMAND, END_MOVEMENT, ..., heroic-intervention steps,
CONSOLIDATE) are missing, and the replayer infers them
(`replayer.ts` inferUnrecordedCompletion). `test/fixtures/replay/` now holds the
2.1.0 re-recordings of the same games (default corpus); these copies are kept,
byte-identical to their old MANIFEST sha256, for the inference regression test
`test/replay-phase-completions.test.ts`. Not scanned by the batch tests.

Also here: `g25`–`g30` and `g32` (Space Marines / Space Wolves, the 7 milestone-1 bundles) as recorded by exporter
2.0.0 for milestone 1 (from 7d8b168 / 2b14ff3; the sha256 they had in
`replay-astartes/MANIFEST.json` at 6061877). `replay-astartes/` now holds their 2.1.0
re-recordings. Exported against these copies (resolved via `oracleBundleUrl`):
`godot-sw-stratagem-goldens.json.gz`, the SM / SW hook goldens
(`sm11e-hook-goldens.test.ts`, `sw11e-hook-goldens.test.ts`); the Rapid Ingress inference
oracle (`movement-rapid-ingress-oracle.test.ts`) runs on every 2.0.0 copy here.

And the 14 codex bundles `test/fixtures/replay/` committed before the whole corpus was
re-recorded with exporter 2.1.0 (2026-12-22, from a08ded1): `replay/` holds their 2.1.0
versions, these are the 2.0.0 recordings
(git_commit b6275de), byte-identical to the sha256 that `replay/MANIFEST.json` lists
under `legacy_2_0`. Godot goldens exported against them by snapshot / action index
resolve them through `oracleBundleUrl`.

