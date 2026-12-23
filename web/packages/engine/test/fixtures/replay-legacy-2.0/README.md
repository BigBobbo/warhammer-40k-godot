# replay-legacy-2.0

Batch bundles as recorded by `export_replay_bundle.gd` **2.0.0** (before
`records_phase_completions`): actions that completed their phase inside
`process_action` (END_COMMAND, END_MOVEMENT, ..., heroic-intervention steps,
CONSOLIDATE, Rapid Ingress set-ups) are missing, and the replayer infers them
(`replayer.ts` inferUnrecordedCompletion). The whole corpus was re-recorded with
exporter 2.1.0 on 2026-12-22 (from a08ded1); the default corpora (`replay/`,
`replay-astartes/`) hold the 2.1.0 versions. These copies are byte-identical to
the 2.0.0 sha256 their manifests listed. Not scanned by the batch tests.

| files | 2.0.0 source | kept for |
|---|---|---|
| `cf_g01`, `cf_g02`, `cf_g06`, `cf_g08` | 90691d7 | the inference regression twin test `replay-phase-completions.test.ts`; Godot goldens exported against them (secondary-deck, stratagem-offer, primary-rule) |
| the 14 codex games committed in `replay/` (g03, g04, g09, g11–g16, g18–g21, g24) | b6275de (`replay/MANIFEST.json` `legacy_2_0`) | Godot goldens addressing their snapshots / actions by index (windows, targeting, movement-fight, …) |
| `g25`–`g30`, `g32` (Space Marines / Space Wolves, milestone 1) | 7d8b168 / 2b14ff3 (blobs of 6061877) | SM / SW hook goldens, `godot-sw-stratagem-goldens.json.gz` |


Also `g27` and `g29` (Space Marines), restored from 6061877 (sha256 as in that
`replay-astartes/MANIFEST.json`: 617db7f3… / 8c93d947…): `godot-sm11e-hook-goldens.json.gz`
was exported against the 2.0.0 recordings of g25-g30 / g32 (snapshot indices; `sm11e-hook-goldens.test.ts`
and `sw11e-hook-goldens.test.ts` read them via `oracleBundleUrl`). g32's 2.1.0 re-recording
holds the same states at the golden's snapshots; its 2.0.0 copy is kept here as well (see the table).

Tests resolve these through `oracleBundleUrl` (`test/support/bundle-path.ts`),
which prefers this directory. `movement-rapid-ingress-oracle.test.ts` runs on every
2.0.0 copy here: it checks the inference of UNRECORDED Rapid Ingress set-ups, which
2.1.0 bundles record (PLACE_RAPID_INGRESS_REINFORCEMENT, phase_completing).
