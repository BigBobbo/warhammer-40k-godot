// One expert asked for more ideas (BrainOptions.wide): it has more to say, the others do not notice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Phase } from '@w40k/engine/state';
import { createBrain, FIRST_TEAM, imagineTurn, NewAiSeat, redact } from '../src/index.ts';
import type { Expert, ExpertTeam, Seat } from '../src/index.ts';
import { newRoom } from './support/game.ts';
import { playGame, roomHost } from './support/play.ts';

test('three times the ideas: more options from the expert that is asked, the same from the others', () => {
  const most = new Map<string, [number, number]>();
  const spied = Object.fromEntries((Object.entries(FIRST_TEAM) as [keyof ExpertTeam, Expert][]).map(([k, e]): [string, Expert] => [k, {
    ...e,
    suggest: (look) => {
      const usual = e.suggest({ ...look, wide: 1 });
      const wide = e.suggest({ ...look, wide: 3 });
      const n = most.get(k) ?? [0, 0];
      most.set(k, [n[0] + usual.length, n[1] + wide.length]);
      assert.equal(look.wide, k === 'charge' ? 3 : 1, `${k} is asked for ${look.wide} times`);
      return usual;
    },
  }])) as unknown as ExpertTeam;
  const r = playGame({ board: 'A', first: 'orks', seed: 4 }, { limit: 420, brain: () => ({ experts: spied, wide: { expert: 'charge', times: 3 } }) });
  assert.ok(r.round >= 2, `round ${r.round}`);
  // the Command phase has no more to offer than the game does
  for (const k of ['setup', 'movement', 'shooting', 'charge', 'fight']) { const [a, b] = most.get(k)!; assert.ok(b > a, `${k}: ${a} and ${b}`); }
});

test('a turn imagined from before the battle runs to the end of the first turns of the battle', () => {
  const g = newRoom({ board: 'A', first: 'custodes', seed: 5 }, true);
  g.start();
  const seats = ([1, 2] as const).map((seat: Seat) => ({ ai: new NewAiSeat(createBrain({ data: g.ctx.data as never, seat, seed: seat })), host: roomHost(g, seat) }));
  while (Number(g.state.meta.phase) !== Phase.DEPLOYMENT) assert.ok(seats.some((s) => s.ai.act(s.host)));
  const from = redact(g.state, 1);
  const run = (turns: number) => imagineTurn(from, { data: g.ctx.data as never, dice: 3, turns, limit: 1200, questions: g.openDecisions() }).state.meta;
  const one = run(1);
  assert.deepEqual([one.battle_round, Number(one.phase) >= Phase.COMMAND], [1, true]);
  assert.equal(run(2).battle_round, 2);
});
