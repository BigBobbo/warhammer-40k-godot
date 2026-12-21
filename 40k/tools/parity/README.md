# Parity tools (Godot side of the web-migration oracles)

Tools that export Godot behaviour as fixtures the TypeScript engine in
`web/packages/engine` is checked against (see `.llm/web-migration-plan.md` §3).
Pure tooling: nothing here changes game behaviour.

## `export_replay_bundle.gd`: replay bundles (spike c)

Plays one seeded AI-vs-AI game headless and writes a `w40k-replay-bundle` JSON.
The game is set up and driven by the existing `AIBenchmarkRunner` autoload
(fixture load, seeding, both seats AI). This script only observes
`PhaseManager.phase_action_taken` / `phase_changed` and writes the bundle.

```bash
export PATH="$HOME/bin:$PATH"   # godot shim (xvfb + gl_compatibility)
cd 40k
godot --headless --path . -s tools/parity/export_replay_bundle.gd -- \
  --ai-benchmark --bench-fixture=asym_2000_predeploy --bench-seed=1001 \
  --bench-11e --bench-time-scale=3 --bench-max-seconds=100000 \
  --parity-out=/abs/path/bundle.json
# optional: --parity-snapshot-every=25  --parity-stop-round=N (stop when round N+1 begins)
#           --parity-max-actions=N  --parity-max-seconds=1200
```

All `--bench-*` flags are passed straight to `AIBenchmarkRunner` (same meaning
as in `tests/run_ai_benchmark.sh`). Default output:
`user://parity/replay_bundle_<fixture>_<seed>.json`.

### Bundle format (version 1)

| key | content |
|---|---|
| `format`, `version` | `"w40k-replay-bundle"`, `1` |
| `status`, `note` | `completed` (game ended), `stopped` (stop round / max actions), `timeout` |
| `godot_version`, `git_commit` | build that played the game (`-dirty` if `40k/` had local changes) |
| `seed` | bench seed and RNG mode (see "RNG" below) |
| `fixture`, `bench_args`, `armies`, `mission` | what was played |
| `stats` | action count, per-type counts, snapshot indices, timings |
| `hash_spec` | the exact canonical serialization and hash algorithm, in words |
| `float_format_goldens` | `[lossless text, Godot JSON text]` for ~530 edge-case doubles (ties, powers of 10, float32 values) |
| `state_type_report` | every non-plain-JSON value in the state and actions, by generalized path |
| `initial_snapshot`, `initial_state_hash` | `GameState.create_snapshot(false)` when the first phase is entered, before any action |
| `actions[]` | `{index, action, has_payload_rng_seed, battle_round, phase, active_player, rng_test_counter_before/after, state_hash_after}` |
| `phase_events[]` | `{after_action_index, phase, battle_round, active_player, state_hash, rng_test_counter}` for every phase change |
| `snapshots` | `{"<index>": full gameplay snapshot after that action}`: every 25th action and the last one |
| `final_snapshot`, `final_state_hash` | state when the export stopped (after the end-of-game diffs) |

- `action` is the dict the phase emitted with `action_taken`. The heavy keys
  that ActionLogger also strips (`_replay_diffs`, `_ai_thinking_*`,
  `_ai_decision_records`) are removed. Other `_ai_*` / `_log_text` metadata stays.
- `state_hash_after` is **Godot's own `NetworkManager.compute_state_hash()`**, read
  live right after the action's diffs are applied (before any phase transition
  the action triggers). It covers `units`, `players`, `factions`, and `meta`
  without `created_at`/`game_id`/`version`. It does not cover `board` or the
  manager dumps (`mission_manager`, `stratagem_manager`, `secondary_missions`, ...).
- Snapshots are `GameState.create_snapshot(false)`, which includes the manager
  dumps, run through `NetworkManager._sanitize_for_json`. This is the form the
  hash sees: Vector2 becomes `{x,y}` and PackedVector2Array becomes `[{x,y}]`.
- **Lossless floats.** The file is not written with `JSON.stringify`. In Godot
  4.4.1, `JSON::_stringify` passes `full_precision` only to a top-level float;
  the recursive calls drop it, so nested doubles get 14–15 significant digits.
  The exporter's own writer prints floats with 17 significant digits and always
  includes a `.`, so int and float stay distinct in the text. Dictionary keys
  are sorted as strings.

### Hash algorithm (mirrored in `web/packages/engine/src/state/`)

