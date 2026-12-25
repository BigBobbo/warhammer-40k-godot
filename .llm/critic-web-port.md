# LLM critic → web / Node (Phase 7 port of collect + verify) — built

`40k/tools/llm_critic/critic.py` has six stages. `review`, `synthesize`, `report`, `value` and
`promote` only read and write run files (bundles.jsonl, reviews.jsonl, proposals.md, verify.json, the
case JSONs), so they stay as they are. `collect` and `verify` drive the live Godot game over the MCP
bridge. This note maps each Godot step to its web / Node equivalent. `critic.py --runner node` (the
default, `AI_LAB_RUNNER`) selects them; `--runner godot` keeps the Godot path unchanged.

Output contract: the same files, keys and paths as Godot, so every later stage and REPORT.md /
REPORT.html are produced unchanged.
- `<run>/bundles.jsonl`, `roster_s<seed>.json`, `terrain_s<seed>.json`, `mission_s<seed>.json`,
  `shots/<id>_{board,zoom}.png`.
- Saves and case JSONs under `<user-data>/llm_critic/<run>/`, the same USERDATA path critic.py
  already uses on Linux (`~/.local/share/godot/app_userdata/40k`).

## collect

| Godot (critic.py + .gd over the bridge) | Web / Node (`web/tools/ai-lab/critic-collect.ts`) |
|---|---|
| `PlanSimulator.start(cfg)`: seeded AI-vs-AI game, Competitive | The Node benchmark runner (`bench.ts playBenchGame`, the same engine and AI as the loops and the commander): `--bench-fixture` (a save or `bundle:` 11e kick-off) and `--bench-seed`, AI difficulty 3 (Competitive). PlanSimulator's army / zone / layout / mission config is not used: the start comes from the fixture, as in the commander's Node runner. |
| Poll `GameState` every `--poll` s; freeze `Engine.time_scale = 0` at a due point | `beforeStep(state, driver)` before every AI step. The game is stepped synchronously, so there is nothing to freeze. The due rule is unchanged: phase in `--phases`, at most `--per-phase` captures per (round, active, phase), at least `--stride` actions apart, at most `--max-captures` per game, deciding seat in `--seat`. |
| `capture.gd`: `AIPlayer.request_suggestion()` (pure preview) → main decision record → options (top 8 by score, score terms, `pos_in`), context (`unit_pos_in`), line of sight per enemy unit (`RulesEngine.unit_sight_line`), the AI's reasoning | `requestSuggestion` (`@w40k/ai` suggest.ts, the K card's port; it restores caches and RNG) → `_ai_decision_records` minus `_SIDE_RECORD_TYPES` → the same bundle fields and rounding; LoS from `unitSightLine` (engine `rules/visibility.ts`). |
| `SaveLoadManager._save_game_to_path` with the deciding seat HUMAN, the other AI, `plan_sim` false | `serializeGameState` (engine `state/serializer.ts`) on a copy with the same `game_config` edit, written as `<id>.w40ksave`. |
| The case JSON (`AISuggestionTestCases` format, verdict pending, signature) | The same JSON. `signature` / `_choice_id` are ported in the script (type + id fields + targets + the first main record's chosen key / pos / description). |
| `roster.gd`, `terrain.gd`, `mission.gd` once per game | The same strings and dicts from the state (`meta.stats`, `meta.weapons`, `board.terrain_features` px → in, `missionState` dispositions + `getPrimaryMissionForPlayer`). |
| `snapshot.gd` (board) | `plan-game.ts`'s `snapshot()` (the commander's port of snapshot.gd), shared. |
| `shot_prep.gd` (K-card overlay drawn for this decision, HUD hidden, camera on the board / zoomed on the actor) + `capture_screenshot` + crop, `shot_restore.gd` | After the game, the web game app renders each captured position. The capture is served as a generated `?scenario=critic_<id>` (its save as the fixture). Playwright loads it with `window.__game`. The board package's `suggestionOverlaySvg(state, decision)` (the K-card overlay port) for the captured decision goes into the board's overlay layer, and the board region is screenshotted (`board` = the whole board, `board_px_per_inch` from the region; `zoom` = a crop around the actor, its targets and the goal). This is the same server as the `w40k-game` MCP server (`web/tools/mcp/playwright-game.ts`) with an extra mount for the run's scenarios and saves. `--no-shots` skips it. |

## verify

