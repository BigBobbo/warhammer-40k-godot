# replay-legacy-2.0

The codex-free batch bundles as recorded by `export_replay_bundle.gd` **2.0.0**
(before `records_phase_completions`): actions that completed their phase inside
`process_action` (END_COMMAND, END_MOVEMENT, ..., heroic-intervention steps,
CONSOLIDATE) are missing, and the replayer infers them
(`replayer.ts` inferUnrecordedCompletion). `test/fixtures/replay/` now holds the
2.1.0 re-recordings of the same games (default corpus); these copies are kept,
byte-identical to their old MANIFEST sha256, for the inference regression test
`test/replay-phase-completions.test.ts`. Not scanned by the batch tests.

Also `g30_wvw_disruption_vs_disruption_2_4030.json.gz` (Space Wolves, 2.0.0, byte-identical to its
pre-2.1.0 replay-astartes copy): its 2.1.0 re-recording is manifest-only, and
`test/movement-rapid-ingress-oracle.test.ts` needs its per-coordinate Rapid Ingress placement.
