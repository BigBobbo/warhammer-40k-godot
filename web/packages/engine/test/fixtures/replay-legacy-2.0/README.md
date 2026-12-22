# replay-legacy-2.0

The codex-free batch bundles as recorded by `export_replay_bundle.gd` **2.0.0**
(before `records_phase_completions`): actions that completed their phase inside
`process_action` (END_COMMAND, END_MOVEMENT, ..., heroic-intervention steps,
CONSOLIDATE) are missing, and the replayer infers them
(`replayer.ts` inferUnrecordedCompletion). `test/fixtures/replay/` now holds the
2.1.0 re-recordings of the same games (default corpus); these copies are kept,
byte-identical to their old MANIFEST sha256, for the inference regression test
`test/replay-phase-completions.test.ts`. Not scanned by the batch tests.

Also the 7 Space Marines / Space Wolves bundles of the first astartes milestone
(g25-g30, g32: the blobs of commit 606187789, before R1 4ec8e8ee re-recorded
them with 2.1.0 and left g30 manifest-only). The SM / SW hook, stratagem and
window goldens were exported against these (snapshot keys / action indices);
they read them through `oracleBundleUrl` (test/support/bundle-path.ts).

Also here: `g25`, `g26`, `g28`, `g30` (Space Marines / Space Wolves) as recorded by exporter
2.0.0 for milestone 1 (from 7d8b168 / 2b14ff3; the sha256 they had in
`replay-astartes/MANIFEST.json` at 6061877). `replay-astartes/` now holds their 2.1.0
re-recordings; `godot-sw-stratagem-goldens.json.gz` was exported against these copies
(`sw11e-stratagem-goldens.test.ts`, via `oracleBundleUrl`).


Also `g27` and `g29` (Space Marines), restored from 6061877 (sha256 as in that
`replay-astartes/MANIFEST.json`: 617db7f3… / 8c93d947…): `godot-sm11e-hook-goldens.json.gz`
was exported against the 2.0.0 recordings of g25-g30 / g32 (snapshot indices; `sm11e-hook-goldens.test.ts`
and `sw11e-hook-goldens.test.ts` read them via `oracleBundleUrl`). g32's 2.1.0 re-recording
holds the same states at the golden's snapshots, so it is not kept here.
