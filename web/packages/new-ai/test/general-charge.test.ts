// The general charge model's surroundings: the list it chooses from, and that it is a real model (check 1 of .llm/new-ai-phase-models.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { Phase } from '@w40k/engine/state';
import { createBrain, createChargeExpert, createGeneralMoveModel, NewAiSeat } from '../src/index.ts';
import type { Look, MoveModel } from '../src/index.ts';
import { chargeExpert, DECLARING, landIdeas, NOT_CHARGING, reached } from '../src/experts/charge.ts';
import { bodyGap, ENGAGED } from '../src/facts/threat.ts';
import { withBodies } from '../src/facts/world.ts';
import { settingFor } from '../scripts/practice.ts';
import { newRoom } from './support/game.ts';
import { roomHost } from './support/play.ts';

/** Plays a game between random lists up to the end of round `rounds`; `charge` is the charge expert of both seats. */
function play(seed: number, rounds: number, charge: typeof chargeExpert): ReturnType<typeof newRoom> {
  const room = newRoom(settingFor(seed, false).setup, true);
  room.start();
  const seats = ([1, 2] as const).map((seat) => ({ ai: new NewAiSeat(createBrain({ data: room.ctx.data as never, seat, seed: seed * 10 + seat, experts: { charge } })), host: roomHost(room, seat) }));
  for (let n = 0; n < 4000 && Number(room.state.meta.battle_round) <= rounds && !room.state.meta.game_ended && seats.some((s) => s.ai.act(s.host)); n++);
  return room;
}

test('the list of charge ends: every one engaged with its targets; today\'s are among them; the rules take nearly all of them, the random ones too', () => {
  const n = { listed: 0, refused: 0, any: 0, anyRefused: 0, landings: 0, bent: 0 };
  play(17000030, 3, { ...chargeExpert, suggest(look: Look) { // a game with charges that have to go round something
    const a = look.offers.find((x) => x.type === 'APPLY_CHARGE_MOVE');
    const b = a && look.world.bodies.get(String(a.actor_unit_id));
    if (a && b) {
      n.landings++;
      let s = 7;
      const random = (): number => (s = (s * 48271) % 2147483647) / 2147483647;
      const list = landIdeas(look, b, reached(a), Number(a.rolled_distance));
      for (const i of list) {
        assert.ok([...look.world.bodies.values()].some((e) => e.owner !== b.owner && e.where === 'table' && bodyGap(i.at, e) <= ENGAGED + 1), i.option.label);
        n.listed++;
        if (Object.values(i.option.actions[0]!.payload.per_model_paths as Record<string, unknown[]>).some((p) => p.length > 2)) n.bent++;
        if (!look.rules.rehearse(i.option.actions).ok) n.refused++;
      }
      for (const i of landIdeas(look, b, reached(a), Number(a.rolled_distance), { count: 6, random })) { n.any++; if (!look.rules.rehearse(i.option.actions).ok) n.anyRefused++; }
    }
    return chargeExpert.suggest(look);
  } });
  assert.ok(n.landings >= 3 && n.listed >= 10 && n.any >= 5 && n.bent > 0, JSON.stringify(n));
  assert.ok(n.refused <= n.listed * 0.25 && n.anyRefused <= n.any * 0.25, JSON.stringify(n));
});

test('the expert does what the model says: with one that wants every charge every unit declares, with one that wants none nobody does', () => {
  const says = (wants: boolean): MoveModel => ({ name: 'stand-in', scorer: () => (_b, _at, kind) => ((kind === 'STAY') === wants ? 0 : 1) });
  const declared = (wants: boolean): number => {
    let n = 0;
    const e = createChargeExpert({ model: says(wants) });
    play(17000020, 2, { ...e, suggest(look: Look) {
      const o = e.suggest(look);
      const busy = look.offers.some((x) => ['CHARGE_ROLL', 'APPLY_CHARGE_MOVE', 'COMPLETE_UNIT_CHARGE'].includes(x.type)); // another unit's charge is half done
      const offered = !busy && look.offers.some((x) => x.type === 'DECLARE_CHARGE');
      if (offered) { const d = o.filter((x) => x.actions[0]?.type === 'DECLARE_CHARGE').length; n += d; assert.equal(d > 0, wants); }
      return o;
    } });
    return n;
  };
  assert.equal(declared(false), 0);
  assert.ok(declared(true) >= 2);
});

const weights = new URL('../weights/general-charge-1.json', import.meta.url);
test('a real model: the same charge gets another score in another position', { skip: existsSync(weights) ? false : 'not trained yet' }, () => {
  const model = createGeneralMoveModel(JSON.parse(readFileSync(weights, 'utf8')) as never);
  let seen = 0;
  play(17000020, 3, { ...chargeExpert, suggest(look: Look) {
    const a = look.offers.find((x) => x.type === 'DECLARE_CHARGE');
    const b = a && look.world.bodies.get(String(a.actor_unit_id));
    if (b && seen < 5) {
      assert.equal(look.world.phase, Phase.CHARGE);
      const value = (w: Look['world']): number => { const s = model.scorer(w)!; return s(b, b, DECLARING.kind, false, DECLARING.can) - s(b, b, NOT_CHARGING.kind, false, NOT_CHARGING.can); };
      const friend = [...look.world.bodies.values()].find((x) => x.owner === b.owner && x !== b && x.where === 'table');
      if (friend) { seen++; assert.notEqual(value(look.world), value(withBodies(look.world, [[friend.id, null]]))); assert.notEqual(value(look.world), 0); }
    }
    return chargeExpert.suggest(look);
  } });
  assert.ok(seen >= 3);
});
