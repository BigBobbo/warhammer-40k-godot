# @w40k/net browser e2e (two players over real sockets)

`board-net.ts` runs a `Room` for cf_g01 behind a `WsRoomHost` in Node and opens two Chromium
pages (`board-net/`), each `@w40k/board`'s `BoardUI` over `@w40k/board/net-session`'s
`NetBoardSession`, the one the game app runs (the board ↔ net adapter — previews run the engine
locally, every action is sent to the room, the state is the `NetClient`'s). A drop stages the
models; the page ends the move with "End This Unit's Move", as a player does. It needs `@w40k/board` (Z2) in the
workspace, so it is outside this package's tsconfig and `npm test`:

```
node packages/net/e2e/board-net.ts [--out DIR]   # from web/, with @w40k/board present
```

Checks: both pages show the room's state (hash); P1 drags a legal move on page 1 with the mouse →
the room applies it → page 2 shows the unit moved, all hashes equal; page 2 moving P1's unit is
refused by the room (Not your turn); page 2 drops mid-turn, P1 moves again, page 2 reconnects →
catch-up → whole state equal, no desyncs. Screenshots: `web/test-results/net-board/` (git-ignored).

## Phase 6 exit: `ai-game.ts` (AI-driven full game in two browsers)

A `Room` for cf_g01 (codex-free root; SQLite store; shared test-mode seeds; AI seats whose in-action
deciders — AiWindowDecider / AiDecider — run identically in the room and every replica) behind a
`WsRoomHost`; two Chromium pages (`ai-game/page.ts`), each seat played by AI4's `AiDriver` in the
browser over a lockstep `Replica` (`ai-game/seat.ts`, `src/replica.ts`): its actions are dispatched
locally (the driver needs synchronous results) and sent through `NetClient`; the other seat's come
back as room results and are replayed through the driver. Mid-game page 2 is reloaded (rejoin by
token, snapshot) and later the room host is restarted from SQLite (both pages reconnect, catch-up).
Checks: game end; final state + extended hash equal on both pages and the room; 0 desyncs.
Needs AI4's driver (`@w40k/ai/driver/loop`) and `@w40k/board` in the workspace:

```
node packages/net/e2e/ai-game.ts [--out DIR]         # browsers
node packages/net/e2e/ai-game/node-run.ts            # the same flow with Node WebSocket clients
```

Notes: the page presses the roll-off button for its own seat (Godot's AI stands aside in roll-offs
when a human is seated; each page's driver only knows its seat). Replica resyncs (the room correcting
a page's speculative state) are counted, not failures: AI ports query the live state (loadout memos)
and the in-action deciders restart after a reload / restart.

Screenshots (committed, half size): `web/test-results/net/` — `exit-p{1,2}-3-final.png` (game over,
same hash on both pages), `exit-p{1,2}-2-host-down.png`, `exit-p2-1-before-reload.png`,
`board-net-*.png` (the two-page drag e2e).

## Human-seat exit variant: `human-game.ts`

The same room/host/SQLite setup from cf_g01's first Command phase, with **P2 a human seat**: page 1
is the AI seat (`ai-game/page.ts?human=2&started=1`: the room and its replica pause for P2's
choices), page 2 is `@w40k/board`'s BoardUI over a `NetBoardSession` and is played by Playwright
**clicking the board's own buttons** (room decisions — Roll saves, Counter-Offensive, Tempting
Target —, stratagem windows, phase buttons, unit actions, the fight panel). Page 2 is reloaded at
seq > 150, the room host restarted from SQLite at seq > 350. Checks: game end, final hashes equal on
both pages and the room, 0 desyncs, every human action a click (0 assisted).

Last run, **with no patches** (scratch merge of this branch 38f0f4e7e + Z2 290e43b28 + Y4 3e99ecfea +
AI4 heads, 2026-12-22): **10/10 PASS** — round 5, winner P1, 405 results, 133 clicks (75 phase, 31 room
decisions, 4 windows, 13 unit, 10 fight), 0 assisted, page 2 reloaded at seq 151, host restarted from
SQLite at seq 351, 0 desyncs, 0 resyncs. The five scratch patches the first run needed (overwatch
saves, single-weapon miss confirmation, fight-panel targets, Counter-Offensive and Tempting Target
answers) and the later seat-filter gaps (reactive Smokescreen answers; the staged reveal's
defender, read from the assignment's `target`; the active fighter's steps to its owner) all landed
with their owners (Y4, Z2).

Screenshots: `web/test-results/net/human-p{1,2}-*.png` (gitignored run output, not committed).

### The ACTIVE human: `human-game.ts --active` (`active-human.ts`)

The human seat plays like the AI would, but only through the board. Each time the room waits on it, the
runner asks the AI policy what to do. That is the same `AiDriver.evaluateAndAct` the AI seat runs,
seeded, on a CLONE of the room's state with a shadow engine context (its dice never touch the room's).
A decision of the human's (re-roll, reactive stratagem, overwatch, ...) goes to the driver's own reactive
handler; a begun Advance / Fall Back goes to its `unit_move_begun` continuation for the rolled cap. The
runner then performs the first step with real pointer input:
- a move: one drag of the unit by the AI's mean displacement (pulled back along the line while the
  board's live ghost is red);
