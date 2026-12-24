# Human Custodes-vs-Orks play-test from the Custodes seat — scratch merge Y1 + Z2 + Y3 + Y6 (Z4, 2026-12-24)

## Scratch merge (never pushed)

- Y1 `bb8ef3a89`, which contains `dfb7426ea` plus every runner fix since Z1's run (6da5c223a … bb8ef3a89):
  - Rapid Ingress room-decision buttons;
  - arrival draft by clicks;
  - unit_selected_to_move decline;
  - End Charge;
  - Y6's phone scroll.
- Z2 `3cd6e416a`, Y3 `48e86c37`, Y6 `b0f94fb61`.

### Conflicts, resolved in scratch only

- `apps/game/package.json`: union of the e2e scripts.
- `board/src/interact.ts`: union of Z2's charge waypoints (`via`, row 47) and Y3's charge rotations (`rot`).
  - `#setStage(unitId, ends, replaceVia = {}, rot?)`.
  - The charge path is a polyline with a rotated ghost.
  - The token-hover imports and listeners are kept together with Y3's contextmenu.
- `engine/defects.ts`: union of FIXED_DEFECT_IDS.
- `godot-defects-lint.test.ts`, `net/room.ts`: Y1's side.
- `apps/game/e2e/reroll-reload.ts`: Y3's staged check + Y1's pressEndPhase.
- `net/e2e/active-human.ts`: Y1's Rapid Ingress block + Y3's move comment.
- The save-goldens binary: ours.

### Checks on the merge

- tsc clean; board tests 391/391.
- One defect-lint bookkeeping drift: AI4-AIRCRAFT-MOVE and Z3-5 have no marker on this merge. This does not affect play.

## How it was played

- Y1's `packages/net/e2e/human-game.ts --active --human 2` on `g70_ovc_take_and_hold_vs_purge_the_foe` (Orks P1 AI vs
  Custodes P2 human).
- `--use 'Unleash|Sweeping|Neutronium|Lions'`, on a desktop and on a phone viewport.
- Each was run twice. The second run (`run.log`) used a local scratch-only instrumentation of the runner: on a click
  failure or a missing Confirm Targets / Decline, it takes a screenshot and a state dump. The first run is
  `run-first.log`.

| run | result | human clicks | assisted | desyncs | reload / host restart |
|---|---|---|---|---|---|
| desktop | game end R5, P1 wins, 788 results | 262 / 260 | 0 / 0 | 0 | PASS / PASS |
| phone | game end R5, P1 wins, 749 / 749 results | 243 / 247 | 1 / 1 (Deep Strike arrival, gap P1) | 0 | PASS / PASS |

Final hashes on both pages equal the room's in all four runs.

## Custodes play seen through the board, by real clicks

- Unleash the Lions: the prompt was shown and used, on desktop and on phone.
- Martial Ka'tah stances: Calistus at the move, Rendax, Dacatarai and Kaptaris at the fight, Salvus at the shooting.
- Fury of the Emperor.
- Swift Onslaught's free charge re-roll.
- Command Re-roll; Counter-Offensive.
- Heroic Intervention windows.
- The attack dialog for Allarus / Guard melee.
- Consolidate drafts.
- Cleanse / Discard secondary.

## Gaps

