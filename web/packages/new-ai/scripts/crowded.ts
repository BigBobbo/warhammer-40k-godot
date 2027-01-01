// Does everybody fit? Only the setup of games between random lists, and only of armies that need a lot of room: every unit has to be set up,
// the rules know no way out. Prints each game where somebody could not go on, and how many there were.
//   node scripts/crowded.ts <version, as in match.ts> <first seed> <seconds> [room an army needs at least: models x base in mm, squared; 200000 = the top fifth]
import { createBrain, NewAiSeat } from '../src/index.ts';
import type { Seat } from '../src/index.ts';
import { Phase } from '@w40k/engine/state';
import { newRoom } from '../test/support/game.ts';
import type { GameSetup } from '../test/support/game.ts';
import { roomHost } from '../test/support/play.ts';
import { version } from './match.ts';
import { settingFor } from './practice.ts';

interface U { readonly owner: number; readonly status: number; readonly meta: { readonly name: string }; readonly models: readonly { readonly base_mm: number }[] }
const SETTING_UP: readonly number[] = [Phase.FORMATIONS, Phase.DEPLOYMENT, Phase.REDEPLOYMENT, Phase.ROLL_OFF];

/** Sets both armies up; the units that are left over when nobody can go on. null: the armies need less room than `least`. */
export function setUp(setup: GameSetup, text: string, least = 0): string[] | null {
  const room = newRoom(setup, true);
  const units = (): U[] => Object.values(room.state.units as Record<string, unknown>) as U[];
  const need = (o: number): number => units().filter((u) => u.owner === o).reduce((n, u) => n + u.models.length * u.models[0]!.base_mm ** 2, 0);
  if (Math.max(need(1), need(2)) < least) return null;
  room.start();
  const seats = ([1, 2] as const).map((seat: Seat) => ({ ai: new NewAiSeat(createBrain({ data: room.ctx.data as never, seat, seed: setup.seed * 10 + seat, ...version(text, room.ctx.data, setup.seed * 10 + seat) })), host: roomHost(room, seat) }));
  const busy = (): boolean => SETTING_UP.includes(Number(room.state.meta.phase));
  for (let n = 0; busy() && n < 800 && seats.some((s) => s.ai.act(s.host)); n++);
  return busy() ? [`phase ${Number(room.state.meta.phase)}`, ...units().filter((u) => u.status === 0).map((u) => `${u.owner} ${u.meta.name} ${u.models.length}x${u.models[0]!.base_mm}`)] : [];
}

if (import.meta.main) {
  const [text = 'hand', from = '1', seconds = '60', least = '200000'] = process.argv.slice(2);
  const end = Date.now() + Number(seconds) * 1000;
  let [fine, stuck] = [0, 0];
  for (let seed = Number(from); Date.now() < end; seed++) {
    const left = setUp(settingFor(seed, false).setup, text, Number(least));
    if (left?.length === 0) fine++; else if (left) { stuck++; console.log('STUCK', seed, left.join('; ')); }
  }
  console.log(`${text.slice(-40)}: ${fine} set up, ${stuck} stuck`);
}