- reserves / Rapid Ingress: the Place button, then a click where the placement ghost turns legal near
  the AI's centroid;
- a charge: target toggles + Declare, then Snap to Contact or a drag;
- a Heroic Intervention move: a drag;
- shooting: weapon, target, Confirm;
- fighting: target, weapon;
- stratagem windows: Use (stratagem / target / variant) or Decline;
- anything else: the button with the action's type.

A step the engine offers but the board cannot express is reported as a **board gap**, with a repro and a
screenshot. A step the engine does not offer now, or one accepted over and over with no progress
(**policy loop**), is reported and played passively. The run reports asked / performed / gaps / loops.

First runs, Orks vs Custodes (`--bundle replay-extra/g68_cvo_purge_the_foe_vs_purge_the_foe_3_4068.json.gz
--root g68 --human 1 --active`, scratch merge with Z2 6f783de3 and AI4 heads, 2026-12-23):
- 54 AI-policy steps performed through the board: moves by drag, Advance + Command Re-roll declined
  + the staged advance, stratagem windows (Martial Mastery variants), shooting, charges skipped,
  Heroic Intervention roll + move by drag, fight selection / attacks, secondaries, scoring.
- The room fixes these runs found are in 2d75fc883 and this commit:
  - an AI seat's refused Rapid Ingress placement no longer holds the turn;
  - a human seat answers its own modal offer first (no second Advance roll while the re-roll is pending);
  - the Heroic Intervention move stage waits on the intervening player.
