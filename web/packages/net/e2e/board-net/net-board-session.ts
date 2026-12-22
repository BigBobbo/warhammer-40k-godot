// The thin adapter where the board (UI) meets the net (transport): a
// BoardUI session whose state is the NetClient's copy of the room's state.
//   * validate / trial run the engine locally on a scratch copy (preview);
//   * dispatchAll SENDS the actions to the room (WsClientLink) and returns
//     "sent" — the state changes when the room's results arrive (sync());
//   * no undo online.
// It subclasses LiveSession only because BoardUI is typed with that class
// (asked Z2 for a BoardSession interface; then this implements it instead).
import { LiveSession } from '@w40k/board';
import type { ContextFactory, Verdict } from '@w40k/board';
import type { WsClientLink } from '@w40k/net/ws-client';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
type Dict = { [key: string]: any };

export class NetBoardSession extends LiveSession {
  readonly link: WsClientLink;
  /** Actions sent and not yet answered by a result or a rejection. */
  inFlight = 0;

  constructor(link: WsClientLink, make: ContextFactory) {
    super(link.client.state as Dict, make);
    this.link = link;
  }

  /** Take the client's state (after every message from the room). */
  sync(): void {
    if (this.link.client.state !== null) this.state = this.link.client.state;
  }

  override dispatch(action: Dict): never {
    throw new Error(`NetBoardSession: actions go to the room (dispatchAll), not ${String(action.type)}`);
  }

  override dispatchAll(actions: Dict[]): Verdict {
    const t = this.trial(actions);
    if (!t.valid) return t;
    for (const a of actions) this.link.client.submit(a, `ui${++this.inFlight}`);
    return { valid: true, reason: '', failedAt: -1 };
  }

  /** Online: no undo (the room is the authority). */
  override undo(): void {}
}
