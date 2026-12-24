# Plan: move the Godot game into the web app

Status: proposal, 2026-12-21; decisions in §9 answered the same day. Nothing here is built yet.
Sources: three read-only surveys of this repo (Godot logic, Godot UI/infrastructure, web app), run on 2026-12-21. Line counts come from those surveys.

## 0. Why, and what "done" means

**Goal.** One web app (phone, tablet, desktop) that:
1. plays a full 11th-edition game: rules, phases, stratagems, abilities, missions, AI, hotseat and online;
2. **answers the user's real question.** Set up a game state and turn, try different paths forward, have the dice and the opponent (AI) play them out many times, and compare the results (win %, VP, kills and losses on both sides).

**Done** means all of these:
- every player-facing feature in §2 works in the web app;
- the Godot game is frozen and archived;
- the Godot CI, exports and itch.io pipeline are removed;
- one rules engine remains, in JS.

**Order principle.** Goal 2 ships *before* the full playable UI. It needs the engine, the AI and a simulator, but not the 125k lines of UI.

## 1. What exists (the size of the job)

| Side | Lines | Notes |
|---|---|---|
| Godot **logic** to port | **~188k** | autoloads ~66k, phases ~40k, scripts ~82k (incl. AIDecisionMaker 29k, codex 32k) |
| Godot **UI** to rewrite | **~125k** | Main.gd 17.8k, phase controllers 34.6k, visuals/panels/dialogs, gamepad/touch ~6.6k. About 15–20k of it is rules logic that leaked in and must move into the engine |
| Godot tests | 169k (535 files) | 957 JSON scenarios (mostly GDScript/UI steps), 63 attack goldens, 13 AI exams, 744 rollout cases, 827 save fixtures |
| Web app today | ~48k (excl. vendor) | Builder `/`, Combat Calc `/calc/` (PWA), Terrain `/terrain/`; Node relay + API + SQLite on fly.io |

### Godot logic by subsystem (port targets)

| Subsystem | Main files (lines) | Coupling to Godot | Port note |
|---|---|---|---|
| State + action pipeline | GameState 2087, GameManager 1441, PhaseManager 642, TurnManager 332, StateSchema, GameConstants | Medium | **Keeps its shape.** A plain Dictionary state, actions → `{changes:[{op,path,value}]}` diffs on dot-paths, reverse diffs for undo. Maps 1:1 to JS |
| Phases | phases/ 39.8k (Movement 9.4k, Shooting 8.3k, Fight 6.7k, Charge 4.3k, Command 2.8k, BasePhase 1.3k …) | Medium | Phase-local state lives on Node instance variables (e.g. Movement has 54 fields): it must move into a serialisable `state.phase_state`. Signals become result fields or an emitter. Flow is synchronous (no real `await`) |
| Rules | RulesEngine 18.5k (383 static funcs), scripts/rules 5.5k | Low–Medium | Static `f(action, board, rng) → diffs`. Vector2 becomes `{x,y}`. Measurement and ability globals become an injected context |
| Stratagems / abilities / codex | StratagemManager 5.1k, UnitAbility 4.5k, FactionAbility 2.6k, EffectPrimitives 1k, codex 32.3k, ork stratagems 4.7k, loaders 2k | Low–Medium | Largest regression surface: bespoke per-faction hooks reached through globals |
| Missions | MissionManager 3.6k, SecondaryMissionManager 3.2k, mission data 2.4k | Medium | The secondary deck has its own unseeded RNG; give it a seed |
| Geometry / LoS / terrain | Measurement 544, EnhancedLoS 793, LoSManager 429, TerrainManager 1.4k, bases 677 | Medium | No physics engine. Needs only point-in-polygon, segment intersections and closest point. The calc's `sight.mjs` already ports part of this |
| AI | AIDecisionMaker 29.2k (519 funcs), AIPlayer 4.4k, plans/profiles ~3k | Medium / **High** (driver) | Decision maker is pure over a snapshot. The driver uses frame timers and watchdogs: rewrite it as a synchronous loop |
| Save / replay / log | StateSerializer 1.1k, SaveLoad 1.7k, Replay 1.1k, ActionLogger 432 | Medium–High | Serialisation is pure. File and timer parts are replaced |
| Networking | NetworkManager 3.6k, relay client, CloudStorage | High | Replace. The protocol (host-authoritative diffs + state hash) carries over |
| Dice / RNG | RulesEngine.RNGService (Godot PCG32), per-action `rng_seed` | — | Port PCG32 bit-exactly (see §4) |

