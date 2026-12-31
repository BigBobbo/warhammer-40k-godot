// Full games between any two lists, under the referee: does the AI play them to the end, legally? One line of JSON per game.
//   node scripts/lists.ts <list> <list> [<first seed> [<games>]]      lists: files of 40k/armies, without .json
import { bestParts } from '../src/index.ts';
import type { Seat } from '../src/index.ts';
import type { BoardId } from '../test/support/game.ts';
import { playGame } from '../test/support/play.ts';
import { Referee } from '../test/support/referee.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

const [one, two, from = '1', games = '1'] = process.argv.slice(2);
if (!one || !two) throw new Error('two lists, please');
for (let seed = Number(from); seed < Number(from) + Number(games); seed++) {
  const board = (['A', 'B', 'C'] as const)[seed % 3] as BoardId;
  const lists = (seed % 2 ? [one, two] : [two, one]) as [string, string];
  const refused: string[] = [];
  let referee: Referee | null = null;
  const out: Record<string, unknown> = { seed, board, lists };
  try {
    const r = playGame({ board, first: 'custodes', seed, lists }, {
      limit: 2500,
      brain: () => bestParts(),
      onSend: (seat, action, before, room, ok, reason) => {
        referee ??= new Referee(before);
        if (ok) referee.saw(action, room.state); else refused.push(`${lists[seat - 1]}: ${String(action.type)}: ${reason}`);
      },
    });
    Object.assign(out, { ended: r.ended, round: r.round, vp: r.vp, actions: r.actions, last: r.ended ? undefined : { said: ([1, 2] as Seat[]).map((q) => r.stats[q].last), down: r.turnedDown.slice(-2), phase: (r.room.state as Dict).meta.phase, waiting: r.room.waitingOn(), questions: r.room.openDecisions().map((d) => ({ kind: d.kind, player: d.player, responses: d.responses.length, data: JSON.stringify(d).slice(0, 500) })), window: JSON.stringify((r.room.state as Dict).phase_state?.base?._window_pending ?? null).slice(0, 300) }, fallbacks: ([1, 2] as Seat[]).map((s) => r.stats[s].fallbacks), turnedDown: r.turnedDown.length, seconds: Math.round(r.seconds) });
  } catch (e) { out.threw = String((e as Error).stack).slice(0, 700); }
  const breaches = (referee as Referee | null)?.breaches ?? [];
  console.log(JSON.stringify({ ...out, ok: Boolean(out.ended) && refused.length === 0 && breaches.length === 0 && !out.threw, refused: refused.slice(0, 5), breaches: breaches.slice(0, 5) }));
}
