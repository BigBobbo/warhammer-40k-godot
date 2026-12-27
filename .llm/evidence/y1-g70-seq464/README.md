# g70 faithful stall at #464 (train head 1 3c36989cb), for Y6

`node packages/net/e2e/human-game.ts --active --profile faithful --viewport phone --bundle replay-extra/g70_ovc_take_and_hold_vs_purge_the_foe_1_4070.json.gz --root g70 --human 1`
It is not reproducible: a rerun took another path and ended normally.

- #463: P1's melee resolves, and P2's counter_offensive decision opens.
- #464: P2's AI sends SELECT_FIGHTER U_BLADE_CHAMPION_C, and the engine accepts it (GODOT DEFECT Y6-18 per Y6).
- After #464: current_selecting_player 1, active_fighter_id U_BLADE_CHAMPION_C (owner 2), _epic_challenge_pending {unit_id, player 1}.
- Every P1 DECLINE_EPIC_CHALLENGE succeeds, and its result carries trigger_epic_challenge again. The game stalls at R5 Fight.

Files:
- `gap-g70-button-seq464.json.gz`: the room's state at #464, its open decisions, waitingOn, and the active human's DECLINE_EPIC_CHALLENGE.
- `ai-page-stall-g70-seq464.json.gz`: the AI page at the stall: ring, driver memory, replica state.
- `human-game-g70-phone-faithful.log`: the run log, including the policy-loop lines with the DECLINE result.