1. view = `{units, players, factions, meta − [created_at, game_id, version]}`
2. `_sanitize_for_json` (Vector2/Vector3/Color/PackedVector2Array → dicts)
3. `_canonicalize_numbers`: a finite, integral float with |v| < 2^53 becomes an int
4. `JSON.stringify(view)` with the defaults: no whitespace; keys sorted by
   `StringLikeVariantOrder` (strings by UTF-32 code point; int keys before
   string keys); int → decimal; float → `"0.0"` if 0, otherwise
   `String::num(v, max(1, 14 − floor(log10|v|)))`. That is C `printf("%.Nlf")`
   (exact expansion, ties to even), then trailing zeros stripped down to one
   digit after the point. Strings go through `json_escape`, which only escapes
   `\\ \b \f \n \r \t \v \"`.
5. `String.hash()`: djb2 over UTF-32 code points, uint32.

### Measured (fixture `asym_2000_predeploy`, Custodes vs Orks, seed 1001, `--bench-11e`)

- Full game, 5 battle rounds, deployment included: **876 actions**, 36 snapshots,
  64 phase events. P1 (Custodes) 89 VP.
- Bundle: **6.40 MB** raw, **622 KB** with `gzip -9`. Snapshots are 6.1 MB of
  that (~170 KB each), the action stream is 0.49 MB.
- Export time: **6 min 4 s** wall on 4 vCPU with nothing else running (game
  345 s, scene setup ~15 s, write 3.7 s). Two exports running in parallel took 8 min each.
- Action types (42): STAGE_MODEL_MOVE 268, SKIP_CHARGE 91, CONFIRM_UNIT_MOVE 87,
  BEGIN_NORMAL_MOVE 74, REMAIN_STATIONARY 30, SHOOT 29, BEGIN_ADVANCE 27,
  PILE_IN 25, DEPLOY_UNIT 22, DECLINE_END_TURN_REDEPLOY 17, ASSIGN_ATTACKS 14,
  CONFIRM_AND_RESOLVE_ATTACKS 14, RESET_UNIT_MOVE 14, ROLL_DICE 14,
  SELECT_FIGHTER 14, DECLINE_COMMAND_REROLL 13, CHARGE_ROLL 10, CONSOLIDATE 10,
  DECLARE_CHARGE 10, END_SCORING 10, USE_COMMAND_REROLL 10, SKIP_UNIT 9,
  APPLY_CHARGE_MOVE 7, COMPLETE_UNIT_CHARGE 7, END_FIGHT 6, PLACE_IN_RESERVES 6,
  PLACE_REINFORCEMENT 6, PERFORM_SECONDARY_ACTION 5, END_CHARGE 4,
  REPLACE_SECONDARY_MISSION 4, USE_COUNTER_OFFENSIVE 3, BATTLE_SHOCK_TEST 2,
  DECLINE_EPIC_CHALLENGE 2, END_MOVEMENT 2, USE_RAPID_INGRESS 2, USE_STRATAGEM 2,
  CALL_WAAAGH 1, CONFIRM_FIRST_TURN 1, DECLINE_ABILITY_REROLL 1,
  ROLL_OFF_FIRST_TURN 1, USE_GRENADE_STRATAGEM 1, USE_UNLEASH_THE_LIONS 1.
- **Determinism:** three exports of seed 1001 (two in parallel under load, one
  alone) gave identical actions, per-action hashes, RNG counters and final
  hash. A run at `--bench-time-scale=1` matched the time-scale-3 runs action
  for action over its 369 actions (stopped after round 2). The only fields that
  differ between runs are wall-clock timestamps outside the hashed view:
  `action.timestamp` and `stratagem_manager.usage_history[].timestamp`.

### RNG: payloads do NOT carry `rng_seed` in benchmark games

`AIBenchmarkRunner` calls `RulesEngine.set_test_seed(seed)`. In that mode
`RulesEngine.rng_for_action` takes the `test_mode_seed` path and never writes
`payload.rng_seed`. Every `RNGService` (action or not) is seeded
`hash([test_mode_seed, ++_test_seed_counter])` from one global counter. In the
measured game, 0 of 876 actions carried `payload.rng_seed`. The counter
reached 183: 114 actions consumed seeds, and 47 seeds were consumed during
phase transitions (non-action `make_rng` sites). The bundle records
`rng_test_counter_before/after` per action and the counter at each phase
event, so a replayer can rebuild the seeds. A bench game without a test seed
would record `payload.rng_seed`, but the ~85 `make_rng` call sites would then
use `randomize()` and lose determinism.

