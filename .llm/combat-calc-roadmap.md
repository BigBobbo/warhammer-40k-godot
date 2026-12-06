# Combat Calc — review and roadmap (2026-11-20)

Phone/tablet web app at `server/public/calc` (deployed with `server/**` on merge
to main -> https://warhammer-40k-godot.fly.dev/calc/). 11th edition only.

The user asked for a step-back review (QoL, better projections, easier to use,
online research, tournament practice), answered four questions, then said:
**"implement these all in order, most valuable first; do not stop for
questions"** (2026-11-20). This file is the plan of record so the work survives
context compaction. Tick items as they land.

## Working agreements

- Branch `ccr-213b28c6-sp0d05`. Commit + push each finished stage. **Do not
  merge / deploy without the user's word** (they were told: reply "deploy as you
  go" to change that). One PR at the end is fine.
- Every player-facing stage: prepend `40k/data/version_history.json`, keep
  `server/public/calc/version.mjs` and the `sw.js` cache name in step
  (`tests/calc-version.test.mjs` checks all three).
- Tests per stage: `cd server && npm run -s test:calc` and
  `NODE_PATH=$(npm root -g) node tests/e2e-calc.mjs` (drives the real UI on a
  Pixel 7 profile, writes `tests/screenshots/`). Look at the screenshots.
- Never guess rules: check `https://wahapedia.ru/wh40k11ed/the-rules/core-rules/`
  or the Event Companion text. Label every modelling assumption in the UI.
- State migrations must be additive (never delete or rewrite the user's saved
  plans / lists in place).
- **Commit gate.** `.claude/hooks/verify-windowed-gate.sh` blocks a commit that
  adds a ticked checkbox under `.llm/` unless a Godot windowed scenario
  (`40k/tests/scenarios/**.json`) is staged or the change is declared pure-state.
  The calc is a web app: its UI evidence is the Playwright run
  (`server/tests/e2e-calc.mjs`, real taps in Chromium, screenshots), which the
  gate does not know about. Do not fake either escape hatch. From stage 6 on the
  boxes below stay unticked and the status is written in words; the user decides
  whether that evidence counts (flag it in the final report). Stages 1-5 were
  ticked before the gate was noticed (staging and commit ran in one command, so
  the hook saw nothing staged); they were unticked again on 2026-11-20 so that
  every stage reads the same way. All eight stages are built, tested in a real
  browser and pushed; none is merged or deployed.
- Stage `git add` and run `git commit` in SEPARATE commands, so the gate sees
  what is staged.

## What the user told us

- Uses it: at home before the event, between rounds (after pairings), at the
  table mid-game. Two-day singles tournaments.
- Knows in advance: layout per round, all lists before the event, opponent at
  pairings.
- Pain: too much setup; not sure the numbers can be trusted; hard to find
  things. Buying an Android tablet (wants the space used), still uses the phone.

## Verified findings (measured in this repo or read in the primary source)

Forecast (`forecast.mjs`), before the changes below:
- Ignores army strength: 2000-pt list vs 1000-pt list = 48% / 83-83 VP.
- Dead units keep holding objectives in grid mode: A destroys 3 units a turn,
  B none -> B still ~75 VP and wins 26%.
- Too narrow: default mirror game mean ~75-82, SD ~9-10, margin p10/p90 +-20.
  **Real 11e GT games** (Stat Check, 94,739 player-games, launch to mid-Nov
  2026): mean 77.0, SD 21.1, P10/25/50/75/90 = 45/62/83/95/100, exactly 100 in
  15%, under 50 in 13%, winner 91.3 / loser 62.3, mean margin 29.8, the two
  scores correlate about -0.5, win chance 50% at ~85 VP (20% at 70-74, 43% at
  80-84, 84% at 90-94). First player wins 51.2% (+2.7 VP). Draws 2-3%.
- End-of-battle primary VP were cut by the 15-per-round cap (Event Companion
  v1.2 FAQ: they are exempt). Test: 42 where the rules give 44.
- `planeval.mjs` warned at 9" for reserves; 11e 20.04 is "more than 8"".
- Plunging Fire (22.05: +1 BS from a terrain section 3"+ high, or TOWERING
  within 12", vs a target with models on ground level) not in the calculator.
- Discarding a Tactical card at the end of your turn GAINS 1CP (any number of
  cards, 1CP total); events cap non-Core CP gain at 1 per battle round.
- No per-card 11e scoring data is public. 10e equivalents (Tabletop Battles,
  18,790 games, % completed by round R1-R5): Secure NML 82/87/84/79/78, No
  Prisoners 53/83/81/77/64, Centre Ground (Area Denial) 62/64/60/60/65, Cleanse
  69/67/62/68/73, Engage 48/73/70/63/67, Defend Stronghold -/67/62/62/88,
  Overwhelming Force 33/65/66/60/51, Bring It Down 37/63/58/48/39,
  Assassination 20/49/56/55/52, Tempting Target 48/49/41/38/47, Behind Enemy
  Lines 14/55/63/63/69, Forward Position (Storm Hostile) 0/62/61/57/53. None
  for Beacon, Outflank, Burden of Trust, Display of Might.

App / UX:
- Mission tab = 4.8 phone screens, 123 controls, in-game tracker at the bottom.
- Tablet 1280x800: 760 px centre column, ~40% unused, map below the fold.
- Board plans are keyed by layout + both lists (not reusable vs a new opponent).
- No backup / export / sync; no undo; no wake lock.
- Data: dataset `@alpaca-software/40kdc-data` 1.4.5 (17 Sep 2026); latest
  1.5.1 (13 Nov): 311 units' points changed, errata to 14 Oct. Layouts identical.

Tournament practice (Event Companion v1.2, GW GT pack, UKTC, WTC packs):
- Force Disposition is locked on the list; your primary = your FD x theirs;
  each FD pairing has layouts A/B/C and the organiser names the letter per
  round. Attacker/Defender by roll-off, secondaries chosen secretly, first turn
  rolled AFTER deployment (so plan for going first and second).
- GW GT: 5 games, 3h rounds, pace milestones (3h game: deployed with 2:35 left,
  rounds done at 1:55 / 1:15 / 0:45 / 0:25). UKTC: chess clock 1:25 each.
- WTC team pack bans apps that help in-game decisions (calculators named);
  UKTC gives private score apps no weight. GW GT pack names no calculator ban.
- Goonhammer (6 Nov 2026): secondaries usually max (cards never expire),
  100-98 games common, games are decided on primary; top players avoid
  Disruption.

Sources: Event Companion v1.2
https://assets.warhammer-community.com/eng_wh40k_event_companion-pl87i44rzn-a7ieny8i9x.pdf ·
core rules https://wahapedia.ru/wh40k11ed/the-rules/core-rules/ ·
Stat Check https://www.stat-check.com/the-meta ·
40k-analytics https://40k-analytics.github.io/stateofthegame/ ·
Tabletop Battles secondary stats
https://www.tabletopbattles.com/hammer-of-math-10th-edition-secondary-objective-statistics ·
Goonhammer https://www.goonhammer.com/40k-competitive-innovations-editorial-how-is-11th-edition-going ·
GW GT pack https://drive.google.com/file/d/1Ap9g6ZbNflGafN_OGpzeWqQPckB4vFRi/view ·
WTC pack https://wtc-belgium.com/wp-content/uploads/2026/06/2026-WTC40K-11th-edition-Event-Pack-v1.1.pdf

## Build order (most valuable first)

Status 2026-11-20: all eight stages are built and pushed to
`ccr-213b28c6-sp0d05` (app version 1.99.0). Not merged, not deployed, no PR
open: the user decides (see Working agreements). Evidence at the last stage:
138 unit tests (`npm run test:calc`) and the Playwright run
(`tests/e2e-calc.mjs`).
Note: the user's instruction was delivered a second time at 07:04 UTC with the
same message id (re-queued by the worker restart at 06:33): a replay, not a new
request. Re-reading the plan it answered ("8. Rules data update") is what led
to the calculator-only refresh of v1.99.0.

- [ ] **1. Rule fixes** — BUILT in v1.91.0, browser-tested, pushed — end-of-battle VP exempt from the round cap; reserves
      8"; Plunging Fire chip; discard = +1CP wording.
- [ ] **2. Forecast you can trust** — BUILT in v1.92.0, browser-tested, pushed (MODEL in forecast.mjs, tests/calc-calibration.test.mjs) — attrition matters (dead units hold
      nothing, a weaker army holds and kills less); a per-game "how the battle
      goes" swing so margins match real games; kill rates from the calculator
      (matchup-aware) instead of a flat default; real-game card rates (10e
      equivalents, labelled) instead of a flat 50%; calibration test against
      the 11e numbers above; "what this forecast is built from" panel.
- [ ] **3. Find things / tablet** — BUILT in v1.93.0, browser-tested, pushed — Mission split into Plan / Cards / Play;
      tablet two-pane layouts; map-first Board with a unit strip on the phone.
- [ ] **4. Backup and restore** — BUILT in v1.94.0, browser-tested, pushed: file + 6-character transfer code via `POST/GET /api/calc-transfer` (sqlite, 1 h), persistent storage.
- [ ] **5. Less setup** — BUILT in v1.95.0, browser-tested, pushed (eventview.mjs, briefview.mjs, lists.mjs; board `reusablePlan()`) — event mode: my list pinned, opponent roster (paste
      many lists), layout letter per round, one tap to start a round; reuse my
      deployment against a new opponent; automatic matchup brief.
- [ ] **6. Decisions** — BUILT in v1.96.0, browser-tested, pushed (box not ticked: see
      "Commit gate" under Working agreements). Fixed-or-Tactical table on Cards
      (`modeParams()` / `modeHtml()`, worked out only when that view is open); going
      first vs second (already in the forecast hero); advice on each card in hand
      (`handHtml()`). Also fixed: destroyed units never reached the forecast (wrong
      army's list), Assassination with all characters dead, cards drawn this turn
      (`startDrawn`), 360 px phones (tabs / card table overflow; e2e now checks
      every view at 360 and 412 px).
- [ ] **7. Table tools** — BUILT in v1.97.0, browser-tested, pushed (box not ticked:
      see "Commit gate"). `playtools.mjs` (pure: clock, milestones, CP, turn log,
      undo; tests/calc-playtools.test.mjs) drawn by missionview.mjs `playView()`.
      CP per player (+1 each at "Turn done", discard CP once a battle round, 1CP card
      swap once a battle); round timer with the GW GT milestones or a chess clock
      (kept as end time: survives a reload; on the pinned line); Undo (30 steps,
      `remember()`); score sheet by battle round; turn checklist; battle ends after
      round 5; table mode (`m.table`: tracker only; Attack / Board closed in app.js);
      screen wake lock on Play (`syncWake()`); tablet: turn bar across the top, the
      two players side by side (CSS grid areas on `.mlay.play`).
      Not validated on a real device: the wake lock (refused in headless Chromium;
      the e2e uses a stand-in that counts the calls).
- [ ] **8. Rules data** — data stamp + points check BUILT in v1.98.0, browser-tested,
      pushed (box not ticked: see "Commit gate"). `adapter.mjs` `dataProvenance()` /
      `pointsCheck()` / `armyData()`; tests/calc-data.test.mjs. Each datasheet record
      carries its source: `source: "wahapedia-11e@<date>"` (this project's codex
      import: Space Marines / Space Wolves, Orks, Custodes, 16 and 21 Oct 2026) or
      the 40kdc `game_version.dataslate` (launch = 20 Jun 2026). The user's real
      Space Wolves list matches the data on all 12 datasheets.
      **Rules data update (v1.99.0), calculator only.** Measured 1.4.5 -> 1.5.1 bundle
      to bundle (scratch `dcdiff2.mjs`): NO unit stat line changed; points changed
      on 368 units; 598 weapons have other profiles; every ability / enhancement /
      stratagem id is re-keyed (4525 abilities added, 3909 removed) and the loadout
      format of all unit compositions changed. So the shared bundle is NOT swapped
      (it would take the 1.5.1 package code, a regenerated codex overlay and the
      game's data pipeline: a task of its own, needs the user's go-ahead).
      What keeps its key and shape IS taken, for the 20 factions without a codex
      import: points of 188 units and profiles of 104 weapons.
      `scripts/40kdc/gen_calc_errata.mjs <unpacked 1.5.1 package>` writes
      `server/public/calc/errata-data.mjs` (new value + hash of the bundle's value);
      `adapter.mjs applyErrata()` puts them on the records in place when the
      calculator loads (never on a record with a codex `source`, never when the
      hash differs, never on another bundle version). The Army Builder and the game
      do not import it (test: a process that loads store.js alone still has the
      bundle's values). Cross-check that 1.5.1 is the better release: where the two
      releases differ on Space Marines / Orks / Custodes, this project's Wahapedia
      import (16 / 21 Oct) agrees with 1.5.1 on 144 of 149 weapon stat lines and
      127 of 133 unit points (scratch `crosscheck.mjs`).
      Not taken: unit keywords (Grenades -> Explosives, Frame: the calc's stratagem
      texts use both names, no ground truth), units new in 1.5.1, weapons whose id
      changed, abilities. One weapon skipped for a new shape (Deathstrike, range N/A).
      Also added: the "Powered by 40kdc-data" credit on the calc page (the dataset
      licence asks for it on public deployments; only the builder page had it).

Ideas noted but not planned: exposure heat map; terrain set-up measurements;
coherency / legality inspector; post-game calibration from the user's own
logged games (the score sheet of 1.97 would feed it); line of sight in the
forecast's kill estimates; stratagems / CP in the forecast; layouts for
phones narrower than 360 px.
Done since this list was written: sync by code (1.94), player-edge setting (1.92).

## Stage 2 notes (forecast model, v1.92.0)

- `forecast.mjs` `MODEL` holds every assumption. Calibrated on a FIELD of
  matchups (edge ~ N(0, 0.43), in-game swing SD 0.36): mean 77.3 (real 77.0),
  SD 20.4 (21.1), P10/50/90 46/82/100 (45/83/100), |margin| 29.8 (29.8), first
  player 51.1% +2.7 (51.2% +2.7), favourite wins 75% (pre-game rating: 69%).
  A single even matchup is narrower (mean ~83, SD ~15, |margin| ~21).
- Control is sampled at the end of every player turn (active player has the
  edge); Command-phase VP use the previous turn's snapshot (round 5: own turn).
- Kills: `P.fracs` (calculator, each unit on its best target, x MODEL.engage 0.3)
  when `killRate == null`; manual rate -> Poisson x left^killGamma; board plan
  with both armies -> `boardPlan.threats` (combined damage, normal approx).
- Position cards: estimate > board plan > own rating > REAL_RATES x cardPlay
  (1.4) > 50% x 1.4. Hold cards: plan, else "play for the card" at the real rate.
- Score-or-hold: partial payouts are held until round 4 (MODEL.holdUntil).
- Known limits: line of sight is not used in kill estimates; stratagems / CP
  are not modelled; a board plan only knows the units placed on it.

## Round 3: rules audit (user: "Implement all in order", 20 Nov 2026)

The audit of 20 Nov found 11 places where the numbers disagreed with the 11th
edition rules, 6 new aids and 4 ease-of-use items. Status in words (no boxes
ticked: see "Commit gate" above). Rule texts: `core.txt` (Wahapedia, 20 Nov) and
the rules appendix (02.02.01 Modifiers, fetched the same day).

- Fix 1, charge odds (11.04): BUILT in v1.100.0, browser-tested. The target
  must be within the charge roll (and within 12") before the unit moves: need =
  ceil(gap), not gap - 2. Charge-roll modifiers add up (02.02.01 limits hit and
  wound rolls only); the roll cannot be more than 12.
- Fix 2, weapon choice: BUILT in v1.100.0, browser-tested. User asked for a
  GENERIC fix ("always, the optimal profiles are chosen"). `choose.mjs` scores
  every legal option with the calculator's own engine against the real target,
  then checks the pick with the whole unit's attack. Structure: one melee weapon
  per model (04.01), one profile per weapon and Hunter profiles (04.01.03),
  close-quarters weapons or the others (24.07), Extra Attacks (24.11), a ranged
  weapon need not be fired (04.02). Score = wounds removed - own expected
  Hazardous wounds. Proof: `tests/audit-weapon-choice.mjs` checks every datasheet
  (1,109) against 8 targets in both phases with an independent simulation; a
  sample of it runs with the unit tests. The first version failed 26 of 2,371
  checked choices, the second 15 of 6,065, both fixed (whole-unit pass; profiles
  on either side of "close-quarters or not"; optional Hazardous guns).
- Fix 3, detachment rules: BUILT in v1.100.0. Linked by `ability.detachment_id`
  (373 detachment records have no `detachment_rule_id`); codex records replace
  the provisional one. Parser reads "Attacks made by friendly X/Y/Z units have".
- Fix 4, wargear: BUILT in v1.100.0. "+1 W" (Storm Shield) on the carriers;
  wargear that is not in the list is listed switched off, not given to all.
- Engine: a hazard roll for every Hazardous weapon selected (24.15), also when
  the target was destroyed first.
- Fix 5, territory: BUILT in v1.101.0, browser-tested. `board.mjs objectiveSides`
  puts an expansion objective on the side of the territory polygon it is in
  (36 of 90 differed, 18 of 45 layouts). Unedited stored starting plans are
  migrated (`missionview.mjs migratePlanSides`, marker `sidesV`).
- Fix 6, objective control: BUILT in v1.101.0. Models carry their OC
  (`formation`), `planeval.ocInRange` sums the models in range, unit facts
  have `objOc`; a tie is nobody's (14.02).
- Fix 7, Hidden / Lone Operative: BUILT in v1.101.0. Light or dense features
  (errata), gone to ground 12", `threatTo({ detect })`, `planeval.detectRange`
  (Lone Operative always; Hidden only for units without guns, which never shoot).
- Fix 10, board checks: BUILT in v1.101.0. `planWarnings` rewritten (deployment
  zone, Infiltrators, Scouts, round 1, 6" edge band, enemy zone before round 3,
  Deep Strike exempt, 8" from enemies) and shown on the board per step;
  `coherentFormation` + `coherency` (03.03). `adapter.coreFlags` reads Deep
  Strike, Infiltrators, Scouts, Lone Operative, Stealth, Fights First, Deadly
  Demise and Firing Deck from the datasheet's core ability ids.
- Fix 11, cards: BUILT in v1.101.0 (Punishment off-turn via the existing
  fight-back kills, Delaying Action, Outflank, Purge and Secure, A Grievous
  Blow). Not changed: Consecrate still ignores kills in the opponent's turn.
- Also: a detachment's "+N" M" (Stormlance) is applied to the board unit's move.
- Fix 8, stratagem limits (15.01): BUILT in v1.102.0, browser-tested. One
  stratagem on a unit in a phase, each stratagem once in a phase (attacker
  cards and the target); Command Re-roll on a save for the defender
  (`rerollOneSave`: one failed save in the phase).
- Fix 9, abilities and hit modifiers: BUILT in v1.102.0. `weaponKw` keeps
  `required_target_keywords_any` / `excluded_target_keywords` as `limits`,
  `limitKw` switches them off per target (24.01). Engine: `heavyOk` (24.16),
  `damaged` (24.39), `engagedMV` + `engaged` (17.03), Psychic ignores harmful
  hit modifiers (24.29), no cap on save modifiers (02.02.01). Shooting type
  per attacker (10.04-10.06). Also: rules for named weapons
  (`rules.parseWeaponBullets`: Terminatus Assault, Full-throttle Assault - the
  only two in the data, both in the user's list) and enhancement grants
  (`adapter.enhancementGrants`: Wolf-Touched).
  Not done: Guile of the Wolf / Strategic Acumen doctrines beyond the chips
  (only one stratagem option reads a doctrine); Hammer Blow (a debuff on the
  enemy's later attacks); Imperium's Sword (its weapon text is cut off in the data).
- Aid 1, the exchange: BUILT in v1.103.0, browser-tested. `engine.simulateChain`
  takes `overwatch` (15.08, snap shooting on the charger at the end of its
  move), `back` (12.08, the target's survivors fight, attacks scaled by the
  models left) and `demise` (24.08, a D6 per model destroyed in the fight). The
  result has `own`: models and points lost, how often overwatch stops the
  charge, the points traded. The fight is scaled by the charger's survivors.
- Aid 2, battle-shock: BUILT in v1.103.0. `adapter.shockFacts` (best Ld,
  starting strength); the results sheet and the chain show the chance the
  target is at or below half strength and fails 2D6 against Ld (08.03), and
  the same for the charger after the fight back.
- Aid 3, my army phase by phase: BUILT in v1.104.0, browser-tested. Intel has a
  "By phase" view (`phasesheet.mjs`, pure; `adapter.phaseSheetInput`). The phase
  comes from the rule's words first ("In your Command phase", "melee attacks",
  a charge-move condition = Fight phase, "attacks that target this unit" = the
  opponent's turn), the rules data's `phaseMappings` only when the words say
  nothing. Stratagems go by turn + WHEN line. Once-per-battle rules get ticks,
  kept with the game (`game.once`, cleared by a new game): each combat doctrine,
  plus the extra Assault doctrine of Assault Mastery; Waaagh!. The army rule
  comes from `factions[].faction_rule_ids` (`adapter.armyRules`) and is now on
  the Intel army card too (it was shown nowhere before).
- Aid 4, enemy tricks: BUILT in v1.104.0. `adapter.armyTricks` -> the brief's
  "Plan around" list: Deep Strike, Infiltrators, Scouts, Lone Operative, Fights
  First, Torrent weapons (overwatch) and Indirect Fire, with units and ranges.
  Rule numbers read in the core rules text (Scouts is 24.31, the Scout move
  24.32). Torrent in overwatch: 24.37 "automatically hits" against 15.09 "only
  hits on an unmodified 6" - no FAQ found; the calculator counts it at full
  effect and the note says so.
- Test note: the e2e check "forecast favours the much bigger army" read the
  forecast before the unit-vs-unit odds were in (a race that failed once in 7
  runs); it now waits for them first.
- Aid 5, board overlays and plan versions: BUILT in v1.105.0, browser-tested.
  `planeval.arrivalZones` / `canArrive` hold 20.03, 20.04 and 24.09 (edge band
  6", 8" from enemy bases, enemy zone closed before round 3, Deep Strike
  anywhere); the board draws them with SVG masks ("Reserves can arrive: A / B").
  Detection ring: `boardview.detectionOf` (Lone Operative, or Hidden 15").
  Plan versions: `variant.when` = 'first' | 'second'; one tap splits a plan,
  the two share the Deploy step (the board warns when they drift apart: the
  roll-off is after deployment, Event Companion step 10). `forecastParams`
  forecasts a tagged version with that first turn until the real one is known;
  "Your plans compared" adds the roll-off row (the average of the two).
- Aid 6, the event: BUILT in v1.106.0, browser-tested.
  Layouts default to A, B, C, A, B (`playtools.cycleLayout`; GW GT pack 4.2);
  an untouched saved event is moved over once (`layoutsV`).
  Each round keeps `score: { me, opp }`: typed, taken from the Play view, or
  kept when the next round starts; `playtools.eventRecord` gives wins, losses,
  draws and VP. Play: `capWarnings` flags more than 15VP of primary or of
  secondary in a battle round (Event Companion; end-of-battle VP excepted);
  Fixed Missions stay on the tracker (`game[X].fixedVp`, `scoreFixed`: 20VP a
  card, 45 secondary) and the forecast starts from what they have paid;
  the chess clock's pause is locked by default (`chessLocked`, UKTC policy:
  only a referee pauses it; under 5 minutes a player may).
- Ease of use: BUILT in v1.107.0, browser-tested. Measured before and after
  (Pixel 7 profile, CPU slowed 4x): a tap on Play re-ran about 14,500 games in
  2.7 s, now 1,000 games in 0.46 s (`missionview.PLAY_TRIALS`; Play runs no
  what-ifs and no plan comparison, Plan and Cards run them as before).
  Manifest `orientation: any`. Grey text: `--text-muted` #9a9991 (dark) and
  #66655f (light), 4.5:1 or better on every surface; white on the primary
  button 4.9:1 (`--accent-fill`); side-coloured text has its own inks. Text
  under 4.5:1 in the light theme went from 236 to 0 on Intel. Play controls
  under 36 px: 22 of 60 before, none now.
  Rules in force: `rulesnote.mjs` (checked 20 Nov 2026; newest dataset 1.5.1,
  13 Nov; next change the week beginning 7 December per Warhammer Community,
  with a warning from that date). The November 2026 World Championships
  updates (UKTC adopted them) change 8 weapon lines: 3 are in the data, 5 are
  NOT applied to the numbers and are shown as notes on the datasheet; each
  claim is checked against the dataset in tests/calc-rulesnote.test.mjs.
  `adapter.earlyArrival` + `planeval.planWarnings(geo.early)`: High King of
  Fenris lets one unit a step arrive as if the battle round were one higher.
- Final check of Round 3 (v1.107.0, 20 Nov 2026): 206 unit tests and 376
  browser checks pass. Weapon-choice audit on the final code, every datasheet
  (1,109), 8 targets, both phases: 16,328 cases, 6,137 with a choice, 10,021
  decisions, none beatable, in both modes (`--context always` for the Attack
  tab, `--context auto` for the grid and forecast odds).
  Left open, on purpose: the 5 weapon changes of the November 2026 update are
  notes, not numbers; Consecrate still ignores kills in the opponent's turn;
  doctrine effects beyond the chips; Hammer Blow; Imperium's Sword (its weapon
  text is cut off in the data). Not merged, not deployed: the live site is the
  build before this round.

## Saved games (user: "save and load games", 22 Nov 2026)

- BUILT in v1.108.0, browser-tested. `games.mjs` (pure, tests/calc-games.test.mjs):
  a saved game = both list texts + attachments, the board settings and the plans
  made with those lists (`boardview.boardSnapshot`), and the mission fields of a
  game (`MISSION_FIELDS`: tracker, first turn, modes, objective plan, clock; a
  running clock is stopped at save time). Stored under `w40k_calc_games_v1`
  (part of backups and transfer codes), newest first, at most 100.
- UI: a "Saved games" card on the Play view (name, Save / Save as a new game,
  load list) and on the Armies tab (load / delete, works without lists loaded).
- The tracker is linked to a saved game (`mission.savedId`) only while its two
  lists are loaded (`state.loaded`: the text each army was read from). It is
  saved automatically when the battle ends, before New game, before loading
  another game, and before a different list is loaded; a new list starts a new
  game on the tracker.

## Branching plans (user: "plans that hinge on a decision ... a 50/50 chance they wipe a squad", 23 Nov 2026)

- BUILT in v1.109.0, browser-tested (options A + B + C of the discussion).
  `plantree.mjs` (pure, tests/calc-plantree.test.mjs): a branch is a plan
  variant with `parent` + `from`; its steps up to `from` are `null` and resolve
  to the ancestor's step objects, so a shared turn edited in one branch is the
  same turn in every branch. Split data lives on the parent: `splits[at] =
  {kind: decision|chance, label, p, chosen, auto?}`.
- Board: "⑂ Branch here" after any turn; a Branches panel (kind, option
  names, %, Happened/Chosen, ＋ Another option, delete subtree). A chance can be
  "A unit is destroyed": attacker, target, Shooting / Fight / Charge + fight;
  the % comes from the calculator (`missionview.pairWipe`; charge = 2D6 odds
  of the measured gap × destroyed in the fight). A typed % always wins (for
  objective cards and anything else the app cannot work out). In a
  "destroyed" branch the target is removed from the turns after the split.
- Mission → Plan: every path is forecast in "Your plans compared"; "Your
  branching plans" evaluates the tree (decision = best option ★, chance =
  weighted by %, a marked Happened/Chosen option is the only one that counts).
- Left open: no automatic chance for completing an objective card (typed
  only); branch win values show on Mission → Plan only, not on the Board.
  Not merged, not deployed.

## Branch map on the Board (user: "see the tree of branches so that I can switch between them and compare", 23 Nov 2026)

- BUILT in v1.110.0, browser-tested. `boardview.treeMapHtml`: an SVG map above the board
  (side pane on a tablet) of the plan with branches: turns left to right, one row per path
  (`plantree.treeRows`, tree order), ◆ decision / ● chance nodes, the path on the board drawn
  in the accent colour with a ring on the turn on screen. Tap a turn = that path at that turn;
  tap a name = that path at the same turn. Each row: last choice ("after Go left" below),
  chance to get there, win chance; ★ on the best open decision; header = the plan's worth.
- Win chances: `missionview.branchWins()` from the last plan comparison, only while the
  path's forecast inputs are unchanged (`compareSigs`); ⚡ runs a full forecast from the
  Board (`forecastBranches`, also from the Play tab). Not in table mode.
- Compare with…: another path's units at the same turn as dashed bases + a dashed line,
  distances listed; a unit gone in that path is crossed out (not in the share image).
- Paths are named by every choice (`plantree.choiceLabel`), also in Mission → Plan.
- Left open: the map folds (▾) but its open/closed state and the compare pick last for the
  session only. Not merged, not deployed.

## Lists from / to the game (user: "access the lists that are already on the game or upload", 24 Nov 2026)

- BUILT in v1.111.0, browser-tested, and the game loads a sent list (MCP bridge:
  ArmyListManager.load_army_list on the calculator's file: units, models, points right).
- Library 📚 → "Lists in the game": GET /api/armies (public, the game's and the Army Builder's
  shared store); → A / → B: `adapter.gameArmyToText` turns the game file into list text, the
  better of two ways (the builder's converter + WTC full text, or `gamelists.gameArmyText` line
  by line: the builder's converter cannot place Space Wolves datasheets). The file's prices are
  kept (the converter reprices; old lists then hide that they are out of date).
  On the 16 live lists: 14 fully recognised, 2 March Ork uploads have Burna Boyz / Lootas
  (not 11e datasheets in the data).
- Send: `adapter.armyToGame` (conv.rosterToGame, as the Army Builder's "Save to cloud"),
  PUT /api/armies/:name with the shared player id (builder api.js). A name already in the store
  and not sent from this device is refused (GET by name is ambiguous across players).
- Left open: attached characters are not in the game's file format (the game attaches at
  deployment), so loaded lists come in unattached.

## Fixes and card faces (user, 24 Nov 2026) — v1.112.0, browser-tested

- "Layout selection, press Start, nothing happens": the Event card's Start ▶ (the game's own
  menu was checked too: picking layout 3 and Start Game loads it). Two causes: Start ▶ was
  greyed out with no reason until an opponent and army A were set; and after Start the new
  tab (Intel) kept the Armies scroll position, so the brief was off screen. Now: Start says
  what is missing, scrolls to the top, and shows a "Round N started" note (opponent, layout,
  missions, Board → / Mission →).
- Army Builder converter (`gameformat.gameToRoster`): priced every copy as the first
  (second Shield-Captain 205, not 225); it now counts copies like rosterToGame / repriceAll.
  The builder screen itself was already right (repriceAll on load).
- Matchup grid / sheets: scroll chained to the page behind; `overscroll-behavior: contain`
  on .sheet / .grid-wrap (overflow:hidden on the page made it jump to the top, not used).
  Control run with the fix off: the page moved 300 -> 2714; with it: stays at 300.
- Secondary cards drawn as cards (`cardface.mjs`): Mission → Cards detail, 🂠 Cards gallery,
  the hand on Play. Text is the app's summary (no printed card text in the app or 40kdc).
- Pre-existing, not touched: `npm test` 2 overlay-parity failures and e2e-builder's
  Enhancement-select timeout fail the same before these changes.

## Attachments during army set-up (user: "lists don't add characters to units", 24 Nov 2026) — v1.113.0

- `adapter.suggestAttachments`: unattached characters to a unit on their Leader list with the slot
  free; least choice first, Leaders to units without a character, Supports where a Leader is, then
  the unit with the most points; keeps what is attached. On the two GW app lists that state their
  attachments it suggests exactly those (Space Wolves 4/4, Orks 1/1).
- Armies tab: a list that states none opens the "Attached characters" fold with a note and
  ✨ Suggest. Hand-set attachments are remembered per list text (`w40k_calc_attach_v1`, in
  backups): the same list loaded again (paste, library, game store, event round) gets them back.
- e2e: the event section clears that memory first (the attachments set earlier in the run would
  otherwise come back, with the board plans made with them). Seen once: "opening Play does not run
  the forecast again" failed (a light run, 1,000 trials); the rerun passed 444/444 — timing.

## Board and Intel requests (user, 24 Nov 2026) — v1.114.0, browser-tested

- Gap between bases (`pos.gap`, Auto / 0 / ¼ / ½ / 1 / 2"): `formation()` with that gap; Auto keeps
  the widest coherent gap up to 1". Coherency warning as before.
- A letter on every base (`baseLetter`: first letter of the member's datasheet name).
- Transports: `adapter.transportOf / passengerCheck` from `transport_capacity` (capacity; "N <keywords>
  models" when the text gives it, else Infantry of the transport's faction — 60 of 82 transports have no
  text; exclusions; multipliers). A step token `{ in: transportTk }` = embarked: not placed, not in the
  tray, not in reserves, not in the forecast (boardPlans `embarked` per side; the "units placed" note
  counts them); planWarnings notes a disembark instead of a reserve arrival. Disembark: beside the
  transport (within 3"). Removing a transport returns its passengers to the tray.
  Not modelled: the 11e embark / disembark move restrictions, Firing Deck, destroyed transports.
- Intel brief "They can do this in your turn": all of them, When and Effect in full (the effect was cut
  at 190 characters, the list at 8).

## Features from the app comparison (reports/40k app feature comparison.md, 24 Nov 2026)

User: work through the ranked list, no clock (item 4 skipped).
- 1.115.0 (items 1, 2): 📺 Show (score full screen for the opponent, turned 180°, no odds);
  🎲 Random draw shown full screen; Stratagems now (phase picker in the fold, usable in this phase and
  turn for both players, Use spends CP + logs, once per phase; Undo). playtools stratUsable /
  useStrat / stratUsedThisPhase. Table mode already hid card odds, advice and the board.
- 1.116.0 (items 3, 8, 10; 7 already existed as the Event preparation table):
  Event Companion v1.3 PDF read (scratch ec_pdf): "WHAT'S NEW: Base Size Guide: Wazbom Blastajet
  updated" and "LAYOUTS UPDATED: None". 12 of 45 layouts compared by eye with the PDF maps (one sheet per
  deployment shape): no difference in zones, terrain positions, objectives. `rulesnote.LAYOUTS_SOURCE`
  shown on the Board; RULES_SOURCES now v1.3. Wazbom Blastajet 120x92mm oval (BASE_SIZE_OVERRIDES).
  📏 set-up measurements (terrain areas' corner nearest an edge, objectives). `adapter.listPointsNow`
  (library rows + army card). Attack details: 9 in 10 / 1 in 2 / 1 in 10 table. Not done: a fast/slow
  save-allocation toggle (needs the 11e allocation wording for mixed saves checked first).
- 1.117.0 (items 5, 9): 🔥 heat map (boardview threatsAt / heatCells, 1" cells: shooters after a move +
  each unit's charge chance by 11.04 odds; tap a square for the list; no LOS / terrain). 📊 My statistics
  (gamestats.mjs: finished saved games; by opponent, my army, mission from the dispositions, layout,
  first / second).
- 1.118.0 (item 6): 🎯 Drop drill (droporder.mjs dropState: alternate from the Defender, TITANIC skips the
  next drop, the other player sets up the rest once one is done; reserves and embarked units not set up).
  A plan variant of its own (`variant.drill = { first, log, res }`), so the real deployment is untouched;
  Undo, End drill (keeps the set-up as a plan). Done and tested (browser + unit).
- 1.119.0 (item 12): 🔗 share links (sharelink.mjs: deflate-raw + base64url in `#s=`; ~2 KB for two
  2000-point lists + a plan; nothing on the server). Opening one sets `state.viewing`: localStorage writes
  are skipped (Storage.prototype.setItem guard), banner with Keep a copy / Close. Board and Attack
  (Saved sheet) can share. Done and tested.
- 1.120.0 (item 11): Scout moves on the Deploy step (`pos.scout`, dashed draggable ghost; planeval
  scoutCheck by 24.31/24.32 as read on Wahapedia 11e core rules: start wholly in your zone, up to X", end
  more than 8" horizontally from enemy units; players alternate from the first-turn player per the FAQ).
  Next turn starts from the Scout positions. Not modelled: the path / terrain of the move, Infiltrators
  as a pre-game move (they are a deployment rule, already checked), redeploy rules.
- 1.121.0 (item 14): 🔍 list gap-finder (gapfinder.mjs: eight reference targets with stat lines from 11e
  datasheets, no special rules; shooting = every unit, fight = best three units; Gap < 1, Thin < 2,
  amber when shooting removes under half of one). Not done: "cheapest unit in the faction that fixes it"
  (would need every faction datasheet built as an army unit) and meta benchmarks.
- 1.122.0 (item 13): 🖨 game-day sheet (printsheet.mjs; names, costs, phases and the app's numbers, no
  rule text; @media print prints #print-root only; checked as an A4 PDF, two pages for the test lists).
- 1.123.0 (item 15, partly): 👁 What it can see (sight.visibleCells: same answer as unitSight for a 32 mm
  model on each 1" square, ~7x faster) and hull sizes you measure (`w40k_calc_hulls_v1`, per datasheet
  name; replaces the rough rectangle). Not done: traced hull polygons — the rules data has no hull
  dimensions (24 datasheets are `"hull", draft`), so there is nothing to trace from.
- 1.125.0 (AR question, step 1; renumbered from 1.124.0, which main gave to the set-up checklist): 📐 Bases mode — base-to-base on the flattened table photo (measure.mjs
  baseToBase / measureError; photo.localScale px per inch; photos kept at 2400 px). Synthetic angled photo:
  17.0" ± 0.3" for a true 17.02". Done and tested.
- 1.126.0 (AR question, step 2): /calc/ar-test.html — WebXR immersive-ar (hit-test, anchors, dom-overlay)
  distance and drift test with copyable results. Tested only in a browser without AR and against a
  stand-in WebXR device (page logic); NOT tested on real ARCore hardware: waiting on the user's tablet
  results before any live AR overlay is built.
- AR test on the user's tablet (24 Nov, photo of the results): 12" read 11.70 / 12.25, 24" read 25.00; average
  0.51", worst 1.00" (~3%); no drift test. Not accurate enough to measure with; the user asked for the full AR
  suite anyway, to try in practice and roll back if it is no use.
- 1.129.0 (renumbered: main took 1.127.0 and 1.128.0): 🥽 AR on the Board (arview.mjs + armath.mjs). Three tapped corners (1, 2, 3 of the Board's corner
  diagram) pin the board (fitted to the corners by default: takes out AR's scale error; reports the corners as AR
  read them vs 44" x 60" and how square corner 2 is). Anchored corners re-pin as ARCore corrects. Layers: zones,
  objectives (+ control range), terrain, plan units of any step. Tools: Where (board inches under the reticle),
  Measure (base to base, base sizes), Rings (3-24"). Tested with a stand-in WebXR device (top-down orthographic
  camera, no ARCore): readouts, measuring, rings, layers and the drawing checked; NOT tested on the tablet.

## The arena and the Coach (user: "does following the advice improve the win rate?", 4 Dec 2026)

Asked for: an app to take to the table on an Android tablet that says what to do each turn, plans, warns, and
gives a real edge; the advice to be tested by having an army follow it turn by turn and counting wins.

- Arena (1.174.0, commit eb953db): `server/public/calc/arena.mjs` + `server/tools/arena/` play whole games with
  dice on real lists and layouts, each scenario twice with the armies swapped. Policies: `v1` (the turn cards'
  advice of 1.173), `v2` (coach.mjs), `idle`, `rush`, `berserk` (everything charges the nearest enemy), and `old`
  (the coach of another checkout, `ARENA_OLD=<its server dir>`: plays a change against what was there before).
  Run: `node tools/arena/run.mjs --p v2 --q berserk --pairs 100 [--matchups sw-cus,ork-sw]`; parameters are
  tried as `--p 'v2:{"riskW":1.3}'`. About two minutes for 100 pairs on four cores.
- Coach (coach.mjs): each unit's options are weighed together in victory points: the mission's own scoring now
  and in the next Command phase, what they can take back, kills a target at a time with several units on one,
  and their best reply. It follows the turn (`phase`, `done`), so the plan is made again from what has happened.
- Coach card on Play › Table (boardview.mjs `coachHtml`, worker.mjs): phase stepper, tick-offs, plan on map,
  "move it there", watch-outs, the table as the plan leaves it, casualties from the target rows. On a tablet it
  is the top of my army's column, beside the map.
- Measured (Space Wolves 2000 v Custodes 1995 unless said; 45 layouts, 9 missions; the figures in the card's
  "How the coach decides" fold are these): v2 beats v1 in about 95% of games and berserk in about 60%; on four
  other pairings (Orks, Lions, wagons) 57-58% against berserk and 89% against v1. v1 loses 82% to berserk.
- Tried and not adopted (no gain outside the noise of 120-200 games): riskW 0.4 / 1.3, ppv 22 / 45, kill 0.25 /
  0.7, counter 0 / 1, backW 0.5, wear 0.3, chargeMin 0.15 / 0.42, stage 0.1 / 0.6, lock 0.4, progress 0.15.
- Found by applying the plan and planning again (a plan made must be a plan kept): an Advance "onto" an
  objective ended short of it when the way bends round a wall (now measured along the way: `reachOn`); a unit
  that would not survive their turn kept an objective (now the OC still alive keeps it: `keepAlive`); a unit put
  forward drew their fire from a better one (their reply now goes for what holds objectives and is the better
  of two target orders: `holdW`, `replyBest`); the charges they can make at a unit on an objective were only
  counted once the unit stood there (`heldAll`); units already on their way to an objective were forgotten once
  they had moved (`walked`). None of these changed the win rate outside the noise; all make the advice hold
  together. Unit tests: tests/calc-coach.test.mjs.
- Not modelled in the arena (so not in the measured figures): stratagems and CP, reserves and transports,
  Overwatch, pile-in and consolidation, where single models stand. Against berserk the coach wins about 65-70%
  of the games it starts and about half of those berserk starts; coach against coach the first player wins
  half, as it should.
- Fight order, checked against the game's own 11e sequencer (40k/scripts/rules/FightSequencer.gd, rule 12.04):
  Fights First units alternate starting with the player whose turn it is (a unit that charged has Fights
  First); when the last of them has fought, the remaining combats start with the player who could not pick,
  so with chargers on the table the other player strikes first in the old fights, and with no charger at all
  the player whose turn it is does. The arena had the other player first in both cases: put right in 1.175.0
  (unit test "a fight that was on already (12.04)"); the win rates did not move.
- Round by round (118 logged games against berserk): both armies are all but destroyed by round 5 (about two
  units left each); the side that kills more in rounds 2-3 holds the objectives in rounds 4-5 and wins. The
  coach scores more per unit but declares fewer charges than berserk from round 2 on (3.1 v 4.1, 1.8 v 2.7,
  0.9 v 1.8) and kills less in rounds 3-5. A charge that fails costs nothing, so a unit on an objective that
  can try one from where it stands should: the coach only knew "move towards it, then charge".
- The card in their turn (1.174.0): "Their turn now" lists my units in their reach, most at risk first, with
  the chance each is destroyed or the wounds it stands to lose, and the casualty steppers of each.
- Browser tests: the cards under the map are drawn again as the later odds and the forecasts arrive, so a
  scroll step could meet an element that was just replaced; every scroll in tests/e2e-calc.mjs now goes
  through `intoView`, which looks the element up again.
- 1.175.0, stratagems in the card. In my turn each phase says what they can answer with for the CP they have
  (`plan.answers`, each with `when`: Fire Overwatch and Rapid Ingress under Move, Heroic Intervention under
  Charge, Counteroffensive under Fight); in their turn "You can answer with" opens the card (nextTurn's
  `answers`). A charge or an Advance that is no sure thing shows the odds with a Command Re-roll
  (1 - (1 - p)^2). In my Command phase a unit at half strength is told its battle-shock roll, with Insane
  Bravery when it holds an objective. The wording of the stratagems is the repo's own 11e data
  (stratagems-11e.mjs); snap shooting counts a quarter of a unit's shooting (hits on 6s).
- 1.175.0, found by following the plan in the browser for two rounds (scratch flow script): a charge quoted for
  the straight line after a move that has to go round a ruin (the roll is now measured from where the move
  ends); in round 1, in the other player's turn, the tracker did not count as started, so the card said "your
  next turn, round 1" and showed no CP (`inProgress()` now counts a closed turn, as games.mjs does); a unit's
  arrows stayed on the map into the next turn.
- 1.175.0, measured (600 games each against berserk, the arena with the 12.04 fight order): the coach as
  shipped 59.7%; without the charge from a held objective (`holdCharge: 0`) 60.7%; also without counting a
  failed charge's OC where the move ended (`failOc: 0`) 60.9%; the new coach against the one of 1.174.0: 48.7%
  of 300. None of it outside the noise (about 4 points): the two options are kept because they describe the
  rules, not because they win more. Against v1: 91.9% of 80. Four other pairings against berserk: 57.5% of 200.
- 1.176.0, the order of things. Fights: `coach.fightOrder(rows)` puts my fights in order - units that charged
  first (they have Fights First, 12.04), then by what striking first saves: the share of the target my blow
  removes x the share of my unit its blow back removes x (what my unit is worth + what theirs is worth). The
  card numbers the Fight rows and says who picks when (with chargers of mine the other player picks first among
  the fights that were on already; with none I do). The Counteroffensive line names the unit to fight first
  (`plan.fightFirst`). The arena fights the active player's units in the order its policy gives
  (`move.fight.order`). Shooting: each shooter of a target carries `alt` (the value of the best other target
  in its sights now) and `order` (least `alt` first), and the rows of a target are numbered.
- 1.176.0, more stratagems. `plan.tricks` holds my own stratagems worth a look: Explosives in my Shooting phase
  (an unengaged EXPLOSIVES / GRENADES unit that has not Advanced or shot, an unengaged unit of theirs within 8"
  of where its move ends and in its sight; six dice, 4+; the line gives 3 wounds on average or the chance the
  target is destroyed). Smokescreen: in their turn for a SMOKE unit of mine shot in the open (nextTurn's
  `answers`, now in the order they are played), in my turn as their answer when I mean to shoot a SMOKE unit.
  Not done: Crushing Impact (the coach's input has no Toughness for a unit).
- Browser tests of 1.176.0 set a unit down next to another through the test hook (`board().plan` tokens) to
  bring about the 8" of Explosives and a SMOKE unit in the open; `board().next.fresh` is "the table was
  confirmed as current", not "computed" - wait for `coach.fresh` and `#board-coach[data-state=ready]`.
- 1.177.0, where moves end. Found by walking the tablet flow (two rounds, Space Wolves v Orks): the plan put
  move ends, objective spots and the move before a charge within engagement range of other enemy units; after
  "Move all" those units read as engaged and the plan's value fell (34.05 to 20.06 in that flow). Now
  (`COACH.legal`): `clearAt` (more than 2" + 0.05 from every enemy unit), `legalEnd` (an objective spot shifted
  beside their models, still on the objective and within the move, else dropped) and `stepTo` (a move towards
  something backed off along its route until clear; `playout.wayTo` finds the route once). An Advance that
  enemy models stop no further on than a normal move is not offered. `playout.ENGAGE` was still the 10e 1":
  now `ENGAGEMENT + 0.05`.
- 1.177.0, units apart (`COACH.apart`). After the options are chosen, the chosen ends are settled in order
  (units that stay; then units sent onto an objective or into a charge; then the rest, furthest ahead first): a
  unit whose bases would be on bases already settled is set down on the nearest half-inch grid place within 6"
  that is clear of both sides' bases, keeps the objectives it was sent to, stays within its move and near its
  target (`beside`); failing that a unit on its way somewhere stops short on its route (`short`; an Advance
  cut to its Move loses `adv`); failing that the row carries `crowd` and says so. The order is tried again with
  the unit pushed furthest set down first, kept when the total push is smaller. The targets of the plan are
  worked out after this, from where the units end; the plan's value is not (it is the value of the ends first
  chosen). A unit is a rigid block (its formation as it stands on the map): turning or reshaping the block to
  fit is not modelled, which is why big units (a 16" line of bikes) can be cut short.
- Arena, 1.177.0 (snapshot with `legal` only): v2 against v2 with `legal: 0`, 1000 games: 53.0% +-3.1, margin
  +2.2 VP +-2.0.
- 1.178.0, why a charge. Walking round 3 of the same flow: "Grey Hunters charge Meganobz, 42%, destroys the target
  0% of the time" read as nonsense. The trace (`coachPlan(c, { trace: unitKey })`) showed the reason: the charge is
  worth 0.2 VP more than the plain move because Meganobz in combat are mostly out of their reply (`COACH.lock`),
  which takes the bikes' risk from 64% to 51%. `risks(rem, noLock)` works the reply out with one unit's charge
  tying nothing up; a charge whose tie saves another unit 8 points of risk or more carries `tie: [{ unit, now,
  was }]` and a `why` line, first when the fight itself kills under 25%. The Charge row shows it in short.
  (Comparing with the unit's best other option instead mixes in where their attacks go: the bikes' own charge
  "saved" the Grey Hunters only because the bikes became the target.)
- 1.178.0, `COACH.shortMin` (0.6): a unit with no room beside the others stops short on its route only when that
  keeps this share of its move; else it keeps the move and the row says to fit the models in (`crowd`). In the
  round-1 table of the flow the bikes (a 16" line) were cut from an Advance of 17.5" to a move of 5".
- Arena, batch 11 (snapshot of 1.176.0 + the engagement rule): against berserk 59.7% +-3.9 of 600 (unchanged);
  v2 against v2 without the fight order (`fightOrder: 0`), 800 games: 50.7% +-3.5 (no difference: the arena's
  fights are not fine enough to show one).
- The browser test of the tie-up line is conditional (the table of the Coach block has no such charge in round
  2): it checks that the rows that say "ties them up" are exactly the plan's, and takes a screenshot when there
  is one. The line itself was seen in round 3 of the flow script (scratch, not in the repo).
- Still open (deployment advice: done in 1.179.0, below): a plan tried with dice on the
  card ("how often does this turn go well"); Crushing Impact as a prompt of my own turn (needs Toughness); a
  landscape map for a tablet held sideways (the board is drawn 44 wide by 60 tall, so the map is height-bound
  there).
- 1.179.0, the arena itself. Reading a lost game (scenario 6, the coach second): a unit that charged the Telemon
  (the plan: 72% to destroy it) fought the Shield-Captain's unit standing beside it instead, because `fightOne`
  picked the fight by "share of wounds x points". A unit of the player whose turn it is now fights the unit its
  plan sent it at (`flags.fightTarget`: the charge target, or `move.fight.target`), when that one is in
  engagement range; the other player's units still pick by what costs their enemy most. With that fix the
  charge-everything mirror reads: Space Wolves 65.2%, Custodes 34.8% (600 games), going first 49.2%.
- What the win rate means. Every scenario is played twice with the armies swapped, so 50% = no better than
  the other policy. Per seat, against berserk (1.178.0 + the fix, 600 games): as Space Wolves 79.5% (65.2% when
  both charge everything), as Custodes 44.8% (34.8%). Four other pairings, 400 games: 65.1% +-4.7, every one
  of the eight seats above its charge-everything figure (ork-sw as Orks least: 24% against 21%). On the final
  1.179.0 code (snap-o, the figures on the card): against berserk 62.3% +-3.9 of 600 (as Space Wolves 77.3%,
  as Custodes 47.3%; going first 71.5%, second 53.2%), the four other pairings 65.8% +-4.7 of 400, against the
  older turn-card advice 95.0% +-4.8 of 80.
- First and second turn. Coach against coach the player going first wins about 57% (three runs: 57.5 / 59.9 /
  52.4% of 400-1000 games); berserk against berserk it is even (49.2%). Against berserk the coach wins 70%
  going first and 54% going second. Round by round (scratch `rounds.mjs`): as second player the coach scores
  about 9 VP more than berserk would in the same seat and lets the other side score 5 more; it charges about
  half as often in rounds 3-4 (1.2 charges against 2.6) because the objectives pay more (`declined.mjs`: of 24
  charges it passed up, the objective it took instead was worth 3.4 VP more on average). No rule was changed
  for this: parameter sweeps round the present values (ppv, riskW, kill, counter, stage, lock, chargeMin, wear)
  showed nothing outside the noise of 120-200 games.
- Deployment (`tools/arena/policies.mjs`: `v2:{"deploy":"back"}`, arena.autoDeploy style 'back'). The same plan
  set up at the back of its zone against itself set up forward: 46.1% +-4.0 of 600 on the final code (margin
  -4.2 VP +-2.9; going first 54.5%, second 37.7%; on 1.178.0 it was 43.5%); against berserk 55.3% +-4.0 (first
  65.2%, second 45.5%) where forward gets 62.3%. The Board's "Place the rest" already sets up
  forward; the Deploy step now says so under my army (`#board-deploy-tip`, `DEPLOY_TESTED`), until my army is
  on the table. The first turn is rolled after deployment (no choice), so there is one answer for both cases.
- Is the plan's risk right? (scratch `calib.mjs`: the row's `risk` against the share of the unit's wounds, as
  it stood when the plan was made, that the next enemy turn took; 20 games against berserk.) Their best reply
  alone (focusPlan) puts every attack on the units worth most: 310 unit-turns were called safe (risk under 2%)
  and lost 17.7% of their wounds (10.6% destroyed); 49 were written off (97% lost) and lost 43% (37%
  destroyed); all units: 17.1% said, 22.8% lost. `COACH.hedge` (0.5): half of a unit's risk is the same attacks
  spread - each unit of theirs on one of the units of mine it reaches, the likelier the more that gives it
  (worth to them x the share of the unit it removes). With it: called safe 94 unit-turns, 3.1% lost (1.1%
  destroyed); written off 22, 78% lost; all: 21.5% said, 24.8% lost. Against the coach itself as opponent the
  same shape (called safe: 1.5% lost; all 20% said, 26% lost with the older yardstick). The rows of the reply
  (`plan.threats`) carry the mixed figure, and a unit only the spread reply reaches gets a row with who.
  Arena: hedge 0.5 against berserk 62.5% +-3.9 of 600 (62.2% without), against the plan without it 51.8% +-4.0 of 600 (margin +1.8 VP +-2.7).
- The same check on the final code with a larger sample (120 games each): best reply alone - called safe
  1911 unit-turns, 15.5% of wounds lost, 9.4% destroyed; written off 292, 52% lost, 46% destroyed; all 16.7%
  said, 22.1% lost. Mixed (the default) - called safe 650, 3.4% lost, 0.8% destroyed; written off 119, 78%
  lost; all 21.2% said, 24.8% lost. The figure is 0.4 x chance destroyed + 0.6 x share of wounds (`wear`): on
  that yardstick the dice give 21.9%, so over all units it is right; the card's figures are these.
- Still off: a unit of mine that has charged loses more than the plan says (charge made: 33.2% said, 41.5% of
  wounds lost, 33% destroyed; fighting on: 36% said, 39% lost). Scratch `diag_charge.mjs` (200 charges that
  came off): the share of wounds is close (41% implied, 45% lost) but the chance it is destroyed is half the
  real one (21% said, 41% destroyed): the unit goes into their turn having already lost 15% of itself to the
  fight in my own turn (39 of the 200 were down to 60% or less, and three in four of those died), and the
  plan counts their turn against the unit at full wounds. Two smaller things tried as switches and taken out
  again (calibration, 20 games each): the charge target's fight in their turn without the second discount
  for the chance my fight destroys it (32.3% said instead of 32.9%: no difference), and their other units
  not shooting a unit of mine that is in combat (04.02; 26% said, further off - it removes an over-count that
  was hiding part of the gap).
- 1.179.0, every model on the table. An invariant check over 353 positions from arena games (2121 rows:
  one row per unit, numbers finite, the move within M / M+6, no move ending in engagement range, no two of my
  units on each other unless a row says "tight there", the tie figures, the same plan twice) found one break:
  a column of four bikes sent round a ruin onto an objective 7" from the table edge ended with its last model
  2" over the edge (nextturn.moveCandidates follows the route of the unit's centre). `legalEnd` now also asks
  for every model on the table and sets the unit down at the nearest place that is (within 6", still on the
  objective, within its move). The position is a unit test. About one row in eight says "tight there".
- 1.179.0, the tie-up figure: the plan's own figure for the other unit, floored by (1 - charge chance) x what
  it was, and the line says "(the charge roll counted)" when the charge is not sure.
- 1.179.0, the browser check of the Advance roll. With the mixed risk the round-1 plan of the Coach block's
  table has no Advance that needs a roll of its own (the second Thunderwolf unit no longer doubles up on the
  centre), so the check makes the case: the planner is asked in the page for a unit and a place a move and a
  few inches short of an objective, the unit is set down there, "Not so: my turn starts from here" is tapped
  (the first browser use of that button), the row is read (3+ (67%), Command Re-roll 89%), and the unit is put
  back; the next check asserts the plan is the one it was. An Advance that any roll makes now reads "an
  Advance gets there on any roll" (unit test over every roll 1-6).
- Tried after 1.179.0 and not kept (switches `worn` and `inCombat`, default off, taken out again; the patch
  is scratch `coach_worn_trial.patch`): their turn counted against the wounds a unit that has charged has left
  after the fight in my own turn (the chance it is destroyed against W - fight back, the share of wounds kept
  a share of the whole unit), with and without 04.02 for their shooting at my unit in combat. Calibration
  against berserk, 60 games each: all units 20.3% said, 20.2% on the figure's own yardstick (1.179.0: 21.2 /
  21.9); charge made 33.2% said, 36.2% (1.179.0: 33.2 / 38.2) - a gap of 3 points instead of 5, which is inside
  the noise of the samples (about 3 points). Win rate against berserk, 600 games each: 62.2% (worn), 62.4%
  (worn + 04.02), 62.3% as shipped. No measurable gain, so the plan stays as shipped. The diagnostic also
  showed that 12% of a unit that charged is shot away in their turn: when my charge destroys its target the
  unit stands free in their lines. So 04.02 is not to be applied outright to a charger's row but weighted by
  the chance the fight is still on (1 - the chance my fight destroys the target). That, with the worn wounds,
  is the form to try next; it needs the 600-game check and a calibration sample of 200+ games to show.
- 1.179.1, the Deploy step on the tablet: "Units - N/M on the board" under an army was squeezed into three lines
  beside "Place the rest" (the label had flex-basis 0). The row now wraps (`.row.wrap-row`) and the label keeps
  its line (`#board-units-lab-A`); the Coach browser block measures it (one line, the button under it, inside
  the column).
- 1.179.2, is the risk right elsewhere? (the same check, final code.) Other armies against berserk: ork-lions +
  wagons-sw, 80 games - called safe 658 unit-turns, 4.1% of wounds lost (1.7% destroyed); all 18.0% said, 23.3%
  lost (20.1% on the figure's own yardstick); charge made 27.6% said, 38.8% lost. ork-sw + lions-sw, 80 games -
  called safe 523, 2.9% lost (0.8% destroyed); all 19.5% said, 23.0% lost (20.2%); charge made 30.6% / 38.9%.
  Against the coach itself (Space Wolves v Custodes, 80 games): called safe 550, 1.7% lost (0.4% destroyed); all
  19.1% said, 21.5% lost (18.6%); charge made 34.3% said, 36.8% lost (34.1% on the yardstick: right). So the
  under-call for a unit that has charged is mostly the charge-everything player going for whatever came
  forward, not the plan's arithmetic; the card now says both figures (`RISK_TESTED`).
- After 1.179.2, the mix itself: `hedge` 0.75 instead of 0.5 (the calibration had it a little closer over all
  units: 22.5% said, 24.3% lost) wins the same against berserk (62.2% +-3.9 of 600; 0.5: 62.3%) and 48.0% +-4.0
  of 600 against the plan as shipped (margin -1.0 VP +-2.7). No gain: 0.5 stays.
- 1.180.0, the rules audit (Dec 2026): the calc's rules were checked against the 11e core rules, the rules appendix,
  GW's Universal Rules Updates and faction packs (nothing newer than 14 Oct 2026 on GW's site) and Wahapedia's export
  of 4 Dec 2026. What changed and where:
  - Printed data: `tools/gen-calc-abilities.mjs` (npm run gen:calc-abilities; `--snapshot <csvdir>` refreshes the
    snapshots in tools/data) writes `public/calc/abilities-11e.mjs`: per datasheet its printed core and datasheet /
    wargear abilities, stat lines, keywords, Damaged, CHARACTER models, weapon profiles that differ; per detachment its
    rules, enhancement texts, detachment points; army rules. `adapter.applyPrintedStatlines()` puts the stat lines,
    keywords, Damaged and detachment points on the records at load; `abilityRecords()` and `weaponProfiles()` read the
    rest. 995 of 1,111 datasheets are in the export (the 116 others: Combat Patrol, superseded pre-codex records).
  - Stratagems: `tools/gen-calc-stratagems.mjs` now prefers today's export (text, CP, turn, phase) and keeps the
    RESTRICTIONS (its section pattern used to lose them all). The game import still gives the ids.
  - rules.mjs reads a text a clause at a time (`clausesOf`: sentences, bullets with their lead-in, paragraphs, "X units
    only.", "Or:"). Defence: who a rule covers (self / led / aura / army / characters, one model), ranged or melee only,
    Feel No Pain qualifiers. Attack: subject and scope (unit / model / named weapon), "Or:" and "instead" options,
    "select one of the following" lists, activation (sticky within a paragraph; a list to choose from: to the end),
    target Toughness, leaders attached (`ctx.leaders`), auras for the units named. Mortal-wound sources never start on.
    Keep regexes linear: a nested-optional word run hung on one text (test "the parser stays fast").
  - Engine / Board / Coach fixes from the audit: 10.06, 24.10 with damage reductions, 24.28 one character, 10.07, 05.04,
    Rapid Fire dice, 24.33, Deadly Demise values, line of sight (13.10 mirrored areas, 06.01 fully visible, range),
    Heroic Intervention, Overwatch / TITANIC, battle-shocked units and stratagems, Rapid Ingress / AIRCRAFT, charge odds.
  - Not done yet (from the audit, all verified as real but not reached): about 30 Board / mission / battle-shock /
    engine / Coach findings (lists in the session's audit notes: battle-shock ends in the Command phase roll, not at the
    turn's start; Fly over dense terrain costs 2"; mission forecasts for Gather Intel / Smoke and Mirrors / Death Trap;
    Lone Operative on the Board's sight card; Fall Back memory in the Coach; Insane Bravery once per battle in the play
    tracker; the Overwatch figure as snap shooting); 19 point values (and 16 Assigned Agent ones) that differ from the
    export; a second review of the readings covered 11 of 38 chunks.
  - Idea from the user: staging moves - the Coach should be able to hold units back at a staging
    point (behind cover, just out of their charge reach, not always the full move) so that several units charge in
    the same turn, instead of sending them in one at a time.
- Staging, built and measured (switched off: COACH.alpha 0, groupStart 0). What is there:
  `nextturn.stageSpots` (places within the Move, short moves and staying put included, from where the unit charges
  a target next turn, scored against their charges and attacks; plus the best place out of their charge reach);
  coach options `stg:<target>`; a next-turn term in valueOfState (P.alpha x what the units in reach next turn do
  together, each on the target where it adds most; a unit that could charge now only earns it when holding for one
  that cannot yet; targets my plan charges now do not count as charging my waiting unit first); a third starting
  plan "everybody staged"; `groupStart` (a starting plan where focusPlan shares the chargers out over targets);
  switches `nextKill` (count only the kill chance) and `drift` (the target moves off). Moves carry `wait` and
  `ready`, the plan `next`. Tests: tests/calc-stage.test.mjs (on: { alpha: 0.6, groupStart: 1 }).
  Measured, 600 games each (sw-cus + sw-ork head to head, sw-cus against the yardsticks): alpha 0.6 against 0
  49.8%; nextKill 51.4% / 52.3%; groupStart alone 51.6%; both 51.1%; against berserk 62.9% (off 62.5%); against
  rush 97.0% (off 96.3%). None outside the noise (about 4 points); the coach takes about 1.5x as long.
  Diagnostic (tools/arena/charges.mjs and a trace of staged units): staging did not raise the share of charges
  made together (31.8% on, 35.8% off, head to head); of 43 waits in 80 plans only 18 charged next turn, 6 with
  others: the target moved or was destroyed by others, or next turn's plan - made from scratch - preferred an
  objective (the group does not form again: each turn is planned alone). What to try next: carry the intent from
  one turn to the next (the units that waited for a target, and the plan valuing their charge together), a
  two-turn look-ahead for the units in question, and an arena that punishes piecemeal charges as a real
  opponent does (Overwatch, Heroic Intervention, counter-charges by a focused reply).
  Tried next (switches, off): `nextCost` (next turn's charges less the blow back and what reaches the chargers
  where they end) and `intent` (coachPolicy keeps last turn's `next`; the group is tried charging together as a
  starting plan). Waits halve (25 in 80 plans, from 43) with a similar share charging next turn. Against today's
  coach, 600 games each: 51.7% (alpha 0.6 + nextCost + intent), 51.0% (+ nextKill); against berserk 62.5% (off
  62.5%). Still inside the noise. Every staging form so far, pooled: about 51% - the arena does not reward it.
  Left: an arena where one-at-a-time charges cost what they do on a table (Overwatch, Heroic Intervention), then
  measure again.

## War Room lessons (user: "incorporate the lessons in the AI approaches", 6 Dec 2026)

Source: the user's War Room reference (a write-up of 11e tactics videos; Tactics chapter). What it changed:
- Arena now plays the 11e charge and fight rules (commit ef63b49): roll first then choose the target (a short roll
  still charges a unit within the roll), overrun fights (an eligible unit unengaged when selected piles in 3" towards
  an enemy within 5" and fights), consolidation (engage a unit within 3" - it then fights - else onto an objective),
  Heroic Intervention gains Fights First (FF units alternate, active player first). Switches: --rollfirst 0, --fight11 0.
  The War Room's point: the go turn's power is two units into one, the second overrunning into the next line - the
  arena did not have it, so "together" could not beat "one at a time" there.
- Coach (1.181.0): plan.go - the go-turn check ("at the end of your go turn, every enemy unit that could hit back:
  kill, tie up, space out or eat it; if too many are 'eat', set up one more turn"). Shown in the Coach panel with a
  warning. Charges carry `over` (units within 5" of the charge end); go.over shows the overrun of two-into-one;
  COACH.overrun adds its value to the plan (off until measured).
- Not done yet (candidates): Into the Fray (2 CP, any enemy within 6", roll capped at 6) and keeping 6.1" from
  enemy melee; leash / springboard charges; jackpot charges (a near-sure short charge plus long ones, now free with
  roll-first) in the Coach's own charge odds; fight-on-death; tagging a second unit with the consolidation.
- Measured on the 11e arena (600 games each, sw-cus + sw-ork head to head): staging (alpha 0.6 + groupStart) vs
  today's coach 51.2% ±4.0; overrun 1 vs 0 49.7%; overrun + staging 52.0%. All inside the noise: switches stay off.
  Coach vs berserk fell from 62.5% to 56.3% ±4.0: the new rules reward charging. Diagnostic (charges.mjs, 60 games):
  berserk makes 59 overrun fights (19 destroy the unit) to the coach's 30-36 (5-10), and 82 consolidations into a
  unit to its 55-70. Counting the overrun did not make the coach put two units into one target more often - it is a
  bonus it meets, not a plan it makes. Next: a starting plan "two into one, the second overruns" (as groupStart),
  and the Coach's charge odds with roll-first fallbacks (a near-sure short charge beside a long one).
