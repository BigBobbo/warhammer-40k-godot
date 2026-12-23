# Repros (Y1)

`y1-g68-fight-stall-seq239.json.gz`: the fight-phase stall in g68, Custodes human P1, active human runner.
- How it was made: `--bundle replay-extra/g68_cvo_purge_the_foe_vs_purge_the_foe_3_4068.json.gz --root g68
  --human 1 --active`, net/e2e at a8462c6d6, run on a scratch merge with Z2 6f783de3 and the AI4 head.
- The room is `lockstepContext(tables, state, rng, { aiData, seed: inActionSeed (777) }, humanSeats [1])`.
- `before.state` is the room's state after result #236. It was rebuilt from the room's own results and
  its sync hashes match the room's (`before.hashes`). `before.rng` is the RNG share at that point:
  testModeSeed 4068, counter 87.
- `results` are #237–#239 as the room applied them (player, action, RNG after, hashes):
  - #237 P2 END_FIGHT (the Fight step ends, 12.04);
  - #238 P1 CONSOLIDATE U_CUSTODIAN_GUARD_B;
  - #239 P2 SELECT_FIGHTER U_GRETCHIN_B. It is accepted and opens a pile_in for P2, but the engine then
    offers only P1's END_CONSOLIDATION, so neither seat can act.

`y1-g70-ai-defender-saves-stall-seq34.json.gz`: an AI defender's saves after a human's staged shot, g70, Custodes
human P2, active human runner (owner: AI4, the driver).
- How it was made: `--bundle replay-extra/g70_ovc_take_and_hold_vs_purge_the_foe_1_4070.json.gz --root g70
  --human 2 --active`, net/e2e on Y1's cp11 merge, with the runner taking the staged dock's steps (c. #34).
- Same room context as above, humanSeats [2]. `before.state` is the state after #31, hash-checked.
- `results` #32–#34, all P2: RESOLVE_WEAPON_SEQUENCE (staged: hits), CONTINUE_TO_WOUNDS (staged: wounds),
  CONTINUE_TO_SAVES. ShootingPhase then emits saves_required for P1 (the AI's Big Mek Beta).
- After #34: the room's open decision is `saves` for P1, and waitingOn is 1. The AI driver's available actions are
  [APPLY_SAVES], but evaluateAndAct is idle, so nobody acts.
- Godot: _staged_continue_to_saves -> _finish_weapon_resolution emits saves_required. AIPlayer acts for an AI defender
  in a human's turn (AIPlayer.gd:2082; APPLY_SAVES is the "saves" category, :3830), and its stall recovery re-emits
  saves_required (:3348).

`y1-g68-staged-continue-sequence-seq108.json.gz`: the "no CONTINUE_SEQUENCE button" board gap (g68 R3 seq 108, human
P1, for Y4 / Z2). This is not a board defect.
- `before.state` is the room's state at seq 108, hash-checked. `openDecisions` is [] and `waitingOn` is 1 (active).
- `phase_state.shooting.resolution_state` has mode `sequential_staged`, stage `hits_pending`, current_index 0, and a
  weapon_order of length 1. `pending_save_data` is [] and `_window_pending` is {}.
- The AI policy's step there is CONTINUE_SEQUENCE (the engine runs resolveNextWeapon). A human's screen offers only
  the dock's "Roll to Wound ▶" there (Godot, Y4-16), which the runner now takes.
