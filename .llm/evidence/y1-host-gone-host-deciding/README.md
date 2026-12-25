# Host-gone while the HOST decides (wave 11, coordinator)

`web/apps/game/e2e/host-gone-host-deciding.ts`, with the scenario `opponent-deciding-scenarios/hi_host_decides_online.json`.
In that scenario P2 is the active player, so the guest ends the Charge phase and the Heroic Intervention offer goes to the host.
Then the host closes its page with its own decision still open.

| Tree | Result |
|---|---|
| my branch (82d53a16e: 1fb95a86b + cab0ac2a4) | 7/7 |
| c0a9e8251 + revert 1fb95a86b + cab0ac2a4 (no d52f5fcd8) | fails the host-gone check (3/5, measured before the overlay-tap check was added): the phone stays behind `#opponent-deciding` (Player 1), with no `#host-gone` and no Join again. The host's presence never turns false on the guest, because the room lived on the host. |

Screenshots (phone, iPhone 13):
1. `phone-1-blocked-host-deciding.jpg`: the room waits on P1's Heroic Intervention, and the phone is blocked.
2. `phone-2-host-gone-panel.jpg`: after the host leaves, the phone shows the host-gone panel (Join again / Continue in single-player).
3. `phone-3-single-player-fight.jpg`: after Continue in single-player, the AI answered the host's offer and the game is in the Fight phase.
