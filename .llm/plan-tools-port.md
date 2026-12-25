# Plan tools port: Plan Editor, AI Plans browser, Battle Simulator (design note, AI1, 2026-12-24)

Audit row 11 (`.llm/phase5-7-exit-audit.md`): "Plan editor, browser and simulator: not met". The
user's direction is a straight transfer of the Godot feature. Orks first (Da Free-Grab Grip, PR #902).
Sources: `40k/docs/PLAN_FORMAT.md` (813 lines, format + every screen), `40k/docs/AI_PLANS_GUIDE.md`
(player view), `.llm/plan-authoring-playbook.md` (entry points, engine facts).

## 1. What Godot has (the screens to transfer)

| # | Godot screen / piece | Source | What it does |
|---|---|---|---|
| G1 | Main menu: **Plan Editor** button + its own **army** and **zone** pickers | `MainMenu.gd` (`_setup_plan_editor_controls`, `_on_plan_editor_button_pressed`) | starts a solo session: `meta.game_config.plan_editor = true`, P1 = the chosen army, no opponent |
| G2 | The editor session (Main + banner) | `Main.gd:10907-11xxx` (`PlanEditorBanner`: title, subtitle, **Save as Plan**, **Exit**), `PhaseManager.is_plan_editor_session` | normal FORMATIONS declarations (attach, embark, reserves), roll-off auto-resolved, normal DEPLOYMENT; the session is **held open** at the end of deployment; a placed unit cannot be picked up again |
| G3 | **INTENTS** panel + board badges | `IntentPainter.gd` (449), `IntentOverlay.gd` | pick a unit, pick one of five verbs (HOLD_OBJECTIVE: click the objective to bind; PUSH_CENTER; SCREEN; HUNT_CHARACTERS; RESERVE_UNTIL round N); writes `meta.plan_earmarks`; non-fading badges on the tokens |
| G4 | **Save as Plan** dialog | `Main.gd` `_on_plan_editor_save_pressed` → `PlanRecorder.record_and_save` (467) | name / author / description; validates with `PlanValidator` and stays open with the error instead of saving a broken plan; writes `user://ai_plans/<name>.json` |
| G5 | Setup: per-AI-seat **AI Plan** picker | `MainMenu.gd:629-` (PM-7a) | lists plans for that seat's army + zone (near misses listed with the reason), "None (no plan)" |
| G6 | **AI Plans** screen (browser) | `dialogs/PlanBrowserDialog.gd` (304) | table: name, army, zone, layout, status (valid / invalid / notes: coherency, impossible attachment), source (shipped / user); detail pane; rename / delete (confirm) user plans; shipped are read-only |
| G7 | **Battle Simulator** (config overlay + results) | `autoloads/PlanSimulator.gd` (605), `PlanSimulatorUI.gd` (578) | two armies, plan per side (or none), zone, layout, mission, games N, seed base; runs N seeded AI-vs-AI games one after another (on screen), per-game rows (winner, VP, rounds, plan adherence), summary (wins, mean margin P1−P2, sd, stalls / timeouts), time estimate after game 1, Cancel keeps partial results, summary JSON to `user://plan_sim_results/` |

## 2. Data format (unchanged: `wh40k_ai_plan` v1)

The format stays byte-compatible, so a plan written in either app works in both and the shipped files
are reused as-is:
- `keys`: army file, faction, deployment zone id, optional `terrain_layout_id`, mission;
- `deployment`: `order`, `placements` (per unit, model positions in **inches**, player-1 frame;
  seat 2 mirrors `[44 − x, 60 − y]`), `reserves` (type + arrival round), `embarkations`,
  `attachments`;
- `earmarks`: the five verbs, with `target` for HOLD_OBJECTIVE and `round` for RESERVE_UNTIL;
- `profile_fragment`; `name`, `author`, `description`.

Storage in the web game:
- **Shipped:** `40k/data/ai_plans/*.json` (3 Ork plans), already bundled in
  `web/packages/ai/src/data/generated/ai-data.json` → `plans`.
