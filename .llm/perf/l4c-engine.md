# L4c engine side (AI4 for Y3): movement stage / confirm

**For Y3: apply `l4c-engine-y3-cfe46b41-cp4.patch`.** Base: claude/w40k-y3-movement cfe46b41 merged with epic-bell cp4 7195771ae. cp4 brings AI1's stable-terrain geometry, which the patch needs.
- Hunks: the same changes as below, minus local.ts (Y3 already has the C1 swaps).
- The validate wrapper (afterDeferredDisembark) is kept. A copied state is untracked, so the memo converts per call there, exactly as before.
- `bench-game --check` against baselines saved on that unpatched base (seeds 11-13): identical on both roots, normal and `W40K_OWNED_FREEZE=1`. The memo tests pass (6/6).
- The tree-7 variant below is what SIM measured.

Patch: `l4c-engine-tree7.patch`. Base: perf tree 7 (37487c97) plus Y1 5d058a3d1, which is SIM's "tree 7 + L2". Build it with claude/w40k-sim `perf/perf-tree-7.sh`, then `git merge 5d058a3d1`; for the oc.ts conflict, take Y1's side.
Apply from the repo root: `git apply .llm/perf/l4c-engine-tree7.patch`. It touches only engine files, plus two engine tests (one extended, one new).
It does not apply to claude/w40k-ai4-driver itself: that branch lacks the tree-7 perf heads (AI1's stable-terrain geometry, Y3's terrainFeaturesMemo call sites).

## Changes (all exact)

1. **rules/wall-overlap.ts terrainFeaturesMemo**
   - Old key: (tracked state, epoch, raw array). New key: (pipeline state, raw array + its piece objects, terrainVersion).
   - It now also applies inside the pipeline. New export `core/epoch.ts isPipelineState`: tracked at any depth.
   - Why the old memo never hit in validate / process: `isTrackedState` is false inside the pipeline, and outside it every STAGE is a new epoch.
   - Why exact: terrainVersion moves with every applier write under `board` or the root, inside the pipeline too. The terrain is never written directly: grep shows only new-game / load, which build a new array, and the shared LoS table in rules/visibility.ts relies on the same fact. A piece replaced in place is caught by the piece-identity check.
2. **The memo's array is registered as stable geometry terrain** (`registerStableTerrain`, as rules/visibility.ts does).
   - prepPieces / buildAreaGroupMap / pointInPiecePx reuse one px conversion and its prepared polygons.
   - This freezes the array; nothing writes it, as freeze mode and `--check` confirm.
3. **phases/movement/geometry.ts pure-terrain memo.** Covers movementTerrainPenalty (ground) and verticalClimbCost.
   - Kept per stable terrain array (new `geometry/terrain.ts isStableTerrain`), keyed by the px end points (-0 kept apart) and the keywords as JSON.
   - STAGE_MODEL_MOVE validate and process compute the same path. Process is now mostly hits.
   - Logging is unchanged: the "Terrain penalty" line is still emitted by movementTerrainPenaltyMp.
4. **phases/movement/local.ts copies use C1's helpers.**
   - Working copies (mlGet / getMove): `cloneStructured`.
   - Stored values (setMl / putMove): `owned(cloneForState(v))`. That is one copy instead of structuredClone plus the applier's cloneValue; the stored state is identical.

## Gates (tree 7 + L2 + patch)

- `bench-game --check` against `tree-7/perf7-*.json` (seeds 11-13): OK on both roots, normal and `W40K_OWNED_FREEZE=1`, after every step.
- Engine tests matching movement / segment / charge / terrain / wall: 173/173.
- Full engine suite: 3661 pass, 1 fail. The failure is `sw11e-hook-goldens.test.ts`, which also fails on the unpatched base (f4e799623), so it is not from this patch. On claude/w40k-ai4-driver it passes (the oracleBundleUrl fix).
- Freeze mode (`W40K_OWNED_FREEZE=1`) `--check`: OK on both roots on the final patch.
- New tests:
  - `wall-overlap-memo.test.ts`: writes outside board keep the memo; board writes, replaced pieces and writes inside the pipeline drop it.
  - `movement-terrain-memo.test.ts`: the memo gives the same answers as per-call computation over a grid, sees terrain writes, and keeps -0 apart from 0.

## Share (8-game cpu profiles, seeds 11-18, warm-up 1; inclusive under ai tryStageAndConfirm)

| root | before | after | change |
|---|---|---|---|
| orks-vs-custodes | 724 ms (7.7%) | 487 ms (5.4%) | -33% |
| ironhands-vs-wolves | 1530 ms (6.8%) | 1087 ms (5.0%) | -29% |

Whole profile: about -3% on both roots. That is within single-run noise; SIM should A/B it with 3x200.

## Left in L4c (not exact-cheap, or not movement)

- **processConfirmUnitMove → postMovePrompts → tryEnemyEndedMoveWindow → openStratagemWindows:** about 7% of the remainder. This is C1's window offers (L3).
- **validateDestination:** positionOverlapsOtherModels, engagement and enemy-base path checks. A per-move prepared context for other models' bases needs a write-free proof inside the pipeline. Left for Y3.
- **AI driver:** structuredClone of each submitted action, under 1%.