### Player features to keep (from the Godot game)
Play vs AI; hotseat with handoff; AI vs AI watch; online by game code (LAN/ENet is dropped); the 11e missions (15 maps, Force Disposition, fixed or drawn secondaries, 11e terrain); army picker (local, generated, cloud); save/load, local and cloud; replays; tutorial (7 lessons); AI suggestion (K) with breakdown and "Accept"; plan editor, browser and simulator; Mathhammer (already in the calc); threat overlay, LoS lines, hover forecast, measuring tape; settings.

**Dropped** (decided, §9): gamepad / Steam Deck at first, Android APK and desktop builds (web app only), LAN play.

## 2. Target architecture (the web app gets restructured)

The web app today is plain ES modules with no bundler and no types. It also has:
- a single mutable `state`, and whole-page `innerHTML` re-render (app.js:950);
- view files of 7.5k lines (boardview.mjs);
- cross-app relative imports (calc → `../js/builder`, terrain → `../calc`);
- a service-worker file list kept by hand (80+ files);
- a `test:calc` list kept by hand;
- no CI running any `server/` tests.

That is fine for a calculator, not for a 300k-line game. **Restructure first.**

### 2.1 Repository layout (new `web/` workspace; `server/` keeps only the Node server)

```
web/
  package.json                 npm workspaces; Vite; TypeScript; Vitest; Playwright
  packages/
    engine/      pure TS, Node + browser: state, actions, diffs, phases, rules, stratagems, abilities, codex,
                 missions, RNG (PCG32), serializer (reads .w40ksave), geometry/LoS/terrain. NO DOM, NO timers.
    ai/          AIDecisionMaker port + synchronous driver (decide(phase, snapshot, actions, player))
    sim/         headless runner: load state → play N seeded games (AI or scripted) → results; worker pool
                 (browser Web Workers + Node worker_threads); branch/compare API (the what-if feature)
    data/        loaders + lazy chunks for 40kdc (15 MB), Wahapedia CSV, armies, layouts, zones, missions
    model/       the calc's fast forecast models (forecast, planeval, nextturn, playout, plantree, review)
    ui-kit/      shared components, styles, board renderer, measuring/LoS overlays, dice log
  apps/
    game/        the playable game  (/play/)
    calc/        Combat Calc        (/calc/)    migrated onto packages, same URL
    builder/     Army Builder       (/)
    terrain/     Terrain Setup      (/terrain/)
  tools/         parity harness, data generators, benchmark runner, LLM/AI-lab hooks
server/          relay-server.js (+ later authoritative rooms), API, SQLite, Dockerfile, fly.toml
40k/             Godot game: frozen at the start of Phase 4 (see §5), archived at the end
```

### 2.2 Technology decisions (with the reason)

| Decision | Choice | Why |
|---|---|---|
| Language | **TypeScript** (strict for `engine`/`ai`/`sim`) | 188k lines of rules need types. GDScript's typed dictionaries and enums map to TS types and discriminated unions |
| Build | **Vite** (multi-page: one entry per app) | Code splitting for the 15 MB of data; tree shaking; dev server; generated service worker |
| Offline/PWA | `vite-plugin-pwa` (Workbox) | Replaces the hand-kept `sw.js` lists and the version-pin tests |
| UI components | **Preact + signals** | 3 KB. Replaces whole-page `innerHTML` re-renders and manual focus/scroll restore. Keeps the calc's style |
| Board rendering | **Decided 2026-12-21: SVG (with off-screen culling)** behind a small renderer interface (`init`/`resize`/`flush`; scene, camera, controller and hit testing in inches, shared). PixiJS stays the planned upgrade | Phase 0 spike (`web/spikes/pixi-board/`): SVG held 60 fps on desktop, iPad and Tab S4 profiles at 1× and 4× CPU throttle (one borderline 48 fps run); PixiJS measured 9–20 fps only because the container has no GPU (software WebGL), so it is unmeasured on real hardware. **Switch to PixiJS** (or add a PixiJS layer for overlays) when: a real tablet drops under 50 fps with SVG, board art/effects are needed, or per-pixel overlays (threat/LoS heatmaps, fog) arrive |
| State in apps | The engine's state + an event stream. A per-app UI store (signals) holds only view state | One source of truth; replays and undo for free |
| Tests | **Vitest** (unit, parity), **Playwright** (e2e, screenshots) | Vitest runs TS natively. Playwright is already used |
| CI | GitHub Actions: typecheck, unit, parity, e2e shards, build, deploy | Today no CI runs `server/` tests at all |
| Server | Node relay stays. Phase 6 adds **authoritative rooms** running `engine` | Removes host-leaves-game and cheating/desync. SQLite pins the server to one machine (see §6) |

