# Structural sharing / copy elimination: design (AI3, 2026-12-22)

Goal: remove most of the per-action copying (structuredClone, cloneValue, JSON round-trips,
spread copies) without changing anything observable. Every game must stay bit-identical:
- state hashes;
- `{op, path, value}` diff streams;
- Godot key order;
- the epoch contract.

Inputs:
- SIM's tree-5 attribution (claude/w40k-sim bfc6b731, perf/tree-5/attribution.md, tree f26edf4e);
- a grep of the per-action path;
- two prototypes measured on tree 5 (section 4).

**Bottom line**:
- The clone family is 12.6% (orks) / 11.6% (ironhands) of a full game; GC is 5.4–6.7%.
- A realistic, exact migration removes about 60% of the clone family and about a third of the GC.
- That is about **9–10% of a game, i.e. ~1.10× (orks) / ~1.09× (ironhands)**.
- Deferred log formatting (M5) adds 1–2%.
- Copy elimination alone cannot deliver the requested 2.4×. Where the rest has to come from is in section 6.

## 1. Inventory (per-action path, tree 5)

Counts: structuredClone 10.7k/game (orks) and 14.2k/game (ironhands), about 21–24 per action, ~8 top-level keys each. cloneValue (top-level calls) 5.9k and 7.2k per game. Allocation: 675 MB per orks game, 2.2 GB per ironhands game.

Grouped by *pattern* (the fix is per pattern, not per call site). CPU % = clone family self+children charged to the caller (orks / ironhands).

| # | pattern | main sites (owner) | CPU % (o / i) | count/game (o / i) |
|---|---|---|---|---|
| P1 | **Working copy**: deep-copy a subtree, mutate it, JSON-compare with a second deep copy, emit diffs of deep copies | missions/secondary/state.ts SmmWork (Y1) 1.09/0.23; missions/primary/state.ts clone (Y1) 0.31/0.17; codex/custodes/common.ts Scratch (Z4) 0.83/–; codex/common.ts inPlaceDiffs / inPlaceDiffsOn (Z1, all codex) 0.54/1.54; orks withApplied (Z1) 0.37/–; SM abilities-a/b/c-cards `use` (Z5) –/1.47; abilities/unit.ts clone (C1) | ≈3.3 / ≈3.6 | ≈1.6k / ≈1.3k |
| P2 | **Phase-locals by copy**: every get of a phase-local member is a deep copy, and every set copies again (then setValue copies a third time) | windows/state.ts setBase, windows/queue.ts clone, windows/events.ts detect, stratagems/offers.ts windowCtx (C1); movement/local.ts setMl, putMove, getMove, mlGet (Y3/AI2); shooting/locals.ts, shooting/phase.ts `get L` / dup (Y4); fight/runtime.ts FightRt ctor / flush / reload (Y6); command/local.ts setL (Y2); fight-sequencer clone (Y6) | ≈3.0 / ≈2.4 | ≈6.5k / ≈7.0k |
| P3 | **Applier copies**: setValue / addToArray deep-copy every value they store | core/diff.ts (C1) | 1.04 / 0.41 | 5.1k / 6.6k |
| P4 | **Work boards**: whole-board copies for a hypothetical computation | shooting/phase.ts unitsWorkBoard (Y4) 0.90/1.26; core/shared-snapshot.ts snapshotSharingStatic (C1) 0.51/1.03; data/loadout/view.ts stampSafeView (C1/Y4) 0.49/0.47; rules/coherency.ts enforceCoherency11e (C1) 0.39/0.22; movement/end.ts snapshotBoard (Y3) 0.24/0.20; rules/reactive-move.ts boardWithPositions 0.15/–; movement/moves.ts buildFinalOccupancy, stageMovePositions (Y3) | ≈2.7 / ≈3.2 | ≈2.0k / ≈2.5k |
| P5 | **AI boundary copies** | ai/driver/loop.ts submit (AI4) 0.40/0.20; ai/src/decide.ts (AI4) 0.28/0.37; ai/eval/shooting.ts captureShootingAlternatives, sanitizeShootAssignments (AI1) | ≈0.8 / ≈0.7 | ≈0.7k / ≈1.7k |
| P6 | **Read-API copies**: queries returning deep copies to read-only callers | missions/secondary/queries.ts getActiveMissions (Y1) 0.24; command/missions-port.ts get_active_missions (Y2) 0.12; data/stratagems/loader.ts clone (S) | ≈0.4 / ≈0.2 | ≈0.3k / ≈0.3k |
| P7 | **Log formatting** (allocation, not clone): gdFormat builds every debug line even when no sink keeps it | compat/format.ts callers everywhere | 1–2% CPU (allocation 1.4% o / 3.5% i) | — |