### The committed web fixture

`web/packages/engine/test/fixtures/replay-bundle-asym-1001.json.gz` is the full
bundle from the command above, untrimmed, compressed with `gzip -9 -n`
(622 KB). `web/packages/engine/test/replay-bundle.test.ts` recomputes the
hashes of the initial snapshot, all 36 sampled snapshots and the final
snapshot. It also checks the float goldens. Run it with
`cd web/packages/engine && npm test`.

### Non-JSON values in the state (inputs for the engine state schema)

- `Vector2`: `board.objectives[].position`, `board.terrain[]/terrain_features[].position|size`,
  and in actions: `model_positions[]`, `movements.<model>`, `_ai_assignment.objective_pos`.
- `PackedVector2Array`: `board.terrain[]/terrain_features[].polygon`.
- **float32 precision**: every model position in every snapshot (6,970 values)
  is exactly float32-representable. Positions pass through `Vector2` (`real_t`
  = float), so a JS engine must `Math.fround` them wherever Godot stores via
  Vector2, or the hashes drift.
- **int vs float**: many stats are floats with integral values (`meta.stats.*`,
  `meta.points`, `models[].wounds/current_wounds/base_mm/rotation`,
  `players.*.cp/vp`, `factions.*.edition/points/schema`, ...). The hash
  canonicalizes integral floats to ints, so this does not affect the hash. It
  does matter for a schema and for any other hash that skips step 3, such as
  `ActionLogger.replay_hash` and `state_hash`.
- **int dictionary keys**: `mission_manager.vp_timeline` (outside the hashed
  view). They print as strings in JSON, but Godot sorts int keys before string
  keys numerically, so a view that included them would need the key types.
- No `Color`, `NodePath`, `StringName` or `Vector2i` values showed up. The
  type report walks the initial snapshot, the final snapshot and all actions,
  not every intermediate snapshot.
- Wall-clock values in state: `stratagem_manager.usage_history[].timestamp`, and
  `action.timestamp` in actions.

## `export_attack_goldens_11e.gd`: 11e attack goldens (oracle O6, decision D1)

Replaces the 10e-only `40k/tests/fixtures/attack_goldens.json` as the
attack-resolution gate (`.llm/web-migration-plan.md` §10.1). Drives Godot's real
11e resolution at `GameConstants.edition = 11`: `RulesEngine.resolve_shoot`
(04.03 gathering → hit/wound → `_apply_saves_via_allocation_11e`: 05.03–05.04
allocation groups, 24.10 devastating wounds, FNP, `CasualtyPreference`) and
`RulesEngine.resolve_melee_attacks` (same 11e allocation path).

```bash
export PATH="$HOME/bin:$PATH"
godot --headless --path 40k -s tools/parity/export_attack_goldens_11e.gd -- \
  --require-clean --out=/abs/path/godot-attack-goldens-11e.json
gzip -9 -n -c /abs/path/godot-attack-goldens-11e.json \
  > web/packages/engine/test/fixtures/godot-attack-goldens-11e.json.gz
```

`--require-clean` refuses to run when `40k/` has local changes (D5). Run time
~15 s. Untracked `*.gd.uid` files that `godot --import` writes next to the
parity scripts count as changes; exclude them locally
(`echo '40k/tools/parity/*.gd.uid' >> .git/info/exclude`) rather than committing them.

### Sections

| section | cases | what |
|---|---|---|
| `matrix` | 126 | the 21 configs of `attack_goldens.json` (14 ranged + 7 melee, same boards) × seeds 11/22/33 × 2 allocation contexts |
| `abilities` | 315 | 100 extra configs × 3 seeds (character targets × 2 contexts): Anti-X, Blast, Rapid Fire, Melta (near/far), Heavy (stationary / moved ≤3" / >3"), cover (stratagem flag, terrain area, Stealth), Ignores Cover (weapon / effect), plunging fire, hit/wound/save re-rolls, twin-linked, FNP (plain, vs devastating, psychic-only), invulnerable saves (unit, model, effect), −1 D, half damage, +D, variable A/D, ±1 hit/wound, AP improve, Conversion, Precision, Hazardous, Indirect Fire, Pistol, multi-weapon batches, S vs T bands |
| `iss041b` | 24 checks, 12 cases | the 11e checks of `tests/test_iss041b_resolution_11e.gd` with inputs, outputs and pass/fail (the 25th check pins edition 10 and is excluded) |