### 2.3 Engine rules (non-negotiable, from the survey)
1. **State is plain JSON.** Positions are `{x, y}` in inches (no px). Enums are strings. Phase-local data lives in `state.phase_state`.
2. **Every change is an action → validate → diffs → apply.** Keep Godot's diff format and dot-paths, so saves, replays and network sync carry over.
3. **No randomness without a seed.** Every action carries `rng_seed`. RNG streams are per action (no global counter). AI noise has its own seeded stream.
   **Decided 2026-12-21 (transition):** Phase 0 found that Godot's benchmark games record no `rng_seed`. Every generator, including ~47 drawn by phase changes outside actions, takes `hash([test_seed, ++counter])` from one shared counter. Until Phase 2, the web engine copies that scheme exactly (`web/packages/engine/src/rng/seeds.ts`, `SeedSource`; the counter is saved with the game) so recorded Godot games replay with the same dice. In Phase 2, when the phase-change rolls become actions, Godot and the web engine both move to per-action seeds and the counter is retired.
4. **No timers, no frames, no wall clock** in engine/ai/sim. This removes Godot's non-determinism (AIPlayer frame pacing, watchdogs, and `Time.get_ticks_msec` gates are why seeded bench games drifted).
5. **Context is injected** (data, rules registry, logger), not global singletons.
6. **Engine events** (e.g. `unit_destroyed`, `stratagem_window`) come back as result fields for the UI and the AI. They are not signals.

## 3. How to port without breaking the rules: parity first

Godot stays the **oracle** until the end of Phase 4. No subsystem counts as ported until it matches Godot on that subsystem's oracles:

| Oracle | What it checks | How |
|---|---|---|
| **Replay bundles** (best) | The whole pipeline | A new Godot tool exports N games as `{initial snapshot, actions with rng_seed, state_hash after each action}` (ActionLogger/ReplayVerifier already compute `replay_hash`). The JS engine replays them and compares canonical state hashes after every action. Generate from AI-vs-AI benchmarks across the 4 codex armies and all 15 mission maps |
| Attack goldens | Dice-exact attack resolution | `tests/fixtures/attack_goldens.json`: 63 cases, 10e-only by design (11e is covered by `test_iss041b_resolution_11e.gd`); needs bit-exact PCG32 |
| Save fixtures | The serializer and migrations | 827 `.w40ksave` files, including the v1.0–v1.3 migration fixtures |
| AI exams | AI decisions | 13 exam JSONs (fixture, phase, seed → asserted decision) |
| Dispatch-only scenarios | Phase rules | 18 pure plus 147 with `execute_script` steps converted into state-path assertions |
| Pure-math tests | Geometry, allocation, casualties | Port the GUT tests alongside the code |
| Statistical parity | The AI as a whole | Win/VP distributions of JS-vs-JS against Godot-vs-Godot benchmarks on the same fixtures |

**Bit-exact RNG.** Port Godot's PCG32, `randi_range` and `hash(Array)` seeding (~150 lines) in Phase 1. It is cheap, and without it none of the seeded oracles transfer. Canonical JSON (sorted keys, int/float formatting as in NetworkManager:3355) gives comparable state hashes.

## 4. Phases

Sizes: S < 2k lines, M 2–10k, L 10–30k, XL > 30k (ported or written).
Every phase ends with: CI green, parity numbers reported, a changelog entry for anything player-facing, and a screenshot or e2e proof for UI.

