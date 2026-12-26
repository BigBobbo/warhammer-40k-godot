# Actions sent around a reconnect (coordinator wave 12, from AI4's g70 runs)

**(1) Could a human's action be lost silently? Yes.**
- WsClientLink and RelayClientLink send only while their socket is open (relay: joined, host present), so a click while down was dropped.
- An action sent just before the connection or the host drops is neither applied nor refused by the room.
- No result and no refusal ever came. The board's NetBoardSession kept it "pending" (old-code run: `board pending true`).

**Fix: NetClient `lostActions`.**
- **`'report'` (the game app's guest, which rejoins with a NEW client through Join again):**
  - a click while the link is down is refused at once (NOT_CONNECTED_REASON);
  - an action unconfirmed when the link goes down is reported then (UNCONFIRMED_REASON);
  - the game app shows these reasons as a HUD notice (`pageNotice`).
- **`'resend'` (a link that reconnects the SAME client: WsClientLink.reconnect, the net e2e human page):**
  - unanswered actions are kept until the room answers them (results echo `ref`; a rejoin snapshot lists the seat's applied refs);
  - after the catch-up, one is resent when no foreign result was applied since; otherwise it is reported (LOST_ACTION_REASON).
- Resending cannot double-apply: on one socket, and through the relay's single host socket, the old connection's frames reach the room before the new hello.

**(2) The AI's resync at a reconnect: by design** (documented in replica.ts and .llm/net-design.md). Its unconfirmed actions are dropped and the replica resyncs; the AI re-decides on the authoritative state. ai-game shows resyncs 1 per page at the planned SQLite host restart.

**Tests.**
- `web/packages/net/test/lost-actions.test.ts` (8): real sockets, resend / report / snapshot-applied cases, and the old silent loss as a control.
- `web/apps/game/e2e/lost-click-offline.ts`: game app, desktop host + iPhone 13 guest; the guest's relay socket drops and it taps End Charge Phase.
  - Old code: 4/7 — no refusal, no notice, board pending forever (`lost-click-offline-OLD-code.txt`).
  - New code: 7/7 — refused at once, notice shown, host never got it (`lost-click-offline-NEW-code.txt`, `phone-click-while-disconnected.jpg`).

**Not done (noted):** the game app shows no "you are offline" status for the guest's own socket drop. The top bar still says "P1 online"; GuestGame doesn't wire the link's onClose.

## Guest offline status (on top of 0668dd25d)

- `GuestGame` listens to the relay link's close: `offline` true, retries after 1/2/4/8 s with the same client (catch-up), and a Reconnect button in the top bar retries at once. Leaving the game, or the host gone, stops it.
- The top bar (#presence, `data-offline`) reads "Disconnected from server — reconnecting…" (Godot WebSocketRelay.disconnected → "Disconnected from server") while offline; back to "P1 online" once joined again.
- `lost-click-offline` now 11/11: offline status shown (`phone-0-offline-status.jpg`), click refused, Reconnect → caught up to the host's seq, 0 desyncs (`phone-2-reconnected.jpg`), End Charge Phase then reaches the host (Heroic Intervention offered to P1), and a second blip recovers with no tap.
