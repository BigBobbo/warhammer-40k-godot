# Custodes web play-test (builder -> cloud -> web game, rounds 1-2)

Z4, 2026-12-23. Driver: `web/apps/builder/e2e/e2e-custodes-codex-game.ts` (`cd web && npm run test:e2e:custodes-game`).
Played on Z1 `claude/w40k-z1-orks` 8dc91ae47 (cp8 5f9cb8b02 + Z1's cloud pickers / faction-stratagem
registration / seeded last deployment) + Y1 4942bba66 (roll-off dialog for the AI seat).

Army (built in the builder, saved to the cloud, picked as "(Cloud)" on the New game screen):
Guardians of the Throne; Shield-Captain (warlord, Eagle's Eye), Blade Champion, Custodian Guard,
Custodian Wardens, Allarus Custodians. Opponent: `tutorial_orks` in hot-seat (the driver plays both
seats), `orks` in vs AI.

Result (hot-seat, SEED=23): rounds 1 and 2 complete, battle round 3 starts; no page errors.

Update (charge + fight driver, ROUNDS=3 default): rounds 1-3 complete (battle round 4 starts), RC=0,
no page errors. Charges declared by the board's charge-target buttons + Declare charge, CHARGE_ROLL,
Snap to Contact; fights by tapping the fighter, its SELECT_FIGHTER, the AttackAssignmentDialog
Confirm, ROLL_DICE / CONTINUE_TO_WOUNDS / CONTINUE_TO_SAVES, End Pile-in / End Consolidation.

## Custodes rules exercised (all worked)

| Rule | Where | Outcome |
|---|---|---|
| Martial Ka'tah CONSERVAI | command_phase_main | used, unit flagged, readied spent |
| Martial Ka'tah CALISTUS | unit_selected_to_move (Normal Move button) | used on 4 readied units each round |
| Martial Ka'tah SALVUS | unit_selected_to_shoot | used (run h23b) |
| Sword of the Throne (Blade Champion ability) | phase_start | used, mark set |
| SUPERHUMAN FOCUS | phase_end | 1 CP, unit readied again |
| PRIME TARGET | unit_selected_to_shoot | 1 CP, single re-roll flag |
| SHIELD OF HONOUR | fight_phase_start (opponent's Fight) | 1 CP |
| SWIFT AS THE EAGLE | enemy_ended_move | 1 CP, D3+3" follow-up (see gap 3) |
| IN AURAMITE CLAD | shooting reactive (Orks shoot) | used (see gap 2) |
| Eagle's Eye (enhancement) | on the Shield-Captain in game; its free once-per-battle rule card in the shooting reactive list | used (see gap 2) |
| Aquila Commander | warlord flags each round | +CP flags set |
| Martial Ka'tah DACATARAI | fight_phase_start | used (charge + fight run) |
| Martial Ka'tah KAPTARIS | fight_phase_start | used (charge + fight run) |
| Martial Mastery (rule card) | unit_selected_to_fight | used |
| IN AURAMITE CLAD | enemy_targets_unit_fight (Orks attack the Allarus) | 1 CP |

No Custodes-owned defect found: every Custodes offer / use / flag above matches the Godot port.
Not reached: RENDAX (unit_selected_to_fight needs a still-readied fighter; every fighter had spent its
readied state on CONSERVAI / CALISTUS / DACATARAI / KAPTARIS). Y6's fight goldens (83 cases, Ka'tah
stances included) match Godot, so this is coverage, not a defect.

## Gaps (repro: the driver above; routed, none Custodes-owned)

1. **Readied Custodes units cannot be dragged to move** (board, Z2). The drag trial runs
   BEGIN_NORMAL_MOVE, which opens unit_selected_to_move (CALISTUS) for any readied unit, so the trial
   pauses and the ghost is red: "Waiting for Player 1 to decide on a stratagem"; nothing is dispatched.
   Works: select the unit, click its Normal Move button (the window / CALISTUS prompt opens), then drag.
   Godot's drag UI sends BEGIN_NORMAL_MOVE on selection. Fix idea: when the trial pauses on a window,
   dispatch BEGIN_NORMAL_MOVE (open the prompt) and keep the drag for after it.
2. **Shooting reactive stratagem prompt is not shown to the defender after a hot-seat handoff**
   (board / ui-kit / game app). Room decision `reactive_stratagem` for P1 (IN AURAMITE CLAD, Eagle's
   Eye) with no prompt and no button: ui-kit builds that request from the SHOOT result (P2's), the board
   only renders room decisions when it owns prompts. The driver answers it with session.decide (logged
   as GAP lines). Repro: hot-seat, SEED=23, R1 P2 Shooting, Battlewagon at Custodian Guard.
3. **Reactive normal move waits on the wrong seat** (engine movement / shooting + net room).
   After SWIFT AS THE EAGLE (any reactive_normal_move follow-up) `_window_followup_pending` is true,
   the room's waitingOn is the active player (P2): Godot's MovementPhase.get_pending_stratagem_window_decider
   (:5910) returns `_ork11e_reactive_move.player` / `_ork11e_assault_disembark.player` /
   `_snap_saves.defender`, ShootingPhase's (:5492) `_ork11e_followup.player`; the engine's room uses
   only the base decider. Hot-seat: stuck in R2 P2 Movement. Driver default SKIP_SIDS=swift_as_the_eagle.
4. **Orks AI loops on a paused advance** (AI): BEGIN_ADVANCE "paused (awaiting reroll) — deferring
   movement staging" x250 (vs AI, SEED 7 / 11 / 42, R1 P2 Movement); the AI seat never answers the
   command re-roll.
5. **Orks AI Rapid Ingress placement fails coherency and the game waits on P2** (AI), vs AI random seed,
   R2 P1 end of Movement.
6. **`orks` preset cannot pass Battle Formations for a human** (Orks): CONFIRM_FORMATIONS refused
   "Ghazghkull Thraka has Supreme Commander and must be your Warlord", no warlord action offered (hot-seat).
7. **Hot-seat deployment roll-off: no action for the seat to move** (game app): SEED=5, R1 Roll off,
   "your move", no buttons / prompt / available actions.
8. **Secondary "New secondaries" prompt has no free choice** (ui-kit): only "Replace X — 1 CP" buttons,
   no Keep / decline; a player clicking through pays 1 CP each Command phase.
9. **vs AI roll-off dialog appears only after ~30 s** (game app, Y1 4942bba66): the AI seat's roll-off
   step dialog shows about 30 s after the roll-off phase starts.
10. **The AttackAssignmentDialog stays up after Confirm** (ui-kit, Y4 porting the melee dialog). After
   CONFIRM_AND_RESOLVE_ATTACKS (and a declined enemy_targets_unit_fight window) the engine offers
   ROLL_DICE, but the "Fight — <unit>" prompt is still shown; its Confirm re-sends ASSIGN_ATTACKS +
   CONFIRM_AND_RESOLVE_ATTACKS, the window opens again: a player clicking it loops. Also the board's
   #weapons buttons stay visible during resolution and the engine accepts ASSIGN_ATTACKS after ROLL_DICE;
   later CONFIRM_AND_RESOLVE_ATTACKS is listed as available but refused ("No active fighter selected").
   Whether Godot accepts ASSIGN_ATTACKS mid-resolution is for the fight owner (Y6 / Y4) to check.
11. **"Discard secondaries?": HOLD_SECONDARY does not close the prompt** (ui-kit / missions): the
   engine accepts HOLD_SECONDARY again and again (2,605 times in one run) and the prompt stays.
12. Gap 2 also covers the melee **`saves` room decision** for the hot-seat defender (no Roll saves
   prompt after the handoff); the driver answers it with ALLOCATE_SAVES through session.decide.
