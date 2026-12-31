// Full games between any two lists, under the referee: does the AI play them to the end, legally? One line of JSON per game.
//   node scripts/lists.ts <list> <list> [<first seed> [<games>]] [--as=<version>]
// A list: a file of 40k/armies without .json, or orks / custodes / marines / wolves for a random one, another each game
// (orks#7 for always the seventh, marines@1000 for 1000 points), or `any`: an army picked by the seed, one game in six at 1000 points.
import { writeFileSync } from 'node:fs';
import { bestParts } from '../src/index.ts';
import type { Seat } from '../src/index.ts';
import type { BoardId } from '../test/support/game.ts';
import type { ListOf } from '../test/support/game.ts';
import { playGame } from '../test/support/play.ts';
import { Referee } from '../test/support/referee.ts';
import { version } from './match.ts';
import { dice, FACTIONS, randomRoster } from '../test/support/roster.ts';
import type { Faction } from '../test/support/roster.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

const [one, two, from = '1', games = '1'] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const dig = process.argv.find((a) => a.startsWith('--dig='))?.slice(6);
const follow = process.argv.find((a) => a.startsWith('--follow='))?.slice(9); // prints everything done with this unit
const as = process.argv.find((a) => a.startsWith('--as='))?.slice(5); // the version that plays, as scripts/match.ts names it; without it the player's
if (!one || !two) throw new Error('two lists, please');
const listFor = (what: string, seed: number): ListOf => {
  if (what === 'any') { const r = dice(seed * 31 + 7); const f = Object.keys(FACTIONS)[Math.floor(r() * 4)] as Faction; return randomRoster(f, seed, { points: seed % 500000 % 6 === 5 ? 1000 : 2000 }); }
  const [, faction, at, points] = /^([a-z]+)(?:#(\d+))?(?:@(\d+))?$/.exec(what) ?? [];
  if (!faction || !(faction in FACTIONS)) return what;
  return randomRoster(faction as Faction, at ? Number(at) : seed, points ? { points: Number(points) } : {});
};
const nameOf = (l: ListOf): string => (typeof l === 'string' ? l : l.name);

for (let seed = Number(from); seed < Number(from) + Number(games); seed++) {
  const board = (['A', 'B', 'C'] as const)[seed % 3] as BoardId;
  // the second list's own number, so that a list can meet another one of its own army
  const pair = [listFor(one, seed), listFor(two, seed + 500000)];
  const lists = (seed % 2 ? pair : [pair[1], pair[0]]) as [ListOf, ListOf];
  const refused: string[] = [];
  let referee: Referee | null = null;
  const out: Record<string, unknown> = { seed, board, lists: lists.map(nameOf), units: lists.map((l) => (typeof l === 'string' ? undefined : (l as unknown as { units: string[] }).units.join(', '))), detachments: lists.map((l) => (typeof l === 'string' ? undefined : (JSON.parse(l.text) as Dict).faction.detachments ?? (JSON.parse(l.text) as Dict).faction.detachment)) };
  try {
    const r = playGame({ board, first: 'custodes', seed, lists }, {
      limit: 2500,
      brain: (seat, data) => (as ? version(as, data, seed * 10 + seat) : bestParts()),
      onSend: (seat, action, before, room, ok, reason) => {
        referee ??= new Referee(before);
        if (follow && JSON.stringify(action).includes(follow)) {
          const m = ((room.state as Dict).units[follow]?.models ?? []) as Dict[];
          console.log(`${(room.state as Dict).meta.battle_round}:${(room.state as Dict).meta.active_player} ${ok ? '' : 'REFUSED '}${JSON.stringify(action).slice(0, 400)} -> ${m.filter((x) => x.alive && x.position).map((x) => `${(x.position.x / 40).toFixed(2)},${(x.position.y / 40).toFixed(2)}`).join(' ')}`);
        }
        const old = referee.breaches.length;
        if (ok) referee.saw(action, room.state);
        // --dig=<folder>: the state before and after each breach
        if (dig && referee.breaches.length > old) writeFileSync(`${dig}/${seed}-${referee.breaches.length}.json`, JSON.stringify({ what: referee.breaches.slice(old), action, before, after: room.state }));
        if (!ok) refused.push(`${nameOf(lists[seat - 1])}: ${String(action.type)}: ${reason}`);
      },
    });
    Object.assign(out, { ended: r.ended, round: r.round, vp: r.vp, actions: r.actions, last: r.ended ? undefined : { said: ([1, 2] as Seat[]).map((q) => r.stats[q].last), down: r.turnedDown.slice(-2), phase: (r.room.state as Dict).meta.phase, waiting: r.room.waitingOn(), questions: r.room.openDecisions().map((d) => ({ kind: d.kind, player: d.player, responses: d.responses.length, data: JSON.stringify(d).slice(0, 500) })), window: JSON.stringify((r.room.state as Dict).phase_state?.base?._window_pending ?? null).slice(0, 300) }, fallbacks: ([1, 2] as Seat[]).map((s) => r.stats[s].fallbacks), turnedDown: r.turnedDown.length, seconds: Math.round(r.seconds) });
  } catch (e) { out.threw = String((e as Error).stack).slice(0, 700); }
  const breaches = (referee as Referee | null)?.breaches ?? [];
  console.log(JSON.stringify({ ...out, ok: Boolean(out.ended) && refused.length === 0 && breaches.length === 0 && !out.threw, refused: refused.slice(0, 5), breaches: breaches.slice(0, 5) }));
}