The abilities run on a richer base than the matrix (ranged A4 per model with no
`attacks_override` = 12 dice; melee A5 = 10 dice) so edge rolls occur. Each
ability config names a `baseline`; `effect_report` says whether its dice+diffs
differ from the baseline on at least one seed, and whether that was expected.
17 configs are expected to change nothing (out of half range, keyword mismatch,
…). Three of those document **Godot behaviour copied as-is** (D6): at edition
11 the attack path does not read `effect_reroll_saves`, `effect_plus_damage`, or
(ranged) `effect_crit_hit_on`.

### Per case

`input {board, action}` (deep copy before the call) · `seed` (mode **direct**:
`RNGService.new(seed)` = `rng.seed = seed`; web: `new GodotRng(BigInt(seed))` =
`SeedSource.newRng(seed)`) · `rng.calls`: every draw in order
(`["roll_d6", n, [v…]]`, `["randi_range", a, b, v]`, …; this corpus only uses
`roll_d6`) · `rng.final_state` (int64 string) · `rng.log_complete` ·
`output {success, dice, diffs, log_text}` · `board_delta` (`resolve_*` mutates
the board it is given: `[path, before, after]`) · `summary` (hits, wounds, saves,
damage, models slain, allocation events, final wounds; derived, for reading).

Draws are captured by `attack_golden_rng.gd`, an `RNGService` subclass that logs
each call. Completeness is proven in Godot: replaying `calls` on a fresh
`RandomNumberGenerator` must end in the same PCG state (`log_complete`), and the
global test-seed counter must not move during a case (`counter_violations`).

### Global context pinned (recorded under `context`)

- `TerrainManager.terrain_features` is **cleared**: at startup it holds the 44
  pieces of the default layout, which would sit under the test boards and decide
  cover/LoS. One case (`ranged.cover_terrain_area*`) installs its own area and
  records it in `context_overrides.terrain_features`.
- Allocation context: `ai_defender` (`AIPlayer.enabled`, both seats AI, as in
  AI-vs-AI bundles → `CasualtyPreference.compute_preferred_targets`) or
  `human_default` (no AI, `auto_allocate_wounds = false` → engine default order).
  With identical models both give the same result; with a CHARACTER model they differ.
- `RulesEngine.clear_los_memo()` before each case; `test_mode_seed` must be −1.

### Measured (commit `b17a14c`)

441 resolution cases + 12 iss041b cases, 8,715 recorded d6 draws; 2.6 MB raw,
**71 KB** gzipped. **Determinism:** two exports gave the same sha256
(`839111f4…36b4`). The TS side (`web/packages/engine/test/attack-goldens-11e.test.ts`)
checks the format, replays every draw with `GodotRng` (values and final state),
checks that every `rolls_raw` block is one recorded call, and redoes the iss041b
seed searches. The attack logic itself is checked against `output` once it is
ported (Phase 2).

## Codex-free fixtures (decision D4 / plan §10.5)

Phase 2 ports core rules only, but every bench army is a codex army, so a codex
bundle stops at the first codex hook. The `codexfree_*` fixtures keep the same
datasheets and switch every codex hook off, giving Phase 2 a full-game oracle.

```bash
python3 40k/tools/parity/make_codex_free_fixture.py          # (re)build
python3 40k/tools/parity/make_codex_free_fixture.py --check  # committed files reproducible?
```

| fixture (`40k/tools/parity/fixtures/`) | source | P1 vs P2 |
|---|---|---|
| `codexfree_asym_2000_predeploy` | `tests/saves/asym_2000_predeploy` | Custodes vs Orks |
| `codexfree_asym_orks_custodes_2000_predeploy` | `fixtures/asym_orks_custodes_2000_predeploy` | Orks vs Custodes |
| `codexfree_mirror_custodes_2000_predeploy` | `tests/saves/mirror_custodes_2000_predeploy` | Custodes vs Custodes |
| `codexfree_mirror_orks_2000_predeploy` | `tests/saves/mirror_orks_2000_predeploy` | Orks vs Orks |

**How codex code attaches, and what the tool changes** (survey of `scripts/codex/**`,
FactionAbilityManager, StratagemManager, UnitAbilityManager, RulesEngine call sites):

