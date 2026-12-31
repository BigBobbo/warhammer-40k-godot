// A move in the middle of something else: a rule or stratagem lets a unit move while the phase waits, often in the
// other player's turn (surge moves 21.02, "make a normal move when shot at", ...). In the Movement phase it is an
// ordinary move that has been announced (movement.ts). In the Shooting and Fight phases it is a move of its own kind:
// the whole unit shifted as one, or the place the game finds for it.
import { PX } from '../facts/geometry.ts';
import { centre, placed, shifted, withBodies } from '../facts/world.ts';
import type { Body, World } from '../facts/world.ts';
import type { Dict } from '../position.ts';
import { unengaged } from '../placement/index.ts';
import { best, step } from './shared.ts';
import type { Look, Option } from './types.ts';

const TRY = 6;

/** The options when this seat has such a move to make, null when it has not. */
export function extraMove(look: Look, by: string): Option[] | null {
  const ps = look.rules.state.phase_state as Dict | undefined;
  const m = [ps?.shooting?._ork11e_followup, ps?.fight?.sm11e_fight_move].find((x) => x?.unit_id && Number(x.player) === look.seat) as Dict | undefined;
  if (!m) return null;
  const act = (type: string, more: Dict = {}): Dict => ({ type: `ORK11E_REACTIVE_MOVE_${type}`, player: look.seat, ...more });
  const out: Option[] = [step(look, by, 'no extra move', [act('SKIP')])];
  const b = look.world.bodies.get(String(m.unit_id));
  if (!b) return out;
  // the place the game itself finds: for a surge, as close to the nearest enemy as the roll allows
  const auto = [act('AUTO'), act('CONFIRM')];
  let there: World | null = null;
  const run = look.rules.rehearse(auto, (state) => { there = withBodies(look.world, [[b.id, standing(state as Dict, b)]]); });
  // only a surge may end engaged (21.02, 09.05)
  const free = (w: World): boolean => m.kind === 'surge' || unengaged(w.bodies.get(b.id)!, w);
  if (run.ok && there && free(there)) out.push(step(look, by, `extra move: ${b.name}`, auto, there));
  if (m.kind === 'surge') {
    // a re-roll is worth it when the roll does not bring the unit into the fight
    if (m.reroll_allowed && !m.rerolled && Number(m.roll) <= 3) out.push(step(look, by, 're-roll the surge', [act('REROLL')], look.world, 0.001));
    return out;
  }
  const c = centre(b);
  const spots = look.place.moveSpots(b, Number(m.max_inches ?? 0));
  for (const s of best(spots, (x) => look.judge.winChance(withBodies(look.world, [[b.id, shifted(b, x.at)]]), look.seat), TRY)) {
    const translation = { x: Math.round((s.at.x - c.x) * 100) / 100, y: Math.round((s.at.y - c.y) * 100) / 100 };
    if (Math.hypot(translation.x, translation.y) < 0.25 * PX) continue;
    const go = [act('STAGE', { payload: { translation } }), act('CONFIRM')];
    // the unit moves as one: a model of it may end in a wall or on somebody
    const after = withBodies(look.world, [[b.id, shifted(b, s.at)]]);
    if (!free(after) || !look.rules.rehearse(go).ok) continue;
    out.push(step(look, by, `extra move: ${b.name}`, go, after));
  }
  return out;
}

/** The unit where the game has put it. */
function standing(state: Dict, b: Body): Body {
  return placed(b, b.models.map((m) => {
    const x = ((state.units?.[m.unit]?.models ?? []) as Dict[]).find((q) => String(q.id) === m.id);
    return { x: Number(x?.position?.x ?? m.base.x), y: Number(x?.position?.y ?? m.base.y), rot: Number(x?.rotation ?? m.base.rot) };
  }));
}
