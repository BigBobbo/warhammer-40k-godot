# smm-json-equal.patch (Y1): SmmWork snapshot by reference + jsonEqual

Base: `missions/secondary/state.ts` as on claude/w40k-c1-cleanup (C1's DumpSnapshot of JSON
strings, f72428aea; identical in SIM tree 7 = 37487c97). It needs `src/missions/json-equal.ts`
(on claude/w40k-y1-missions-scoring) and C1's `ownedFreezeEnabled` / `owned` / `cloneForState`.
Apply with `git apply .llm/patches/smm-json-equal.patch` once C1's state.ts is in the tree.

What changes: the SMM working-copy snapshot holds references to the dump's values instead of
their JSON strings, and diffs() compares with jsonEqual (JSON.stringify equality without the
strings). Sound because only SmmWork writes `secondary_missions`, and only by `set` at the
dump / `.<key>` / `.<key>.<player>`, which replaces values and never writes inside them; the
containers above those levels are shallow-copied into the snapshot; after a commit it holds the
values the commit stored. Under W40K_OWNED_FREEZE=1 every comparison is also made with the old
JSON strings, and any disagreement throws.

Evidence (SIM tree 7 + the patch + Y1 f3d0ed66d's test fixes):
- bench-game --check vs tree-7/perf7-*.json, seeds 11,12,13: identical, both roots (orig and new, 2 passes each).
- engine suite under W40K_OWNED_FREEZE=1: 3657/3658; the one failure, sw11e-hook-goldens, fails on unmodified tree 7 as well. No "jsonEqual disagrees" throw.
- test/json-equal.test.ts: edge cases + 4000 seeded random pairs vs JSON.stringify.
- CPU profiles, 6 games per root, single core (this host is ~3x slower than SIM's):
  - orks: SMM snapshot+compare 15.2 -> 4.3 ms/game; all SmmWork 23.6 -> 11.3 ms/game (0.75% -> 0.35%).
  - ironhands: snapshot+compare 7.1 -> 4.0 ms/game; all SmmWork 13.9 -> 10.8 ms/game.
  - s/game wall-clock deltas are below this host's noise.

Not done: MmWork (missions/primary/state.ts) has the same JSON-by-key snapshot (about 0.18% in
orks). A reference snapshot there needs care: check_all_objectives writes
mission_manager.objective_control_state.<id>, below the key level.
