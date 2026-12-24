# Hot-seat Orks vs Custodes rerun on Y1 head 0b689d6a2 (Z1, 2026-12-23)

Driver: `hotseat.mjs` (Playwright, real clicks; a fresh browser on a build of 0b689d6a2):
- New game: hot-seat, `orks_taktikal` vs `adeptus_custodes`.
- The Battle Formations form: Confirm, then on Godot's Supreme Commander refusal pick Ghazghkull in the Warlord dropdown and Confirm again.
- Roll-offs.
- Deployment by placement clicks, nearest the seat's home objective. A unit the driver cannot fit goes to Strategic Reserves through the board's button.
- Then every phase: prompts declined, End-phase buttons, hand-off cover taken.

`run.log` has every step and objective_control_state at each phase change.

## Results
1. **Objective control works.** obj_home_1 = 1 and obj_home_2 = 2 from the end of set-up, and they stay at every phase change of round 1 and of R2 Command / Movement. With the pre-fix build all were 0 all game.
2. **The Beacon / War Cry deadlock did not occur.** R1 and R2 Command passed with each seat's prompts on its own screen. It is not proven gone: I can't tell from the log that a Beacon decision was open in this game.
3. **NEW hot-seat deadlock: Rapid Ingress.** In R2, P2 ends their Movement phase. The engine opens P1's Rapid Ingress decision (Lootas in strategic reserves). Room.waitingOn() = 1 and the screen is handed to P1. P1's screen shows **no Rapid Ingress prompt**: no RapidIngressDialog, no "No Rapid Ingress" button, nothing in the room-decision area. The game cannot go on.
   - Room state: decisions = [{kind: rapid_ingress, player 1, data.eligible_units: [U_LOOTAS_A]}].
   - phase_state.movement: _awaiting_rapid_ingress true, _rapid_ingress_player 1.
   - Files: `r2-p2-movement-stall.png`, `r2-p2-movement-stall-state.json.gz`.
