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

