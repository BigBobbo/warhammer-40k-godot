# replay-extra

Batch bundles that `test/fixtures/replay/` keeps manifest-only (see its
`MANIFEST.json`, same sha256) but that another oracle needs:
`godot-movement-fight-goldens.json.gz` (session R) was exported against
g02 and g06. They are kept here so the coverage meter and the batch replay
tests (which scan `replay/`) are unchanged. Restored byte-identical from
866b301.