| # | gap | runs (seq) | owner | evidence |
|---|---|---|---|---|
| W1 | **(fixed by Y1 831f1769f)** **Runner answers the shooting ka'tah window after trying to shoot.** When a readied Custodes unit is selected to shoot, the room opens `unit_selected_to_shoot` (SALVUS, 0 CP, kind katah) for the human. The AI policy runs on its clone, where P2 is AI and the window resolves inside SELECT_SHOOTER, so it returns SHOOT. The runner then assigns targets, which are refused ("answer your stratagem_window decision first"), finds no Confirm Targets, and plays passively. Those units do not shoot, and End Shooting is refused the same way. | desktop 103 / 112 / 121 (R2: Allarus, Guard A, Guard D); phone 80 / 89 / 240, End Shooting refused 250 / 266 / 452 / 635 | Y1 (runner: answer an open `stratagem_window` decision first, e.g. the policy's window answer or Decline, then SHOOT) | `*/z4-noconfirm-*.json.gz`, `salvus-window-pending-*.jpg`. The window and its Decline button are visible on both desktop and phone, so a person can answer it. |
| W2 | Board UX: while a stratagem window is pending, the shooting panel's Targets / weapon buttons stay enabled, and a click is refused with the "answer your stratagem_window decision first" line. In Godot the StratagemDialog is modal. | same as W1 | Z2 / Y4 (optional: disable or grey the shooting panel while a window is pending) | `salvus-window-pending-seq103.jpg` |
| P1 | **(fixed by Y1 96395f83e + 8cc769cfb)** **Phone: Deep Strike / Rapid Ingress arrival of Custodian Guard Alpha + Blade Champion Beta.** The board's combined arrival draft wants 4 models (bodyguard + leader). The AI's PLACE_REINFORCEMENT has the 3 bodyguard spots; the engine auto-places the leader (reserves.ts `_auto_place_attached_character_model`), so that action is valid. On the phone the runner placed 3/4 in 83 taps, with a coherency warning (>9" apart, so the taps probably landed off target), and never got to Confirm. One step was assisted. On desktop the same arrival was set up by 15 clicks. | phone 76 (assisted), 153 (Rapid Ingress: "place every model first") | Y1 (runner's phone tap mapping in the arrival-draft path; placing the leader's model too). Z2 only to confirm that the draft takes a 4th model by tap on a phone. | `h2-phone/gap-g70-placement-seq76.json.gz`, `gap-g70-rapid-ingress-placement-seq153.json.gz`, `arrival-draft-3of4-seq76.jpg` |
| A1 | AI policy's CONSOLIDATE for U_CUSTODIAN_GUARD_C is refused: "Model 0 would overlap with U_BATTLEWAGON_C/0". | desktop 623 (R5 Fight) | AI2. Answered: the game ran Godot-faithful (no meta.rules_profile). This is the copied Godot defect (the AI checks average-radius circles against exact bases / the Battlewagon hull), fixed behind AI2-OVAL-CONSOLIDATE / AI2-FIGHT-MOVE-COHERENCY (claude/w40k-ai2-charge-fight ae063c7a8). With `--profile fixed` on AI2's tree the move is accepted. Not re-run here: this scratch merge does not have AI2's branch. | `h2-desktop/gap-g70-ai-illegal-move-seq623.json.gz` |
| A2 | The AI policy returns `DECLINE_WINDOW_STRATAGEM` with `window_id: ""` while the room waits on a `saves` decision (P1 movement-phase shooting at Custodian Guard Alpha). It is played passively. | phone 238 | AI4 (driver: the window answer when no window is open) / Y1 | `h2-phone/z4-noconfirm-g70-seq238.json.gz` |
| S1 | `PERFORM_SECONDARY_ACTION` Cleanse (Custodian Guard Gamma, objective NML1) timed out after 30 s on the board. It happened in one of the two desktop runs. | desktop-diag 555 (R5 Shooting) | Y1 (secondary actions / runner) | `h2-desktop/gap-g70-threw-seq555.json.gz` |
| M1 | Prosecutors' AI move (5.3" per-model translation) has no single-drag equivalent and is played passively (the unit stays). | all 4 runs, seq 11 / 87 | Y1 (runner) / Y3 | run.log |
| C1 | "click … failed: Timeout" on a room-decision or Decline button. The instrumented runs show every case was `gone`: the board re-rendered between the pick and the click, and the runner picks again. Benign. | all | — | run.log `Z4 click-fail` |

Nothing Custodes-engine-owned turned up. All Custodes prompts and windows were offered and resolved as in Godot.

## Repro

```
cd web && node packages/net/e2e/human-game.ts \
  --bundle replay-extra/g70_ovc_take_and_hold_vs_purge_the_foe_1_4070.json.gz --root g70 \
  --human 2 --active --viewport desktop|phone --use 'Unleash|Sweeping|Neutronium|Lions' --out DIR
```

Run it on the scratch merge above.