- **User:** one KV store (the app's existing `KvRoomStore` style, IndexedDB / localStorage),
  key = file name. Plus **Import / Export JSON**, which replaces "copy the file into user://"; shipping a
  plan stays "commit the JSON into `40k/data/ai_plans/`".

## 3. What the TS AI already reads (consumer side: done)

`web/packages/ai/src/plans/`:
- `match.ts`: PlanManager listing, identity, ranking, auto-match; `userPlans` before `plans`, as Godot;
- `consume.ts`: `setPlayerPlan` / suppress / resolve, deployment order and placements (seat-2 mirror),
  formations, reserves retrofit, earmarks, profile fragment;
- `validate.ts`: PlanValidator.

Memory: `config.playerPlans`, `planAutoMatchAttempted`, `planLoggedOnce`, `planReleasedEarmarks`.

These are already exercised by the AI parity suites. **Missing**: the producer and tooling side, i.e.
the PlanRecorder, the intent painter, the browser, the per-seat picker and the simulator.

## 4. Web layout

Everything lives in the game app (`web/apps/game`, same build, same `@w40k/board` + `@w40k/ui-kit`
HUD; no second board).

| Web piece | Where | Built from |
|---|---|---|
| W1 `recordPlan(state, info, terrain)` = PlanRecorder.build_plan (+ default name, order from phase_log, anchors) | `packages/ai/src/plans/record.ts` (pure) | port of `PlanRecorder.gd`, golden-tested (§5) |
| W2 Plan store (shipped + user, import / export) and `listPlans` over it | `apps/game/src/core/plans.ts` | `match.listPlans` with `userPlans` from the store |
| W3 Main-menu entries: **Plan Editor** (army + zone pickers), **AI Plans**, **Battle Simulator** | `apps/game/src/ui/app.ts` (new screens) | G1, G6, G7 |
| W4 Editor session = a new-game mode `plan_editor`: one human seat, `game_config.plan_editor = true` (the engine already holds DEPLOYMENT open: `core/phase-machine.ts:143` `phase_completion_held`, `queries.ts:46`), roll-off auto-resolved, no opponent | `apps/game/src/ui/play.ts` + `core/online.ts` local room | G2; the formations / deployment flows are the board's existing ones |
| W5 Editor banner (Save as Plan, Exit) + Save dialog (name / author / description, `validate.ts` errors inline) | ui-kit form in the game HUD | G2, G4 |
| W6 **INTENTS** panel (unit list, 5 verbs, HOLD binds by tapping an objective) + badges | game HUD panel + a `@w40k/board` layer (badge text per unit) | G3; writes `meta.plan_earmarks` through a local editor-only state write, as Godot's painter does (the painter is not an engine action in Godot either) |
| W7 Per-AI-seat **AI Plan** picker in New game (vs AI; and both seats in the simulator) | `app.ts` setup form | G5; the AI seat worker calls `setPlayerPlan` (or suppresses plans for "None") |
| W8 **AI Plans** browser: table, detail, status notes (validate.ts + coverage), rename / delete (confirm) user plans, import / export | `apps/game/src/ui/plans-browser.ts` | G6 |
| W9 **Battle Simulator**: configure (armies, plans, zone, layout, mission, games, seed base), run N AI-vs-AI games, per-game rows + summary (wins, mean margin P1−P2, sd, adherence, stalls / timeouts), Cancel keeps partial results, download summary JSON | `apps/game/src/ui/simulator.ts` over `@w40k/sim` (Web Worker pool; the AI-vs-AI full-game runner is the one the what-if and bench already use) | G7. One deliberate difference: games run headless in workers (seconds, not minutes) instead of on screen; a "Watch game k" button replays its seed in the normal board (AI vs AI) once replays / watch mode land |

PlanSimulator's "reset list between games" does not port: each web game is a fresh engine state and
a fresh AI memory, so nothing leaks between games. The simulator's determinism check replaces it
(same seeds → identical summary at W=1 and W=4).

## 5. Tests and the gate

- **Unit:**
  - **`record.ts` against Godot.** A new exporter `40k/tools/parity/export_plan_recorder_goldens.gd`
    runs `PlanRecorder.build_plan` on the deployed fixture states, including the Grip's
    `hammer_anvil` deployment, and the TS port must produce the same JSON.
  - **Round trip.** A recorded plan, given back to the AI's `consume.ts`, reproduces the placements
    within the format's 0.5" tolerance.
  - **Store / browser models.** List, filter by army / zone with reasons, rename / delete, read-only
    shipped plans, import validation.
  - **Simulator summary maths.** Wins, mean, sd, adherence; determinism at W=1 vs W=4.
- **Game e2e** (desktop + iPhone 13, screenshots in `web/test-results/game-plans/`): menu → Plan
  Editor (Orks, hammer_anvil) → formations → deploy all → INTENTS (HOLD on `obj_home_1` by tapping the
  objective, PUSH_CENTER) → Save → AI Plans lists it with status → New game vs AI with that plan on
  the AI seat → the AI deploys from it (placements on the board) → Battle Simulator 2 games
  Grip-vs-none → results table.
- `window.__game` (game-test API) hooks for the e2e; no engine changes expected.

## 6. Order of work (each step its own commit + gate)

1. W1 recorder + golden exporter; W2 store.
2. W8 browser + W7 per-seat picker (a shipped Ork plan driving an AI seat is the first visible win).
3. W4–W6 editor (sandbox, banner, save, INTENTS).
4. W9 simulator.

## 7. Decisions (coordinator, 2026-12-24) and documented deviations

- Plan screens and components live in `web/apps/game/src/plans/`. Y1 reviews the shell hooks (menu,
  setup per-seat picker), Z2 the badge layer (a `@w40k/board` layer API, not a fork), Y5 the dialogs;
  ui-kit primitives are reused where they fit.
- User plans: local store + import / export JSON, byte-compatible `wh40k_ai_plan` v1 (Godot keeps them
  under user://: parity).
- **Deviation (simulator):** games run headless in workers instead of on screen. Every result row has
  **Watch game k**, which replays that seed on screen through AI4's AI-vs-AI watch mode, so the
  Godot-style viewing stays available per game.
- **Deviation (plan file numbers):** a re-saved plan writes model coordinates and
  `depth_from_zone_edge_in` as floats (`11.0`) and everything else by value. That is the recorder's own
  output (byte-identical for `orks_recon_stomps_hammer_anvil.json`), but hand-edited integer literals in a
  shipped file (`[11, 7.0]` in the Grip) come back as `11.0`: the content is equal, not the bytes.

- **Deviation (editor intents):** Godot's painter writes `meta.plan_earmarks` into the game state.
  - The web room's state is shared with its clients and checked by hash, so the editor keeps the intents in its own
    store: `IntentModel`, persisted per room in localStorage `w40k.plan_editor.earmarks/<roomId>`.
  - It hands them to the recorder as `meta.plan_earmarks` at save time, so the recorded plan is the same.
    `apps/game/test/plan-editor.test.ts` checks this against the Godot PlanRecorder goldens' painted cases.
- **Deviation (editor layout):**
  - The INTENTS panel docks over the half of the board without Player 1's zone, as Godot's does.
  - While a HOLD waits for its objective, the panel shrinks to its status line + Cancel at the top of the screen,
    so every objective is clickable (Godot's panel can sit over one). Cancel is web-only.
  - The badges are sized in board px for the fitted board (Godot draws 15 px text at the editor camera's zoom).

- **Deviation (simulator, details):**
  - Games run headless in @w40k/sim Web Workers:
    - one game per worker at a time, up to 4 workers;
    - each game is a fresh engine state and AI memory, so Godot's reset-between-games list does not apply.
  - Seeds are `seed_base + i`, as Godot. Results do not depend on the number of workers: in the e2e, seed 1000
    gave 54–66 in all three runs, two with 2 workers and one with 1.
  - "Plan hits" (PlanSimulator._plan_adherence) are counted from the play-out trace:
    - per seat, the DEPLOY_UNIT / retrofit PLACE_IN_RESERVES actions whose description says "from plan '…'";
    - these are exactly the decisions whose record has decision_type "deployment" and source "plan:…".
  - "Seconds" is each game's wall time in its worker lane.
  - "Show results file" becomes "Download results" (the same `{summary, games}` JSON).
  - **"Watch game k" (coordinator, 2026-12-24): the same game the row reports, frame-exact.**
    - The seed is re-run with recording on (`sim-record-worker.ts`). The simulator is deterministic per seed:
      unit test `Watch game k` gives the same result and final state hash with and without recording.
    - The worker builds R1's StoredReplay (`w40k-web-replay` v1, `sim-record.ts`):
      - the state after the phase start;
      - per dispatch, the engine's write batches, plus a Room-style `untracked` batch for writes outside the Tx.
    - The replay viewer plays it with `applyBatches`, with no engine and no dice.
    - The page checks the recording's final VP and round against the row before showing it.
    - It opens in R1's replay viewer (App.watchReplay, in since wave 10); Esc / Exit returns to the simulator. Without
      watchReplay (older builds) the recording is downloaded for Replays › Open a recording file.
    - Untracked writes seen (seed 1000, all recorded): the loadout memo
      (`units.*._loadout_version` / `_loadout_checked` / `models` on SHOOT / END_SHOOTING) and the
      `mission_manager.kills_*` counters on ROLL_DICE. These are engine defects at their source, as the Room logs them.
  - "Play again live" (AI4's `startWatch`, ui/watch.ts, in cp19) plays the same setup live, with its own dice:
    the armies, layout, zone, mission, seed, and the seats' plans as `GameConfig.plans` (AIPlayer.set_player_plan).
    Exit returns to the simulator. A seat set to "None" plays live with no plan (the e2e reads the seats' status:
    P1 '', P2 the Grip). The in-action deciders take the plans from `game_config`, which startWatch leaves unset.
    For the same reason the AI Turn Summary's plan line reads "(auto-matched)" where the simulator's game_config
    would make it "(assigned)". The AI turn cards take each seat's own plan (play.ts planOf: `this.ais.get(p)`).

## 8. Progress

- **Step 1 (done):**
  - `packages/ai/src/plans/record.ts` (PlanRecorder port) is checked against Godot by
    `40k/tools/parity/export_plan_recorder_goldens.gd`: 8 saves × 2 seats × 4 variants = 64 cases, all
    equal at Godot's printed precision. Tests: `plan-record-goldens.test.ts` (4).
  - `packages/ai/src/plans/store.ts` (PlanManager files: list / save / rename / delete / slugify +
    import, localStorage or memory backed, Godot plan text). Tests: `plan-store.test.ts` (8).

- **Step 2 (done):**
  - `packages/ai/src/plans/apply.ts`: `Main._apply_configured_plans` (PM-7a) + `PlanManager.load_plan_file`
    over the search path. `game_config.player<N>_plan` is `""` (Auto), `"none"` (suppress) or a plan path.
    It runs after AI memory setup, on the AI seat's driver AND on every lockstep context's in-action deciders
    (Godot keeps plans in AIDecisionMaker's static data, so the deciders see them too). Tests:
    `plan-apply.test.ts` (5).
  - The user plans reach the AI as `AiData.userPlans`: the page's room context reads localStorage, and the
    worker gets the same snapshot in `WorkerInit.userPlans` (a worker has no localStorage).
  - `apps/game/src/plans/`:
    - `model.ts`: `PlanBrowserModel` (PlanBrowserDialog: rows, status, detail, rename, delete with a
      confirm, plus import / export) and `planOptions` / `keepSelection` (MainMenu
      `_refresh_plan_dropdowns`).
    - `browser.ts`: the AI Plans screen.
    - `storage.ts`: the `w40k.ai_plans/<slug>.json` localStorage keys.
    - Tests: `apps/game/test/plans.test.ts` (4).
  - Shell hooks (for Y1's review):
    - `app.ts`: the "AI Plans" menu button and `plansScreen()`; the P2 "AI Plan" picker, shown in
      vs-AI only, rebuilt on mode / army / deployment / disposition / terrain changes; `game_config.player1_plan` /
      `player2_plan` written after `buildNewGame`.
    - `play.ts`: `userPlans` passed into the room context and the worker.
    - `ai-seat.ts` / `ai-worker.ts`: `applyConfiguredPlans`.
  - e2e `apps/game/e2e/plans.ts` (`npm run test:e2e:plans`), 22/22 on desktop + iPhone 13:
    - import, rename, delete-confirm and export;
    - the picker, including the `[zone]` flag, other armies and hidden in hot-seat;
    - the AI installs the user plan, then its formations / reserves / deployment come "from plan";
    - each planned placement lands exactly at the plan's seat-2 mirrored position (3/3).
    - Screenshots: `web/test-results/game-plans/`.
  - The existing game e2e `e2e/run.ts` still passes 37/37.
  - Y1 review (approved with changes), done in the follow-up commit:
    - The picker's AI data loads in the background, only once vs-AI is picked: the form and Start never wait
      for it, and a Start before it loads plays Auto.
    - The play.ts / app.ts lines were placed so they auto-merge with Y1's 9a2c4d588 (aiSeat, `started:
      this.local.started`); checked with `git merge-tree`.
    - The picker stays on P2 (in newGame vs-AI the AI is still P2). AI4's watch mode will need a P1 row:
      `planOptions(entries, armyId, zoneId)` is per seat.

- **Step 3 (done): the Plan Editor.**
  - Main menu **Plan Editor** opens its own army / zone / terrain pickers (MainMenu PM-4).
  - The session is a local hot-seat game with `game_config.plan_editor`:
    - Player 2's units are removed (`prepareEditorState`);
    - the engine already holds DEPLOYMENT open.
  - `apps/game/src/plans/editor-model.ts` (pure):
    - `editorAutoAction`: the absent Player 2's CONFIRM_FORMATIONS, and the roll-off with Player 1 deploying first
      (`_plan_editor_confirm_absent_opponent`, `_plan_editor_auto_roll_off`);
    - `paintingReady`;
    - `IntentModel` (IntentPainter: rows, the 5 verbs, HOLD by clicking an objective, Clear, statuses, badges);
    - `recordAndSave` (PlanSaveDialog → PlanRecorder.record_and_save).
  - `apps/game/src/plans/editor.ts` (view):
    - the banner (PLAN EDITOR, Save as Plan, Exit to Menu);
    - the Save dialog (a refused save stays open with the validator's errors);
    - the INTENTS panel;
    - the badges as a `@w40k/board` host layer through the existing `BoardUI.setLayers`: no board change, units px,
      slot over-units.
  - `play.ts` hooks:
    - `mountEditor()` at the end of `mount()`;
    - `editor.update()` at the end of `onMessage` (a microtask);
    - `rehandoff()` returns early in the editor (no cover for the absent Player 2).
  - Tests:
    - `apps/game/test/plan-editor.test.ts` (7);
    - e2e `apps/game/e2e/plan-editor.ts` (`npm run test:e2e:plan-editor`), 27/27 on desktop + iPhone 13.
  - The e2e drives the whole flow:
    - Formations through the form; the P2 confirm and the roll-off taken for P2;
    - every unit deployed by pointer; Deployment held after End Deployment;
    - HOLD bound by clicking `obj_home_1` on the board; PUSH; Reserve R2; badges drawn;
    - an empty name refused, then the plan saved;
    - AI Plans lists it; a vs-AI game on it, where the AI's placements match the editor's (seat-2 mirrored, 3/3).
  - Existing e2e still pass: `plans.ts` 22/22, `run.ts` 37/37.

- **Pending after the merge with Y1's 8fb077616 (Y1 review):** `planEditorScreen` applies
  `rulesProfileChange()` after `buildNewGame`, with the same two lines as `newGame()`. It is deferred because
  Y1's commit adds the same imports to `app.ts`. Y1's cp17 `armyItems()` will replace the editor's `armyList()`
  call site.

- **Step 4 (done, except the Watch button's wiring): the Battle Simulator.**
  - Main menu **Battle Simulator** (PlanSimulatorUI): two armies, a plan or None per seat, zone, layout,
    1–20 games, seeds 1000+.
  - Run fills a row per game (Game, Seed, Result, VP, Round, Plan hits P1/P2, Seconds) and shows the measured
    time per game with the time left.
  - Cancel run keeps the games already played. Then come the summary (build_summary) and Download results.
  - Code:
    - `apps/game/src/plans/sim-scenario.ts`: sim's AI game with `applyConfiguredPlans` on each play-out's
      memory (PlanSimulator._install_plans; "none" = suppress);
    - `sim-worker.ts`: registers the scenario in the worker;
    - `simulator-model.ts`: `_normalise`, `_collect_result`, `build_summary`, the rows, the estimate;
    - `simulator.ts`: the screen.
  - Tests:
    - `apps/game/test/plan-simulator.test.ts` (4), including an in-process plan-sim game where seat 2 deploys
      from the Grip and seat 1 suppresses plans;
    - e2e `apps/game/e2e/plan-simulator.ts` (`npm run test:e2e:plan-simulator`), 18/18 on desktop + iPhone 13
      (2 full games at ~4 s each: plan hits 0/13; download; cancel after 1 of 3; phone 1 game).
  - "Watch game k" records the row's game frame-exact (see §7). The e2e `plan-simulator.ts` is now 21/21:
    Watch game 2's recording ends at the row's 50 - 73, round 5.
  - Left, once in a checkpoint here:
    - open the recording in R1's viewer (`app.watchReplay(r)` or equivalent, agreed with R1);
    - ~~show "Play again live" through AI4's `startWatch`~~ done after the cp19 merge: e2e `plan-simulator.ts` 27/27
      (the row's setup as a watch game, P2 deploys from the Grip, Exit back to the 2 rows).

## 9. Touch points and questions for the coordinator (answered in §7)

- **The game app shell is Y1's** (app.ts, play.ts, settings). I would add screens and a mode there.
  Board badges are a `@w40k/board` layer (Z2). The save dialog and INTENTS panel are ui-kit-style
  components (Y5). Proposal: I write them in `apps/game` (plans-specific) and ask Y1 / Z2 / Y5 to
  review; no changes to their existing components.
- **User plans storage:** local only (plus import / export JSON) for now. Cloud would ride on the
  save/load cloud work, which is not there yet.
- **Simulator on screen vs headless:** headless in workers, with per-game "watch" deferred to the
  replay / AI-vs-AI watch rows. Is that acceptable, or must games play on screen as in Godot?
- **Orks-first scope:** the Grip plan (`orks_free_grab_grip_hammer_anvil.json`) drives the e2e;
  Custodes / SM / SW plans need no extra code, only data.