## 2. Invariants the design must keep (and how)

1. **State hash and key order.** Every mechanism below changes only *who* holds a value and *when* it is copied, never *what* is stored.
   - Key order is the insertion order of the stored object.
   - A shared (uncopied) object has the same keys in the same order as its copy.
   - A path-copied parent (M3) is rebuilt with `Object.keys` order and setOwn, as cloneValue does today.
2. **`{op, path, value}` diffs.** Producers keep emitting the same changes, with the same paths, at the same granularity.
   - M1/M2 only remove *internal* copies.
   - M3 removes the applier's copy, but only for values the producer marks as owned, and it guarantees the recorded change value is never mutated afterwards (point 3).
3. **Change-record immutability.** `Tx.batches` keeps every change: the dispatch result, network sync and replay recording all read it.
   - Today setValue's deep copy is what guarantees a later in-place write cannot alter an earlier recorded change.
   - Rule: a value is stored uncopied only if both of these hold:
     (a) the producer guarantees nobody else holds it, i.e. it was freshly built by the producer and is not kept afterwards;
     (b) the subtree it lands in is never written in place afterwards, i.e. every later write to it is a whole-key replacement by an applier.
   - (b) is enforced by a **test-mode deep freeze**: under `W40K_OWNED_FREEZE=1`, setValue deep-freezes owned values it stores. The full engine suite, the replay suites and both bench roots run in that mode as a gate. Any direct write into such a subtree throws at the writer. That's the same discipline as AI1's epoch audit.
4. **Epoch contract (AI1 d2a85c765).** Nothing changes for appliers: an owned set is still an applier write, so it bumps the epoch.
   - Lazy snapshots (M1) are taken *before* any applier batch that could touch their subtree. The snapshot owner checks the batch paths; see the prototype.
   - Work-board overlays (M4) are new untracked objects, so no epoch memo is ever filled from them.