- The AI seat bridges ShootingPhase's `reactive_stratagem_opportunity` signal to its driver (`ai-game/seat.ts`).
- Open: the fight phase at g68 R3 seq 239 (P2's SELECT_FIGHTER accepted during P1's consolidation:
  P2's pile-in can never be answered), and the CONTINUE_SEQUENCE policy loop at a staged hit pause.
- **Full game with no patches (2026-12-23, this branch after the epic-bell merge 66245c4cd):** R1's g83
  (Lions of the Emperor Custodes P1 vs Orks, `--human 1 --active --use Unleash`) PASSES 12/12. Round 5,
  986 results, 0 desyncs; the human page reloaded at R3, the host restarted at R4; ~280 clicks, 0
  assisted. UNLEASH THE LIONS was offered on the Allarus Custodians and used through its button (seq
  217, R2 Command; screenshot `codex-unleash-the-lions`).
- Fixed in the runner: the engine's offer description picks between same-type buttons
  (DISCARD_SECONDARY of a named card); codex offers match by action type with `_` as spaces.
- Open:
  - a desktop pile-in that moves two models by different amounts (g83 seq 485) is not one drag:
    board gap (Z2);
  - CONTINUE_SEQUENCE at a staged hit pause is a policy loop.
- **Both Orks vs Custodes recordings to the end (2026-12-23, af7dc076c, with Z2 3022349c and AI4 5b51f851f
  merged, no patches):**
  - g68 Custodes human P1: 11/11, round 5, 498 results.
  - g70 Custodes human P2: 11/11, round 5, 777–820 results; Unleash the Lions used at R3.
  - g83: 12/12.
  - All with 0 desyncs, reload and SQLite restart.
- Room rules these runs needed (room-decisions tests), for the copied Godot defect Y6-7 (a fighter selected
  in the Consolidate step):
  - an AI seat's decision the engine offers it nothing for passes the turn to the seat that is offered;
  - a human seat's open (modal) decision goes before an AI seat's.
- Open:
  - board gaps (Z2): Deep Strike set-up for a Strategic-Reserves unit with Deep Strike (the AI's P2-80);
    PERFORM_SECONDARY_ACTION for a unit that cannot shoot;
  - runner: one uniform one-model pile-in (g70 R5 seq 642) finds no legal spot along the AI's line.

### g27 board gaps (Z5, wave 13): `gap-repro.ts`

`human-game.ts --bundle replay-astartes/g27_mvo_reconnaissance_vs_reconnaissance_2_4027.json.gz --root g27 --human 1
--active --profile fixed` (Space Marines human P1) reported three board gaps, on epic-bell e21a4c28a as well.
`node packages/net/e2e/gap-repro.ts` (`npm run test:e2e:gap-repro`, desktop + phone) puts the board demo's live
session on each gap's room state (`fixtures/g27-gaps/`, the human-game dumps) and plays the AI step with `perform`:

- **seq 76, Inceptor Squad move, "perform timed out"** (board): m2 stood 0.9" from the top edge, under the board's
  caption (`<text class="hud">`), which took the press — no grab, "no ghost". The caption now has `pointer-events="none"`.
- **seq 87, Repulsor move-drag** (harness only): the timed-out Inceptor step was not cancelled by human-game's
  `Promise.race` and went on dragging on the page while the Repulsor's step ran. From the state before the step the
  Repulsor's move is one drag. human-game now lets a timed-out step finish (60 s at most) before the next one.
- **seq 262, Eliminators' 12" Heroic Intervention, "hi-move: no drag"** (board): a charge / HI drop is judged model by
  model (`#stageChargeDrag`), but the live ghost was a trial of the whole move with the other models still at the
  start (red: "Unit coherency broken"); and the magnetic base-contact snap put the third model onto the two already
  placed (red: overlap). The ghost now shows the drop's own verdict (a stage ghost carries it as `data-drop-valid`),
  and the snap skips a contact point that overlaps a friendly model, as ChargeController._calculate_snap_to_base_contact
  does.
- **seq 259, Eliminators' Pile In, "select-unit … hit polygon.terrain-piece"** (harness only, found on the rerun after
  the fixes above): the tap came 0.6 s after the Heroic Intervention, while the board still slid the tokens to their new
  spots (Main._tween_token_to, 0.25-0.6 s): the token was drawn ~3" short of its state position. `active-human.ts`
  now waits for the running slides (`tokensSettled`) before a tap or a drag, as a player presses the token where it is.

- **seq 718, Librarian's Smite – Focused Witchfire, "no CONFIRM_TARGETS button"** (harness only, found after the
  epic-bell b8bfff999 merge): the weapon's [DEVASTATING WOUNDS] opens the board's Attacker Choices card on the target
  click, which holds the ASSIGN_TARGET until answered. The active human now answers it with the card's defaults (the
  AI's SHOOT carries no choices).

Reruns after the fixes (g27, `--active --profile fixed`): desktop and phone, 0 board gaps, game end, equal hashes, 0
desyncs.
