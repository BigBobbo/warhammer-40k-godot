// The policies the arena can seat: the app's advice as it was ('v1'), as it is ('v2': coach.mjs), and three
// yardsticks ('idle': nobody moves; 'rush': everything walks at the nearest objective it does not hold;
// 'berserk': everything goes for the nearest enemy unit and charges it when it can).
import { join } from 'path';
import { existsSync } from 'fs';
import { pathToFileURL } from 'url';
import { baselinePolicy } from '../../src/arena.mjs';
import { objectiveGap, unitGap } from '../../src/nextturn.mjs';

const idle = { name: 'idle', plan: () => [], targets: () => null };
const rush = {
  name: 'rush',
  plan: (c) => c.mine.map(u => {
    let best = null;
    for (const o of c.objs) { const g = objectiveGap(u, o, c.geo.pieces); if (g > 0 && (!best || g < best.g)) best = { o, g }; }
    if (!best) return { unit: u.key, kind: 'stay', x: u.x, y: u.y, dist: 0 };
    const len = Math.hypot(best.o.x - u.x, best.o.y - u.y) || 1, d = Math.min(u.move ?? 6, best.g + 0.75);
    return { unit: u.key, kind: 'take', obj: best.o.id, label: best.o.label, x: u.x + (best.o.x - u.x) / len * d, y: u.y + (best.o.y - u.y) / len * d, dist: d };
  }),
  targets: () => null,
};
const berserk = {
  name: 'berserk',
  plan: (c) => c.mine.map(u => {
    let best = null;
    for (const t of c.theirs) { const g = unitGap(u, t); if (!best || g < best.g) best = { t, g }; }
    if (!best) return { unit: u.key, kind: 'stay', x: u.x, y: u.y, dist: 0 };
    const t = best.t, len = Math.hypot(t.x - u.x, t.y - u.y) || 1, M = u.move ?? 6;
    // within its Move + 9": the move and a charge; else an Advance when it has nothing to shoot, a move when it has
    if (u.melee && best.g <= M + 9) { const d = Math.max(0, best.g - 0.5); return { unit: u.key, kind: 'charge', target: t.key, label: t.name, x: u.x + (t.x - u.x) / len * d, y: u.y + (t.y - u.y) / len * d, dist: d }; }
    const far = !(u.ranges ?? []).some(r => r >= best.g - M), d = Math.min(far ? M + 3.5 : M, Math.max(0, best.g - 3));
    return { unit: u.key, kind: 'advance', label: t.name, adv: far, x: u.x + (t.x - u.x) / len * d, y: u.y + (t.y - u.y) / len * d, dist: d };
  }),
  targets: () => null,
};
export const POLICIES = { v1: baselinePolicy, idle, rush, berserk };
export async function policy(name) {
  if (POLICIES[name]) return POLICIES[name];
  if (name === 'v2' || name.startsWith('v2:')) {
    const C = await import('../../src/coach.mjs');
    // ("deploy": "back" | "forward" is the arena's own: how the army is set up before the coach plays it)
    const { deploy, ...params } = name.includes(':') ? JSON.parse(name.slice(3)) : {};
    const pol = C.coachPolicy(params);
    if (!deploy) return pol;
    const AR = await import('../../src/arena.mjs');
    return { ...pol, name, deploy: (units, X, table, rnd) => AR.autoDeploy(units, X, table, rnd, { style: deploy }) };
  }
  // 'old' / 'old:{...}': the coach of another checkout (ARENA_OLD = its server directory, or its repository root), to
  // play a change against what was there before - the rest of the game (the lists, the dice, the pair tables) is this
  // checkout's. Both layouts work: the server tree's public/calc/coach.mjs (before Phase 0 S7) and web/apps/calc/src/coach.mjs.
  if (name === 'old' || name.startsWith('old:')) {
    if (!process.env.ARENA_OLD) throw new Error('policy "old": set ARENA_OLD to the server directory (or the root) of the other checkout');
    const O = process.env.ARENA_OLD;
    const tries = [join(O, 'public', 'calc', 'coach.mjs'), join(O, 'server', 'public', 'calc', 'coach.mjs'),
      join(O, '..', 'web', 'apps', 'calc', 'src', 'coach.mjs'), join(O, 'web', 'apps', 'calc', 'src', 'coach.mjs')];
    const file = tries.find(f => existsSync(f));
    if (!file) throw new Error(`policy "old": no coach.mjs under ARENA_OLD=${O} (looked for ${tries.join(', ')})`);
    const C = await import(pathToFileURL(file).href);
    return { ...C.coachPolicy(name.includes(':') ? JSON.parse(name.slice(4)) : {}), name };
  }
  throw new Error(`unknown policy ${name}`);
}
