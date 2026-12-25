# Phase 5 and Phase 7 exit-criteria audit (AI1, 2026-12-24)

Audited tree: train head `claude/epic-bell-3vao45` = **f7e3ec3f3** ("checkpoint (Y6 + Y1 + Y2 merges)",
newer than cp14 cbadb556f). Clean worktree, `npm install` + `npm run build` (check-dist PASS).
Every e2e listed under "Run" was executed for this audit on that tree (not taken from older notes);
screenshot paths are relative to `web/test-results/` of that run.

Criteria come from `.llm/web-migration-plan.md`:
- §4 Phase 5 — **Exit:** every feature in §1's "Player features" list has an e2e scenario passing
  on a phone and a desktop viewport, with screenshots; plus "Merge with the calc board; do not build
  a second one".
- §4 Phase 7 — scenarios → engine tests and UI scenarios → Playwright; AI lab / loops on the Node
  runner; MCP → Playwright + `window.__game`; docs rewritten.

Owners: from the branch / commit tags and `.llm/phase5-feature-matrix.md` (Z3b's matrix, 2026-12-22,
"Gaps by owner"; partly stale: it predates `web/apps/game`).

## Verdict

| Phase | Verdict |
|---|---|
| **5** | **Not met.** The core loop is there and well tested (vs AI, hot-seat with handoff, online by code, shooting / charge / deploy, the HUD panels), on desktop and phone; the new fight e2e is red (attack assignment never prompts). But 4 of the 15 §1 features are missing (AI vs AI watch, tutorial, replays in the game, AI plan tools), 6 are partial (missions' secondary mode, army picker, save/load, AI suggestion, threat/forecast overlays, settings), several are e2e'd on desktop only, and the calc still has its own board. Two e2e suites are red on the train head: ui-kit (regression since cp14) and the new fight e2e. |
| **7** | **Partly met.** Scenarios → engine tests and `window.__game` + Playwright driver: done and green. AI lab / loops on Node: done on AI3's branch, **not in the train**. Docs: **not rewritten** (CLAUDE.md still the Godot gate; TESTING_METHODOLOGY / SESSION_PLAYBOOK / plan-authoring playbook untouched since 2026-12-11). |

## Run (all on f7e3ec3f3, from `web/`)

| Command | Viewports | Result | Screenshots |
|---|---|---|---|
| `node apps/game/e2e/run.ts` | desktop + iPhone 13 | **37/37 PASS** (113 s) | `game/` (e.g. `phone-1-joined.png`, `phone-2-game-over.png`) |
| `node apps/game/e2e/shooting.ts` | desktop 1440 + Pixel 7 | **170/170 PASS** (1788 s) | `game-shooting/<device>/<scenario>/` |
| `node apps/game/e2e/custodes.ts` | desktop + iPhone 13 | **22/22 PASS** (33 s) | `game-custodes/` |
| `node apps/game/e2e/reroll-reload.ts` | desktop + iPhone 13 | **12/12 PASS** (14 s) | `game/reroll-*` |
| `node apps/game/e2e/fight.ts` (new in f7e3ec3f3: Y6 ca826f25f, b46aaf692) | desktop + iPhone 13 | **FAIL: 137 PASS, 92 FAIL, 1 BLOCKED** (882 s). All 92 fails are one stall, 46 per device: `no progress … available ASSIGN_ATTACKS_UI/<unit>, CANCEL_FIGHTER_SELECTION; open [{kind: "attack_assignment", responses: []}]`, prompt null: the fighter's attack-assignment step never reaches a prompt in the HUD, so every fight play-on (core fight, Counter-Offensive, Epic Challenge, HIT 'EM HARDER, MOW 'EM DOWN, …) stops there; the stratagem offer / use / effect steps before it pass | `game-fight/<device>/`, report `game-fight/report.md` (e.g. `desktop/05-core-stuck.png`) |
| `node apps/game/e2e/rolloff.ts` | desktop only | **6/6 PASS** (13 s) | `game/rolloff-*` |
| `npm run test:e2e -w @w40k/board` | desktop 1000×860 + phone 390×844 | **PASS** (exit 0, 1078 PASS lines, 248 s) | `board/` (`-phone` suffix) |
| `npm run test:e2e:all -w @w40k/ui-kit` | desktop 1440×900 + phone 390×844 | **FAIL before any test**: `scripts/make-demo-states.ts` throws `ork11e_dread_power: prefix step failed`. Same script **passes on cp14** (my branch eae54d9da, 34 scenarios written) → regression from the Y6 + Y1 + Y2 merges in f7e3ec3f3 | — |
| `npm run test:e2e -w @w40k/game-test` | desktop + Pixel 7 | **10/10 PASS** (5 scenarios × 2) | `game-test/<viewport>/` |
| `npm run test:e2e -w @w40k/whatif` | desktop + phone | **PASS** | `whatif/` |
| `npm run test:e2e:ai -w @w40k/whatif` | desktop | **PASS** (114 s, no stops) | `whatif/` |
| `npm run test:e2e:calc:fast` | desktop (+ some phone contexts) | **962 checks ok, 0 failed** (491 s; needs `cd server && npm ci` first) | `screenshots/` |
| `node packages/game-test/scripts/run-all.ts` | in-process | 956 Godot scenarios: **684 pass** (323 complete engine runs, 39 whole), 9 fail, 0 blocked, 191 unsupported, 72 decision-cut; 441/441 agree with the engine pins | report `.llm/scenario-runner-report.md` format |
| `node --test packages/engine/test/scenarios-engine.test.ts packages/engine/test/scenarios-engine-y6.test.ts` | — | **717/717 PASS** | — |

## Phase 5: per criterion

Status: **met** = implemented in the game app and e2e'd on desktop AND phone with screenshots;
**partly** = implemented but incomplete, or tested on one viewport / outside the game app;
**not met** = missing in the web game.

| # | §1 feature / Phase 5 item | Status | Evidence | Gap → likely owner |
|---|---|---|---|---|
| 1 | Play vs AI | **met** | `apps/game/src/ui/play.ts`, `ai-seat.ts`, `ai-worker.ts` (AI4's driver in a Web Worker). `run.ts` "vs AI" steps (desktop), `custodes.ts` vs AI full round desktop + iPhone 13 | `run.ts`'s vs AI block is desktop only (covered on phone by custodes.ts) |
| 2 | Hotseat with handoff | **met** | `play.ts` pass-the-device cover; `run.ts` hot-seat / handoff / resume / surrender (desktop); `fight.ts`, `shooting.ts` play hot-seat on desktop + phone | handoff cover itself only asserted on desktop → Y1 |
| 3 | AI vs AI watch | **not met** | new-game modes are `hotseat`, `vs_ai`, `host` only (`apps/game/src/ui/app.ts:137`) | add a watch mode (both seats AI, speed / pause) → Y1 (app shell) + AI4 (driver) |
| 4 | Online by game code | **met** | `src/core/online.ts`, `lobby.ts`, `#join=` invite; `run.ts` host desktop + iPhone 13 guest (timer, disconnect dialog, reconnect, surrender, no desync); `shooting.ts --online` desktop + Pixel 7 | "Continue in single-player" after disconnect not ported (README) → Y1 |
| 5 | 11e missions (15 maps, Force Disposition, fixed / drawn secondaries, 11e terrain) | **partly** | new-game form has dispositions, layouts, deployment (`app.ts:138-164`, `packages/board/src/setup.ts`); engine supports fixed secondaries (`engine/src/missions/init.ts`) | **no fixed / drawn secondary choice in the form** (always tactical); no e2e that walks the mission / map choices → Y5 (fixed-mission picker, matrix) + Y1 (form) |
| 6 | Army picker (local, generated, cloud) | **partly** | `apps/game/src/ui/data.ts` globs `40k/armies/*.json` | **local only**: no generated lists, no cloud / builder link → Y1 |
| 7 | Save / load, local and cloud | **partly** | rooms auto-saved to localStorage, Resume list (`lobby.ts`), "Save game state" in the disconnect dialog; `run.ts` reload-resume. `packages/board/src/storage.ts` (download / IndexedDB / quicksave, board e2e D + P) is **not used by the game app** | save slots / load .w40ksave / cloud saves in the game → Y1 + Z2 (board storage) |
| 8 | Replays | **not met (in the game)** | only the board demo's replay viewer (`?action=N`, board e2e) | replay list + viewer in the game app → Y1 (+ R1 bundles) |
| 9 | Tutorial (7 lessons as data) | **not met** | nothing in `web/` (only a settings toggle name in `ui-kit/src/settings.ts`) | → Y1 (shell) + Y5 (lesson panels) |
| 10 | AI suggestion (K) with breakdown and Accept | **partly** | implemented in the board (`packages/board/src/suggest.ts`, `ai-breakdown.ts`, `interact.ts`; board e2e, desktop only) but **not wired in the game**: `apps/game/src/ui/mount.ts` creates `BoardUI` without `aiData` | pass `aiData` in the game mount + game e2e on both viewports → Y1 / AI4 |
| 11 | Plan editor, browser and simulator | **met (built before the deferral; no further work, user 2026-12-24)** | AI1's port (Plan Editor, AI Plans browser, Battle Simulator with Watch game k recordings and Play again live) merged in the wave-10 train (epic-bell a7d4ea926); e2e plans 22, plan-editor 30, plan-simulator 27 on desktop + iPhone 13. User decision 2026-12-24 (Phase 5 row 11): no new plan-tool work for now, bug fixes only | none (deferred by user) |
| 12 | Mathhammer | **partly** | the calc (`apps/calc`, e2e) has it; ui-kit adapter `ui-kit/src/mathhammer.ts` (gaps in `MATHHAMMER_GAPS`) mounted only in the ui-kit demo, not in the game | mount in the game HUD → Y5 |
| 13 | Threat overlay, LoS lines, hover forecast, measuring tape | **partly** | board: tape (T/Y), held-L LoS, vision map (Shift+L), range rings (`interact.ts`, `vision-map.ts`, `layers.ts`); board e2e desktop only for these keys | **no threat overlay, no hover forecast** in board / game (forecast lives in the calc only); phone (touch) path untested → Z2 (+ C1 one-board) |
| 14 | Settings | **partly** | game settings: name, turn timer, hand-off cover, relay, debug (`app.ts:250-267`); `run.ts` settings persist (desktop). ui-kit's full SettingsMenu port (`ui-kit/src/settings.ts`, e2e D + P) not used by the game | mount the full settings panel → Y5 / Y1 |
| P5.1 | Board client (tokens, terrain, objectives, zones, camera, pinch / drag) | **met** | `packages/board` (SVG renderer per the 2026-12-21 decision), board e2e D + P | camera pinch / pan gestures untested on touch → Z2 |
| P5.2 | Phase controllers (deploy, move, shoot, charge, fight) | **partly** | `board/src/flows.ts`, `interact.ts`, `move-preview.ts`, `attack-dialog.ts`; ui-kit `shooting.ts`, `prompt.ts`, `forms.ts`. Game e2e: shooting 170/170 (D + Pixel 7), custodes deploy→charge→fight 22/22 (D + iPhone 13), reroll 12/12; **fight.ts 92 FAIL** (D + iPhone 13): the attack-assignment step has no prompt in the game HUD | fight attack-assignment prompt in the game → Y6 (fight e2e author) + Y5 (ui-kit prompt); scout drag, deployment rotate / undo (matrix) → Z2 |
| P5.3 | Panels (unit card, datasheet, logs, stratagems, secondaries, army strip, phase bar, wound allocation, reactive prompts) | **partly** | ui-kit components mounted via `mountHud` (`apps/game/src/ui/mount.ts`); allocation overlay covered by `shooting.ts` | ui-kit's own panel e2e (D + P) is **red on the train head** (make-demo-states regression); log notes / filters / step replay open (matrix) → Y5 |
| P5.4 | Menus (new game, save/load, replays, settings, AI suggestion, threat, tape, tutorial) | **partly** | see rows 5-14 | as above |
| P5.5 | Hotseat handoff; AI vs AI watch | **partly** | handoff met; watch missing | row 3 |
| P5 | "Merge with the calc board; do not build a second one" | **partly** | the game and the what-if use `@w40k/board`; **`apps/calc` does not depend on `@w40k/board`** and still renders with its own `src/boardview.mjs` (~7.5k lines); `.llm/one-board-plan.md` steps S3-S6 open | one-board S3-S6 → C1 + Z2 |

Phone + desktop coverage, in short: **both** for online, hot-seat phases (shooting / fight / reroll),
vs AI (custodes), the board, ui-kit panels (when green), the scenario driver, the what-if;
**desktop only** for `run.ts`'s vs AI / settings / hand-off-cover blocks, `rolloff.ts`, and the board
tool keys (tape / LoS / K).

## Phase 7: per criterion

| Item | Status | Evidence | Gap → likely owner |
|---|---|---|---|
| Scenarios → engine tests (701 dispatch / 1,185 expect_state / 535 expect_action_result steps) | **met** (engine side) | `engine/test/scenarios-engine.test.ts` (+ `-y6`): converted Godot scenarios with every non-pass pinned in `test/fixtures/scenarios/expected.json`, **717/717 pass**; browser runner `game-test/scripts/run-all.ts`: 956 scenarios, 684 pass, 441/441 agree with the engine pins | 9 fails + 191 unsupported + 72 decision-cut listed with owners in the runner report (mostly "UI only before any engine assert" → Z2 / Y1 + Playwright locators). The plan says Vitest; the repo uses `node:test` (decision-equivalent) |
| UI scenarios → Playwright tests | **partly** | `game-test` ports 5 windowed scenarios (deployment, movement, shooting with saves, charge, fight) → `npm run test:e2e -w @w40k/game-test` **10/10** (desktop + Pixel 7); the game app e2e above cover far more player paths | the remaining windowed / UI-step scenarios (the "unsupported: UI only" rows) have no Playwright twin → Z2 / Y1 / Y5 per row |
| AI lab / loops on the Node runner (ai_fix_loop.sh, ai_improve_loop.sh, tools/ai_lab, LLM commander / critic) | **partly — not in the train** | done on **claude/w40k-ai3-movement** (260a54cf4 "Phase 7: the AI lab, the AI loops and the LLM commander play on the Node runner (Godot behind a flag)", d7ab72220, f8116a031) — **none are ancestors of f7e3ec3f3**. On the train, `ai_fix_loop.sh` / `ai_improve_loop.sh` still boot Godot (`cleanup_godot`, hard-coded macOS PROJECT_DIR) | merge AI3's Phase 7 ai-lab commits → AI3 / coordinator |
| MCP → Playwright MCP + `window.__game` | **met (API + driver), partly (MCP)** | `@w40k/game-test` `installGameTestApi` (`src/api.ts`), `GameDriver` + `verify()` + `runScenario()` (`src/playwright.ts`); installed in the game app (`apps/game/src/ui/test-host.ts`, `VITE_W40K_TEST_HOOK=1`); command map `.llm/mcp-to-playwright.md` | no Playwright **MCP server** configured for agents (no `.mcp.json` entry); agents still drive Playwright through scripts → whoever owns Phase 7 tooling (Y2 / coordinator) |
| Docs rewritten (CLAUDE.md gate = tests + Playwright + screenshot; SESSION_PLAYBOOK, TESTING_METHODOLOGY, plan-authoring playbook) | **not met** | `CLAUDE.md` (last edit 2e25f5055, 2026-12-22) still makes the Godot windowed scenario + MCP bridge the feature gate, with only a "web-app-only changes" exception; `40k/tests/TESTING_METHODOLOGY.md`, `SESSION_PLAYBOOK.md`, `.llm/plan-authoring-playbook.md` last changed 2026-12-11 (938be4cf7), 0 mentions of Playwright / `__game` | rewrite after Phase 8's decision point → coordinator (docs owner) |

## Red on the train head (found by this audit)

- `node apps/game/e2e/fight.ts` (Y6's new player-side FIGHT e2e, merged in f7e3ec3f3): 92 of 230
  steps fail on both devices at the same point: an open `attack_assignment` decision with
  `ASSIGN_ATTACKS_UI` available but no prompt rendered (`prompt null`). Either the prompt component
  it expects (ui-kit) is on another branch, or the game's HUD does not route that decision kind →
  Y6 with Y5.

- `npm run test:e2e:all -w @w40k/ui-kit` fails at set-up: `packages/ui-kit/scripts/make-demo-states.ts:166`
  `ork11e_dread_power: prefix step failed`. Passes at cp14 (eae54d9da). Introduced by the
  f7e3ec3f3 batch (Y6 + Y1 + Y2 merges); the demo state comes from the Ork scenario
  `ork11e_dread_power`'s engine prefix → Y5 (ui-kit owner) to bisect with Y6 / Y1 / Y2.
