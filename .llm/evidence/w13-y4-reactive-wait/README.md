# Y4-20 fixed: the attacker's board waits on the defender's reactive stratagem

Board e2e `cd web/packages/board && node scripts/e2e.ts --only reactivewait` (desktop + phone).
cus11e_c7_enemy_shoot, board as seat P1 (Orks): Flash Gitz -> Coronus opens P2's IN AURAMITE CLAD window.

- `board-y4-20-reactive-wait-fixed*.png`: fixed (`&fixed=Y4-20`): "Waiting for Player 2's stratagem decision — Flash Gitz's attack resolves after it.", no shooter list / firing order / Shoot All / GRENADE / END_SHOOTING.
- `board-y4-20-reactive-wait-answered*.png`: after P2's DECLINE_REACTIVE_STRATAGEM (room): notice gone, firing order + controls back.
- `board-y4-20-reactive-wait-faithful*.png`: Godot-faithful: no notice, P1 keeps its controls while the window is open.

Before the board change the fixed check fails (controls shown, no notice); after: 12/12 PASS. Full board e2e 1839/0.