### Phase 0: Restructure the web app (no game features yet), size M
1. Create the `web/` workspace: Vite multi-page, TypeScript (`allowJs` so existing `.mjs` keep working), Vitest, Playwright, ESLint.
2. Move builder, calc and terrain into `apps/` **unchanged** (same URLs). Turn the cross-app relative imports into `packages/` imports.
3. Swap the hand-kept `sw.js` and version pins for vite-plugin-pwa. Swap the hand-listed `test:calc` for globs.
4. CI: typecheck + unit + e2e shards + build on every PR touching `web/` or `server/`; deploy builds to fly (Dockerfile builds `web/` first).
5. Lazy-load data: split the 11.4 MB `40kdc-data.mjs` and the 2.5 MB calc data into JSON chunks loaded on demand.
6. **Spikes**, each with a pass/fail bar:
   - (a) PixiJS board: 150 models, drag, pinch-zoom, ≥ 50 fps on a mid-range tablet.
   - (b) PCG32 bit-exact against 1,000 Godot samples.
   - (c) One Godot replay bundle exported and re-hashed in TS.

**Exit:** the three apps work as before; all existing calc/terrain/builder tests pass under the new runner; CI runs them; the spikes pass or have recorded fallbacks.

### Phase 1: Engine foundation, size M
1. `engine/core`: the state schema (TS types from StateSchema/GameConstants); the action → validate → diffs → apply pipeline; reverse diffs/undo; phase manager and turn manager as pure functions; `phase_state`.
2. `engine/rng`: PCG32 + per-action seeds + canonical hash.
3. `engine/serializer`: load and save `.w40ksave` (Vector2 `{x,y,_type}` restore, migrations).
4. `engine/geometry`: bases (circle, oval, rect), edge-to-edge distance, coherency, engagement, point-in-polygon, segment tests, LoS through terrain (merge with the calc's `sight.mjs`), terrain, deployment zones, objectives.
5. `data`: armies (schema 2 = `state.units`), 40kdc, CSV, layouts, zones, leader pairings, transports, attachments.
6. **Parity harness** in `tools/`: the Godot exporter for replay bundles and save fixtures, and the TS replayer that reports the first divergent action with a diff.

**Exit:** every save fixture loads; geometry tests pass; the replayer can step bundles up to the first unported action.

### Phase 2: Phases and core rules, size XL (~70k)
Port in game order, each against replay-bundle parity:
1. Deployment, formations, roll-offs, scout, redeployment, reserves.
2. Command phase (CP, Battle-shock, stratagem windows).
3. Movement (normal, advance, fall back, move types, transports, deep strike arrival).
4. Shooting: RulesEngine attack sequence, allocation, casualties, FNP, Devastating Wounds, reactive moves.
5. Charge, overwatch, heroic intervention.
6. Fight: sequencing, pile-in, consolidate, deferred Deadly Demise.
7. Scoring, missions, secondaries (seeded deck).
8. The generic stratagem framework, EffectPrimitives, core abilities.

Extract the 15–20k lines of rules that leaked into the Godot controllers/Main/NetworkManager into `engine` (e.g. ShootingController's 80 RulesEngine calls become engine "preview" queries).

**Exit:** replay bundles of games **without** faction-specific rules replay hash-identical end to end; the attack goldens pass.

### Phase 3: Factions: the four codex armies, size XL (~40k)
Custodes, Orks, Space Marines, Space Wolves: detachments, enhancements, unit and faction abilities, codex stratagems (incl. the 4.7k-line Ork set), loadout resolver. **Order (decided): Orks and Custodes first**, then Space Marines, then Space Wolves (which builds on the Space Marines layer).

**Exit:** replay bundles for all four armies on all 15 maps are hash-identical; the per-codex GUT tests are ported.

### Phase 4: AI and the what-if simulator (YOUR GOAL), sizes L (AI) + M (sim/UI)
**Freeze the Godot game at the start of this phase:** rule fixes now land in the JS engine first.
1. `ai`:
   - Port AIDecisionMaker (29k): pure functions over the snapshot.
   - Rewrite AIPlayer as a synchronous loop (`while (!gameOver) { actions = available(); a = decide(...); apply(a) }`).
   - Plans and profiles as data.
   - Parity: the 13 exams, then statistical parity on benchmarks.
2. `sim`:
   - `playOut(state, {policy, seeds, n})` → results distribution;
   - `branch(state, choiceA | choiceB | …)` with common random numbers;
   - a worker pool (browser) and `worker_threads` (Node).
   - **Target: ≥ 1 full AI-vs-AI game per second per core**, against ~3–4 minutes in Godot today. Measure it.
3. **What-if UI** (in the calc, using the existing branch table, kills/losses and luck-vs-decisions views):
   - set up or load a state (live table, saved game, or Godot save);
   - pick the turn;
   - define options as engine actions: moves, targets, charge or not, stratagem;
   - run N play-outs per option;
   - compare win %, VP, kills and losses with ranges;
   - "play this branch myself" hands the state to the game app.
4. Replace the calc's abstract forecast **where an exact play-out exists**. Keep `model/forecast` as the instant estimate.

**Exit:** from a mid-game state you enter, the app compares at least 3 options × 200 play-outs each in under a minute on a laptop, with results reproducible by seed; e2e plus screenshot.

**Phase 4 status (user decision, 2026-12-23): exit MET on the two defined roots.** The roots are the Combat Calc live tables Orks vs Custodes (R1) and Iron Hands vs Space Wolves (R2). Setup: 3 options × 200 AI play-outs, W=4, the default horizon (the end of the start's round; user decision the same day), a 4-core VM, cp13 plus the default horizon (claude/w40k-sim 167d2e42b).
- Browser, the what-if page: 30.6 s (orks) and 33.4 s (ironhands). Node: 39.7 s and 38.2 s.
- Every play-out is valid, results are reproducible by seed, and there is an e2e plus screenshot (`web/packages/whatif/docs/e2e-default-horizon/`).
- The what-if is mounted in the Combat Calc (Play › Table › What if…). "Play this branch" opens the game app at that exact state: `web/apps/calc/e2e/e2e-calc-whatif.mjs`, `web/packages/whatif/docs/calc-whatif/`.

**g20-reserves is a TRACKED target, not a gate.** It is the g20 Orks vs Custodes recording at R2 · P1 · Movement, with 6 units in reserves, run to the end of R2.
- Browser: 122 / 116 s on cp13; 89.0 / 75.8 s on perf tree 9.4 (`web/packages/sim/perf/perf-tree-9.4.sh`); 128.9 / 118.2 s on cp15. cp15 has only 1 of tree 9.4's 7 perf commits.
- Why it costs more: `web/packages/sim/perf/g20-cost.md`.
- Per-checkpoint numbers: `web/packages/sim/perf/g20-by-checkpoint.md`. The exit harness runs it as `--root g20-reserves`.

### Phase 5: Playable game UI, size XL (~60–80k, written fresh rather than translated)
Build on `ui-kit` and the calc's board. **Merge with the calc board; do not build a second one.**
1. Board client (Pixi): tokens, sprites, terrain, objectives, zones, camera, pinch/drag (pointer events).
2. Phase controllers as thin UI over engine actions, reusing the engine's preview queries: deploy, move (paths, ranges, coherency ghosts), shoot (target pick, LoS lines, weapon order), charge (arrows, roll), fight (pile-in, consolidate).
3. Panels: unit card, datasheet, game log, dice log, stratagems, secondaries, army strip, phase bar, wound allocation overlay, reactive-decision prompts (the 33 Godot dialogs become one prompt component with variants).
4. Menus: new game (armies, mission, layout, players Human/AI), save/load (local + cloud API), replays, settings, AI suggestion (K) with breakdown, threat overlay, measuring tape, tutorial (7 lessons as data).
5. Hotseat handoff; AI vs AI watch.

**Exit:** every feature in §1's "Player features" list has an e2e scenario passing on a phone and a desktop viewport, with screenshots.

### Phase 6: Multiplayer, size M
1. Host-authoritative mode first: the same protocol as Godot (actions with `rng_seed` → host validates → diffs + state hash), over the existing relay. Reconnect support.
2. Then **server-authoritative rooms**: `engine` runs in Node; clients send actions and receive diffs. This fixes host-leaves-game, desync and cheating.
3. Persist rooms in SQLite. Disable scale-to-zero during active games (or move off SQLite; see §6).

**Exit:** two browsers play a full game; kill and restart a client mid-game and it rejoins; e2e test.

### Phase 7: Tooling and tests migration, size M
- Scenarios: convert the portable ones (701 dispatch, 1,185 expect_state, 535 expect_action_result steps) to Vitest engine tests. Rewrite UI scenarios as Playwright tests.
- AI lab / loops: point `ai_fix_loop.sh`, `ai_improve_loop.sh`, `tools/ai_lab` and the LLM commander/critic at the Node benchmark runner (no Godot boot: much faster).
- MCP: replace the godot-mcp bridge with Playwright MCP plus an engine debug API (`window.__game`).
- Docs: rewrite CLAUDE.md (validation gate = Vitest + Playwright + screenshot), SESSION_PLAYBOOK, TESTING_METHODOLOGY and the plan-authoring playbook.

### Phase 8: Decommission Godot, size S
Parity checklist signed off → tag the last Godot release → remove the Godot CI workflows (deploy-web, release-build, test-suite, scenarios, loop-prefilter, ai-lab Godot parts), the itch.io pipeline and the legacy `server/*.gd` → move `40k/` to an archive branch, keeping data generators that still read `40k/data` (or move that data to `web/packages/data`).

## 5. Running both during the migration (strangler)
- Godot keeps working and shipping until Phase 4 starts, then it is frozen: critical fixes only, and only if mirrored in JS.
- The calc keeps shipping throughout (same URL); it adopts `engine`/`sim` as they land.
- One data source: the generators (`scripts/40kdc`, `server/tools/gen-*`) write once, for both, until Phase 8.
- Version history: keep `40k/data/version_history.json` until Phase 8, then move it to `web/`.

## 6. Risks and how they are handled

| Risk | Impact | Mitigation |
|---|---|---|
| AI port drifts (29k lines tuned on Godot float/sort/dict-order behaviour) | AI plays worse | Exams + statistical parity benchmarks; stable sorts; ordered Maps; port first, retune later |
| Codex layer regressions (37k bespoke lines) | Wrong rules for one army | Per-army replay bundles; port the armies you play first |
| RNG/hash parity fails | Oracles unusable | Phase 0 spike; fallback: regenerate goldens from JS and use statistical checks |
| Board performance on tablets | Unplayable UI | SVG with culling chosen after the Phase 0 spike; the renderer interface keeps a PixiJS swap cheap; re-run `npm run bench` in the spike and a real-tablet check when the board grows |
| Hidden phase-local state | Saves and replays mid-phase break | Rule 2.3.1, checked by a test that round-trips saves mid-phase |
| Scope: ~313k lines in all | Never finishes | The order delivers your goal at Phase 4; Phase 5+ can stop at "good enough" |
| SQLite pins the server to one fly machine; scale-to-zero drops live games | Multiplayer outages | Phase 6: keep min 1 machine during games, or move to Postgres/LiteFS |
| Data size (15 MB 40kdc) on phones | Slow first load | Phase 0 lazy chunks + service-worker caching |
| Two engines diverge during migration | Double work | Freeze Godot at Phase 4; JS-first fixes after that |

## 7. Rough effort (for planning only)
Counted in agent sessions of the kind used for calc 1.225–1.227 (each about 1–3k lines changed, with tests):

| Phase | Size | Sessions (rough) |
|---|---|---|
| 0 Restructure | M | 4–6 |
| 1 Foundation | M | 4–6 |
| 2 Phases + rules | XL | 20–30 |
| 3 Factions | XL | 15–25 |
| 4 AI + what-if | L + M | 15–20 |
| 5 Game UI | XL | 25–40 |
| 6 Multiplayer | M | 4–6 |
| 7 Tooling | M | 4–6 |
| 8 Decommission | S | 1–2 |
| **Total** | | **~90–140 sessions** |

The ranges are wide because the codex, AI and UI phases depend on how much parity holds. **Your goal lands after Phases 0–4 (~60–90 sessions).**

**Shorter route to your goal** (rejected in §9, kept for the record): run Phase 4's what-if UI against **headless Godot on the server** first (the "server option" discussed earlier). It can ship after Phase 0, while Phases 1–3 port the engine; switch the simulator to JS when it reaches parity. That costs a temporary Godot server (CPU-heavy: ~3–4 minutes per game) in exchange for the goal months earlier.

## 8. First concrete steps (Phase 0, in order)
1. Spike (b): PCG32 + `randi_range` + `hash(Array)` in TS, compared against 1,000 values from a Godot script. Half a session.
2. Spike (c): a Godot replay-bundle exporter (one AI-vs-AI game), with the TS hash recomputed from the snapshot. One session.
3. Spike (a): Pixi board, 150 tokens, drag and pinch, fps measured in Playwright on a tablet profile plus a real device check by you. One session.
4. `web/` workspace with Vite/TS/Vitest; move the terrain app first (smallest), then builder, then calc. Two to three sessions.
5. CI for `web/` + `server/`. Half a session.

## 9. Decisions (answered 2026-12-21)

| # | Question | Decision | Effect on the plan |
|---|---|---|---|
| 1 | Gamepad / Steam Deck | **Drop at first** | Phase 5 builds touch, mouse and keyboard only. The browser Gamepad API can add it later |
| 2 | Platforms | **Web app (PWA) only** | No Capacitor/Tauri wrappers, no Android APK, no desktop exports |
| 3 | LAN play | **Drop** | Phase 6 is online by game code only (relay, then server-run rooms) |
| 4 | Shorter route via headless Godot | **No: wait for the JS engine** | No temporary Godot server. What-if ships at the end of Phase 4 |
| 5 | First armies in Phase 3 | **Orks and Custodes** | Then Space Marines, then Space Wolves. Replay bundles for these two armies are generated first |
| 6 | Godot freeze | **Start of Phase 4** | Godot stays the reference through Phase 3; after that, only critical fixes that are also made in JS |

## 10. Decisions for Phases 1–3 (answered 2026-12-21)

Sources: `.llm/port-inventory/README.md` §0 and `.llm/parity-oracles.md` §0.

| # | Decision | Effect |
|---|---|---|
| 1 | **11th edition only.** | No 10e branches are ported. Godot exports a new 11e attack-golden set to replace the 10e-only `attack_goldens.json` as the gate. |
| 2 | **Fix the four Godot oracle gaps now**, then regenerate the recorded games. | (a) `AIPlayer.gd` must not draw from the AI RNG to name a visual node; (b) Big Booms rolls get a seed; (c) AI stratagem-window decisions are recorded in the bundle; (d) sorts get explicit id tie-breaks. These are small `40k/` changes, so the Godot gate applies. |
| 3 | **Godot rules defects** (`tools/ai_lab/rules_audit_11e.json`, 22 items): copy them now, fix them after the Phase 4 freeze, and re-record the affected oracles. | Parity first. Each defect is listed in the engine where it is copied. |
| 4 | **Canonical state keeps Godot's px (40 per inch) and int enums through Phase 3.** | Inch and string *views* exist at the API/UI edge. One save migration after the freeze. This amends §2.3 rule 1 until then. |
| 5 | **Codex-free test armies.** Phase 2's exit becomes: "every bundle replays to the first action that needs an unported codex hook, and the report names that hook". | Codex-free fixtures give Phase 2 a full-game oracle. |
| 6 | **Phase 2 order:** the stratagem/event window framework and the mission core (objectives, control, secondary deck) come before the Command phase. | |
| 7 | **Phase 3:** the Astartes base (`SWCommon` and the rules half of `SWArmyRules11e`) is ported together with Space Marines, then Space Wolves. | |
| 8 | **Terrain and card data:** keep Godot's data for parity through Phase 3 (`board.layout_source` and `board.card_data_version` go in state), and move Godot onto the corrected data before the freeze. | Amended 2026-12-21: `card_data_version` goes under `board`, not `meta`. Godot's state hash covers all of `meta` (except `created_at`/`game_id`/`version`) and none of `board`, so a `meta` field would break every parity hash. Both fields are written by the TS new-game init (setup phases, item 2.9); constants `LAYOUT_SOURCE` / `CARD_DATA_VERSION` are in `src/data`. |
| 9 | **Oracles:** re-export every oracle from a clean Godot commit at the freeze; exporters refuse a dirty tree. Commit small gzip sets; keep big corpora as generated files with a sha256 manifest. | |
| 10 | **Trig functions (coordinator, 2026-12-22):** `Vector2.angle()` uses the bit-exact glibc `atan2f` port (`@w40k/ai` f32math). Double `cos`/`sin` stay V8 `Math.cos`/`Math.sin`: glibc differs in the last bit on ~3% of inputs and is itself CPU-dependent (FMA ifunc), so Godot is not a fixed target there. Tolerance ≤4e-15" for non-circular-base distances only, each case listed and capped. Port glibc sin/cos only if a recorded replay diverges on it. | Godot output depends on the CPU; positions are hashed as float32. |