5. **Godot-visible stamping (Y4's constraint).** Allocation queries lazily stamp loadouts into the work board, which Godot keeps off the live state. So unitsWorkBoard **cannot** be copy-on-write at board level.
   - M4 shares only the parts a stamp can never write: unit `meta.weapons`, `meta.stats`, `meta.keywords` and terrain.
   - The unit dicts themselves and their models stay deep-copied wherever a stamp or an allocation write can land. Today that is `_loadout_version`, `_loadout_checked`, `ranged_loadout`, `melee_loadout` (per AI1's audit) plus wounds/alive. This needs Y4's confirmation per field.

## 3. Mechanisms

### M1. Lazy "before" snapshots in working copies (pattern P1)
A working copy keeps the *entry* value only to diff against it at commit time. Keep a reference to the live subtree instead, and deep-copy it only if something could change it in place before the diff reads it.

That is the first applier batch touching the subtree (checked by path prefix), or a commit that rebases. Reads stay identical because the live subtree is not written in between: SMM-style working copies only commit through their own diffs, and in-place writers are found by the freeze test.

- Prototype on SmmWork: section 4, exact on both roots.
- Applies to: SmmWork, primary/state.ts, custodes Scratch, Orks withApplied, SM `use` working copies, abilities/unit.ts clone.
- Expected: removes one of the two or three deep copies per call (−40 to −55% of P1).

### M2. Read views for phase-locals (pattern P2)
Phase-local getters (mlGet / getMove / `get L` / FightRt load / windows base) deep-copy because callers mutate the result and then write it back. Split the API:
- `view(field)`: the live object, read-only (deep-frozen in test mode). It is used by the many read-only call sites, about half of the getMove / mlGet / windows-base calls by grep.
- `edit(field, fn)`: copies **once**, lets `fn` mutate the copy, and hands it to setValue as **owned** (M3). That is one copy instead of three (get copy + set copy + applier copy).
- Windows (the largest count, ~4k/game: setBase, queue clone, events detect, windowCtx) is C1's piece. Same split: the queue and event detection mostly read.
- Expected: −60 to −70% of P2.

### M3. Owned values in the appliers (pattern P3, and the second half of M1/M2)
core/diff.ts gets `owned(v)`: a one-use mark meaning "this object is fresh and the producer drops it". setValue and addToArray store a marked value without cloneValue.
- Unmarked values keep today's copy.
- The safety rule is invariant 3, with the freeze gate.
- Prototype: movement/local.ts putMove / setMl produce `owned(structuredClone(v))`; exact on both roots.
- Expected: about −50% of P3 once the P1/P2 producers mark their values, the bulk of setValue's 5–6k calls.

### M4. Work-board overlays (pattern P4)
Replace whole-board structuredClone with a shallow overlay: `{...board, units: {...units}}`, plus per-unit copies only for the units the computation writes. snapBoardUnengaged already does this.
- Shares everything that is never written (invariant 5).
- snapshotSharingStatic is already half of this; extend its static set.
- unitsWorkBoard needs Y4's field list (stamp targets) and keeps deep copies of those.
- enforceCoherency11e and snapshotBoard / boardWithPositions write only model positions, so they copy just the moved units' models.
- Expected: −50% of P4.

### M5. Deferred log formatting (pattern P7)
Loggers accept a message *thunk*, or a format string + args, and format only when a sink consumes the line.
- Exact: the text is the same function of the same arguments, formatted later.
- Precondition: the arguments are values, or are not mutated between the call and the sink. Primitives (the vast majority) are safe. Object arguments are formatted eagerly, as today.
- The debug-logging rule is kept: every line still exists and reaches every sink that wants it.
- Expected: 1–2% CPU in bench runs (no file sink); nothing when a file sink is on.

### M6. AI boundary copies (pattern P5)
- `submit` copies the action so the engine can't alias the AI's object, and `decide` copies for the records. Make the action owned (AI4 builds it fresh) and keep the copy only where the AI keeps a reference (decision records).
- captureShootingAlternatives / sanitize (AI1) can use read views.
- Expected: −50% of P5.

### Where a copy remains: cheaper copies (C1)
C1's core/structured-clone.ts `cloneStructured(v)` gives exactly structuredClone's result. It copies plain dicts, dense arrays and primitives in JS, and falls back to structuredClone for anything else. It's about 3× faster on window-entry-sized values. It is the layer under M1, M2 and M4 wherever a copy stays, and its result can be marked owned (M3) so the applier doesn't copy it again. C1 has applied it to the window layer and the SMM/MM working copies (local, next checkpoint).

### Not done (and why)
- **One global persistent (HAMT / immutable) state.** Every engine and codex module reads plain dicts directly, and many write in place inside the pipeline. That would be a full rewrite with a slower read path, and against the Godot-port structure.
- **Proxy-based copy-on-write.** Z1 measured lazy proxies slower on the codex hooks (they read every unit), and Proxies break structuredClone and the JSON paths.

## 4. Prototypes (tree 5 f26edf4e; bench-game --check, seeds 11-13)

| prototype | change | --check orks / ironhands | effect (orks, 3-game profiles, 2 runs each) |
|---|---|---|---|
| M1 on SmmWork (missions/secondary/state.ts) | `before` = secondaryState's read view; deep copy only when an applyState batch writes under `secondary_missions` (path-prefix check); commit only replaces top-level keys of the fresh view object | identical / identical | SMM structuredClone 43–50 → 17–25 ms per 3 games (−55%); SMM inclusive 91 → 66–72 ms (−24%) |
| M3 on movement locals (core/diff.ts `owned()` + local.ts putMove / setMl) | setValue stores the producer's fresh structuredClone instead of cloning it again | identical / identical | cloneValue under movement/local 2.7–4.2 → 0 ms per game (ironhands); all cloneValue 92–96 → 76–87 ms/game (run noise ±10%) |

Each prototype removes the copy it targets entirely or by half, as modelled. Per site the gains are small (0.1–0.6% of a game). The total comes only from migrating every site of each pattern (section 5). Neither prototype is committed; they live in my scratch tree.

## 5. Estimate

Removal fraction per pattern (by mechanism), times the tree-5 share:

| pattern | share o / i | removal | saved o / i |
|---|---|---|---|
| P1 working copies (M1 + M3) | 3.3 / 3.6 | 50% | 1.7 / 1.8 |
| P2 phase-locals (M2 + M3) | 3.0 / 2.4 | 65% | 2.0 / 1.6 |
| P3 appliers (M3) | 1.0 / 0.4 | 50% | 0.5 / 0.2 |
| P4 work boards (M4) | 2.7 / 3.2 | 50% | 1.4 / 1.6 |
| P5 AI boundary (M6) | 0.8 / 0.7 | 50% | 0.4 / 0.4 |
| P6 read APIs (M2) | 0.4 / 0.2 | 80% | 0.3 / 0.2 |
| clone family subtotal | 11.2 / 10.5 | | **6.3 / 5.8** |
| GC (5.4 / 6.7; clones are ~25–40% of allocation bytes once geometry is allocation-free) | | ~35% | **1.9 / 2.3** |
| M5 log formatting | | | **1.0 / 2.0** |
| **total** | | | **≈9–10% of a game: ≈1.10× orks, ≈1.11× ironhands** |

So the 2.4× target cannot come from copying. process is 50–56% of a game and AI thinking 25–34%. After this work, the next big buckets are:
- geometry per-call allocation (AI1 is on allocation-free kernels; modelDistancePxState and closestEdgePointPx alone are 14% of ironhands allocation);
- the engagement scans (erModels / erSet);
- the codex per-query helpers (SM `has` / modelOc / terrorTroopsSource);
- availableActions (14–16% of ironhands).

## 6. Migration plan (by owner, each step independently gated)

Gates for every step:
- `bench-game --check` on both roots, seeds 11-13, on the current SIM tree;
- engine, ai and sim suites;
- AI1's parity-games, final hashes identical;
- for M3/M2 steps, the same suites again under `W40K_OWNED_FREEZE=1` (no TypeError from a frozen write);
- AI1's epoch audit at 0 unseen writes.

1. **C1 (core):**
   - `owned()` + test-mode freeze in core/diff.ts (M3);
   - windows layer read views + edit-once (M2: setBase, queue clone, events detect, offers windowCtx);
   - snapshotSharingStatic / stampSafeView overlays (M4, with Y4);
   - logger thunks (M5, engine logger interface + compat/format call sites stay unchanged).
   This step first, since the others mark values owned.
2. **Y1 (missions):** SmmWork lazy `before` (prototype ready) and primary/state.ts the same; getActiveMissions read view (P6).
3. **Y3 / AI2 (movement):** local.ts view/edit + owned (prototype for put/set); buildFinalOccupancy / stageMovePositions / snapshotBoard overlays (M4).
4. **Y4 (shooting):** shooting locals and `get L` view/edit; unitsWorkBoard field-level overlay with Y4's stamp-field list (invariant 5).
5. **Y6 (fight):** FightRt load/flush/reload, edit-once; fight-sequencer clone.
6. **Y2 (command):** setL; missions-port read view.
7. **Z1 / Z4 / Z5 (codex):** inPlaceDiffs / Scratch / withApplied / SM `use` working copies get lazy `before` (M1). Z1's inPlaceDiffs: only the `before` side; the working side must stay eager (Z1's measurement).
8. **AI4 / AI1 (AI):** submit / decide ownership (M6); shooting alternatives as read views.

Order by payoff: C1 (M3 + windows) → Y1 → Y3/AI2 → Y4 → codex → Y6 → AI → Y2. Expected after steps 1–4: about 6% of a game.
