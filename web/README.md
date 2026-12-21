# web/ — Godot-to-web migration workspace

Plan: [`.llm/web-migration-plan.md`](../.llm/web-migration-plan.md). This folder is Phase 0: test builds ("spikes") that decide the approach. The live web app is still in `server/`.

Requirements: Node ≥ 22.18 (runs `.ts` directly via type stripping — use erasable TypeScript only: no `enum`, no parameter properties, no `namespace`; import with explicit `.ts` extensions).

```bash
cd web && npm test        # every workspace's tests
```

| Path | What | Status |
|---|---|---|
| `packages/engine/src/rng/` | `GodotRng`: bit-exact port of Godot 4.4 `RandomNumberGenerator` (PCG32: `seed`, `randi`, `randi_range`, `randf`, `randf_range`) and `godotHash` (Godot `hash()` for int/float/bool/String/Array) | Spike (b): **pass** — 47/47 parity checks against Godot output |
| `packages/engine/src/rng/seeds.ts` | `SeedSource`: Godot's seed factories (`rng_for_action`, `make_rng`), incl. the test-mode shared counter that benchmark games use (plan §2.3 rule 3, transition decision) | Reproduces the recorded first-turn roll-off of a real Godot game |
| `packages/engine/src/state/` | Canonical state serialization + hash matching Godot | Spike (c): **pass** — 38/38 Godot state hashes recomputed |
| `packages/engine/src/state/schema.ts`, `serializer.ts`, `migrations.ts` | Game-state types (Godot shape: px, int enums, float32 Vector2) and `.w40ksave` load/save as Godot's load path (gzip+base64, migrations 1.0.0→1.3.0, SAVE-18 repairs, Godot's own number parsing) | Phase 1: 828/828 fixtures load with Godot's state hash; 37 edge cases match; Godot loads TS saves (`test/save-parity.test.ts`, oracle `40k/tools/parity/export_save_goldens.gd`) |
| `packages/engine/src/core/` | Action pipeline (Phase 1 item 1.3/1.8): Godot's `{op,path,value}` diff applier with its quirks + exact undo (`diff.ts`), validate → process → apply → action_taken → completion cascade (`pipeline.ts`), phase machine and turn order as functions over an injected `PhaseRegistry` (`phase-machine.ts`, `turn-order.ts`), events as result fields | `test/diff-goldens.test.ts`: 3155 Godot diffs of a full game reproduce all 940 step hashes, undo returns to the start, 38 edge cases match Godot's applier (oracles `40k/tools/parity/export_diff_goldens.gd`, `export_diff_semantics.gd`); `test/core-pipeline.test.ts` |
| `packages/engine/src/replay/` | Replayer: steps replay bundles (v1; provisional v2) and diff goldens through the registry, stops at the first unported/diverging step with `{index, action type, phase, reason}`. CLI: `npm run replay -w @w40k/engine -- [--mode=engine\|recorded] FILE...` | engine mode stops at action 0 (no phase ported yet); recorded mode replays all 876 actions / 64 phase changes of a Godot game hash-exact through the real core (`test/replay.test.ts`) |
| `spikes/pixi-board/` | PixiJS vs SVG board performance (`npm run bench`, results in `bench-results.md`) | Spike (a): **SVG chosen** (60 fps on all emulated profiles); PixiJS unmeasured on a real GPU |

## Regenerating the Godot reference values

```bash
export PATH="$HOME/bin:$PATH"
godot --headless --path 40k --script res://tools/parity/export_rng_goldens.gd -- "$PWD/web/packages/engine/test/fixtures/godot-rng-goldens.json"
```

Godot's `JSON.stringify(..., full_precision=true)` prints 15 significant digits. That identifies float32 values (what `randf` returns) exactly, but not every double.
