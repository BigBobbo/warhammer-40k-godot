# replay-movement

Byte-identical copies of R1's exporter 2.1.0 bundles `g71_cvo_disruption_vs_reconnaissance_2_4071`
and `g72_ovc_priority_assets_vs_priority_assets_1_4072` (claude/w40k-r1-recordings ebd89b2f,
`replay-extra/`), used by `test/movement-disembark-move.test.ts` (tactical disembark, then the
unit's move). Kept apart from `replay-extra/` so the corpus scans there are unchanged until R1's
bundles land; once they do, point the test at `replay-extra/` and delete this directory.
