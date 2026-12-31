// Both seats of one room on one device (a turn played in the head, test and training games): who is asked what. Models out of
// coherency (03.03) are the one question the room asks once for both players; here each seat gets the part about its own units.
import type { Decision, Room } from '@w40k/net';
import type { Dict, Seat } from './position.ts';

const split = (room: Room, d: Decision): number[] | null => {
  if (d.kind !== 'coherency_removal') return null;
  const now = ((room.state.phase_state as Dict)?.scoring?._coherency_removal_pending ?? []) as Dict[];
  return now.length === 0 ? null : now.map((x) => Number(x.player ?? d.actingPlayer));
};

export function questionsOf(room: Room, seat: Seat): Decision[] {
  return room.openDecisions().flatMap((d) => {
    const owners = split(room, d);
    if (!owners) return d.player === seat ? [d] : [];
    return owners.includes(seat) ? [{ ...d, player: seat, actingPlayer: seat }] : [];
  });
}

/** The seat the game waits for; the other one when only its units are out of coherency. */
export function waitingFor(room: Room): number {
  for (const d of room.openDecisions()) { const owners = split(room, d); if (owners) return owners[0]!; }
  return room.waitingOn();
}

export function answerTo(room: Room, seat: Seat, q: Decision, action: Dict): ReturnType<Room['decide']> {
  return room.decide(room.openDecisions().find((d) => d.id === q.id)?.player ?? seat, q.id, action);
}
