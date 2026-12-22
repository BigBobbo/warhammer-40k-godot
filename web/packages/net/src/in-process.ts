// An in-process transport between a Room and its clients: every message goes
// through a JSON round trip (what a WebSocket would do) and is delivered
// synchronously. Used by the tests and by single-process hot-seat play; the
// relay server (S10) will put a socket where `deliver` is.

import { NetClient } from './client.ts';
import type { ClientOptions } from './client.ts';
import { wire } from './protocol.ts';
import type { ServerMessage } from './protocol.ts';
import type { Room } from './room.ts';

export class InProcessLink {
  readonly room: Room;
  readonly client: NetClient;
  connected = false;
  /** Messages the room sent while connected (the wire log, for diagnostics). */
  readonly received: ServerMessage[] = [];

  constructor(room: Room, o: Omit<ClientOptions, 'send' | 'room'>) {
    this.room = room;
    this.client = new NetClient({ ...o, room: room.id, send: (msg) => {
      if (!this.connected) return; // a dead link drops what the client sends
      if (msg.t === 'hello') return;
      this.room.receive(o.player, wire(msg));
    } });
  }

  /** Open the connection: the client says hello (with lastSeq if it has a state). */
  connect(): boolean {
    this.connected = true;
    const ok = this.room.connect(wire(this.client.hello()) as Extract<ReturnType<NetClient['hello']>, { t: 'hello' }>, (msg) => {
      if (!this.connected) return;
      const m = wire(msg);
      this.received.push(m);
      this.client.receive(m);
    });
    if (!ok) this.connected = false;
    return ok;
  }

  /** Kill the connection (tab closed / network drop). The client keeps its state unless told otherwise. */
  kill(): void {
    if (!this.connected) return;
    this.connected = false;
    this.room.disconnect(this.client.o.player);
  }
}