| Godot | Node (`web/tools/ai-lab/critic-verify.ts`) |
|---|---|
| `tests/run_ai_test_cases.sh` reloads each flagged case's save in a fresh windowed game, asks the AI again, and writes `ai_case_results_current.json` `{ai_case_<id>: {same, now_description, now_options}}` | Each case save goes through `loadSave` into a fresh engine and AI context. `requestSuggestion` runs once more, and its signature is compared with the case's. The same `ai_case_results_current.json` is written under USERDATA, so critic.py's verify parses it unchanged. |

## Gaps (named, not hidden)

- **PlanSimulator configs** — closed (see "PlanSimulator start" below): `--army1/--army2/--zone/
  --layout/--mission/--disposition1/--disposition2/--layout-variant` build the same game on Node.
- **Screenshot look**: the web board, not Godot's renderer. The overlay is the board package's
  K-card port (rings, target lines, ghosts, goal), so its legend matches the review prompt. The
  `zoom` shot is a crop of the board shot, not a re-rendered close-up at a higher camera zoom.
- **Drift on reload**: as in Godot, in-phase state a save does not carry can change the reloaded
  suggestion. verify reports it the same way (Repro column).
- **In-game Load menu**: `report` copies flagged saves to `<user-data>/saves/llm_critic_<case>.w40ksave`
  as before. The web game opens them through its own load screen (file import), not Godot's Load menu.

## Built (0b887272e) and proven

Files: `web/tools/ai-lab/critic-collect.ts`, `critic-verify.ts`, `critic-case.ts` (the
AISuggestionTestCases port: signature / main records / top options), `board-snapshot.ts` (snapshot.gd,
moved out of plan-game.ts); `web/tools/mcp/critic-shots.ts`, `game-preview.ts` (the server shared with
the w40k-game MCP server); `critic.py --runner node|godot` + `--fixture`; tests in
`web/tools/test/critic.test.mjs` (signature; suggestion previews leave the game byte-identical; collect
+ verify files and keys).

Proof run (2026-12-24, no Godot):
`python3 critic.py all --seeds 4001 --fixture bundle:cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz
--max-round 2 --max-captures 8 --review-model sonnet --synth-model opus`, then `critic.py verify`.
- collect: 8 decisions in 2 s (rounds 1-2, both seats, movement + charge; shooting / fight points in this
  game had one option or no record and were skipped as capture.gd skips them); 16 web-game shots.
- review: 3 flawed, 3 questionable, 2 sound. synthesize: 5 grouped proposals + "flags I disagree with".
- verify: 3 of 6 flagged positions reproduce, 3 drift (the AI's in-phase memory, e.g. which units it
  already handled this phase, is not in a save; Godot's verify reports the same kind of drift).
- REPORT.md / REPORT.html: the same sections as Godot's (header counts + Load-menu note, proposals,
  per-decision table with Repro, flagged details; HTML cards with both shots, filters, verdict export).

## PlanSimulator start (follow-up)

`web/tools/ai-lab/plan-sim-start.ts` is PlanSimulator._bootstrap on Node. It builds the game with
`@w40k/board/setup` buildNewGame, the port of MainMenu._initialize_game_with_config:
initialize_default_state, the terrain layout, MissionManager.initialize_mission with the
dispositions, the armies from `40k/armies/<name>.json` (or `<user-data>/armies`, or a path), the
secondaries, and the faction stratagems. The game_config is PlanSimulator's (both seats AI,
plan_sim). Without --layout and with both dispositions set, it takes the official layout for that
pairing, picked by --layout-variant. A blank disposition is take_and_hold. critic-collect saves the
game as `<user-dir>/start_s<seed>.w40ksave` and plays it from Formations on the bench runner, seeded
as PlanSimulator._seed_everything does. critic.py passes Godot's flags and defaults when --fixture
is not given, so `critic.py all --seeds 7001` sets up the same game on both runners.
Not ported: the global GDScript `seed()` channel, which no Node code draws from.
Rules profile: the start is a NEW game, so it carries this build's rules fixes (`meta.rules_profile` =
`rulesProfileChange()`, the helper the web app's new games use, Y1 8fb077616). The Godot PlanSimulator plays
Godot-faithful rules; `buildPlanSimStart({ faithful: true })` gives that game (tools/test/supreme-commander-game
uses both: AI4-SUPREME fixed reaches round 2, faithful loops in Formations as R1-7 recorded).