| gate | used by | change |
|---|---|---|
| `factions[p].name` → `FactionStratagemLoader.get_faction_code` (exact, case-insensitive) | faction + detachment stratagems | `"<name> (codex-free)"`: unknown → 0 faction stratagems (a known name with no detachment would load ALL its detachments' stratagems) |
| `factions[p].detachment(s)` + saved `faction_ability_manager.player_detachment` | Ork / Custodes detachment rules, legacy FAM detachment code | `""`, `detachments` removed, FAM state reset |
| ability names in `meta.abilities` (Waaagh! also needs `type: "Faction"`) | Waaagh!, Martial Ka'tah, Da Boss, Aquila Commander, all Ork / Custodes datasheet abilities, UnitAbilityManager table | keep only `type: "Core"` (Deep Strike, Leader, TRANSPORT, Deadly Demise) |
| `meta.enhancements` (Custodes: by name only) | enhancements | `[]` |
| faction name / ADEPTUS ASTARTES / SPACE WOLVES keywords | SM / SW modules | already off |
| flags set by the above | everything else | none remain |

Unit keywords (ORKS, ADEPTUS CUSTODES), stats, weapons, wargear, points, leader
attachments, formations, board and roll-off are unchanged (the tool checks this
unit by unit). The faction name keeps "Orks"/"Custodes" for AIDecisionMaker's
substring-keyed faction aggression. `stratagem_manager.player_faction_stratagems`
is emptied (StratagemManager rebuilds it from `factions` on load anyway).

**Batch rows.** `batch-matrix.json` has 4 extra rows `cf_<twin id>` with
`codex_free: true` and `codex_twin`: one per pairing, same seed, map and
dispositions as the codex game they mirror (g01, g08, g06, g02). This session
did not generate the bundle batch.

### `check_codex_free.py`: proof that no codex hook fired

```bash
python3 40k/tools/parity/check_codex_free.py <bundle.json[.gz]> <godot stdout log> [--json=report.json] [--expect-codex]
```

It flags codex-only action types (CALL_WAAAGH, USE_UNLEASH_THE_LIONS, ORK11E_*, …),
non-core stratagem ids (core ids are read from StratagemManager.gd) in payloads and
in `usage_history`. In every snapshot it flags loaded faction stratagems,
non-default `faction_ability_manager` state, codex-prefixed flags, non-Core
abilities, enhancements and detachments. In the log, it flags codex module and
call-site lines from the fixture load on (Main's boot loads two default codex
armies before AIBenchmarkRunner loads the fixture). Eligibility scans that find
nothing ("Plant the Waaagh! Banner — 0 eligible units") and lazy script loads are
counted under `gate_evaluations`, not as hits.

**Measured (2026-12-21, `run_batch.sh --only=cf_… --jobs=4`):**

| row | status | actions | hits (actions / snapshots / log) | faction stratagems loaded | gate evaluations |
|---|---|---|---|---|---|
| cf_g01 (Cus vs Ork) | completed, 5 rounds, 350 s | 859 | 0 / 0 / 0 (38 snapshots) | 0, 0 | 63 banner scans, 2 script loads |
| cf_g08 (Ork vs Cus) | completed, 376 s | 845 | 0 / 0 / 0 (37) | 0, 0 | 52, 2 |
| cf_g06 (Cus vs Cus) | completed, 265 s | 837 | 0 / 0 / 0 (37) | 0, 0 | 69, 2 |
| cf_g02 (Ork vs Ork) | completed, 504 s | 951 | 0 / 0 / 0 (41) | 0, 0 | 66, 2 |
| control: g01 codex fixture, stopped after round 2 | stopped | 487 | 2 / 2,960 / 326 | 3, 3 | — |

**Limit:** codex functions that apply a modifier silently, with no print and no
state, cannot be seen in the log or the bundle. For those the proof is the gate
data: every snapshot has no non-Core ability, no enhancement, no detachment and
an unknown faction name, and those are the only inputs those hooks read.

## AI speed baseline: `run_ai_speed.sh`, `profile_ai_speed.gd`, `ai_speed_report.py`

Method, numbers and the JS estimate are in `.llm/ai-speed-baseline.md`.
`run_ai_speed.sh <out> <tag> <fixture> <seed> [--bench-time-scale=1000 ...]`
plays one full game under GNU `time -v`, one game at a time (it takes a `flock`),
and writes `<tag>.prof.json/.time/.meta/.log`. `ai_speed_report.py <out> --prefix=<tag prefix>`
prints the table and medians, and `--profile=<tag>` parses a `GODOT_PRE="-d --profiling"` run.
`--bench-time-scale=1000` is the fastest faithful pacing: a full seed-1001 game gave the same
action digest and final state hash at 3 and at 1000.
