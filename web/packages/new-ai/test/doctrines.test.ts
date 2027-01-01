// Combat Doctrines (Space Marines): the AI knows what the active one lets a unit do, and sees the offer to choose one.
// "At the start of your Command phase, you can select one combat doctrine listed below. If you do, that combat doctrine is
// active for friendly ADEPTUS ASTARTES units with this ability until the start of your next Command phase." ASSAULT: "When this
// unit is selected to make an advance move, that advance move does not prevent this unit from being eligible to declare a
// charge." DEVASTATOR: "This unit's ranged attacks have [ASSAULT]." TACTICAL: "When this unit is selected to make a fall-back
// move, that fall-back move does not prevent this unit from being eligible to shoot and eligible to declare a charge."
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Phase } from '@w40k/engine/state';
import { createBrain, NewAiSeat } from '../src/index.ts';
import { commandExpert } from '../src/experts/command.ts';
import { doing } from '../src/experts/movement.ts';
import { shootingExpert } from '../src/experts/shooting.ts';
import type { Look, Option } from '../src/experts/types.ts';
import { onTable } from '../src/facts/world.ts';
import { newRoom } from './support/game.ts';
import { roomHost } from './support/play.ts';
import { randomRoster } from './support/roster.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

/** Space Marines' first Command phase against Orks, after an ordinary deployment. */
const start = (() => {
  const lists = [randomRoster('marines', 805, { points: 1000 }), randomRoster('orks', 806, { points: 1000 })] as const;
  const room = newRoom({ board: 'A', first: 'custodes', seed: 41, lists }, true);
  room.start();
  const st = (): Dict => room.state as Dict;
  const seats = ([1, 2] as const).map((seat) => ({ ai: new NewAiSeat(createBrain({ data: room.ctx.data as never, seat, seed: seat })), host: roomHost(room, seat) }));
  for (let n = 0; n < 3000 && !(st().meta.phase === Phase.COMMAND && st().meta.active_player === 1); n++) assert.ok(seats.some((s) => s.ai.act(s.host)), 'the game stopped');
  return { data: room.ctx.data, state: structuredClone(st()) };
})();

/** What an expert of seat 1 looks at in this state. */
function lookAt(state: Dict): Look {
  let seen: Look | null = null;
  const brain = createBrain({ data: start.data as never, seat: 1, seed: 1, experts: { command: { name: 'eye', suggest: (l) => { seen = l; return []; } } } });
  brain.next(state as never);
  assert.ok(seen);
  return seen;
}
const withDoctrine = (key: string, more: (s: Dict) => void = () => {}): Look => {
  const s = structuredClone(start.state);
  s.factions['1'].sw11e_doctrine = key;
  more(s);
  return lookAt(s);
};
const marinesOf = (look: Look) => [...look.world.bodies.values()].filter((b) => b.owner === 1 && onTable(b) && ((look.rules.state.units as Dict)[b.id].meta.abilities as Dict[]).some((a) => a.name === 'Combat Doctrines'));

test('what a unit may still do after it advanced or fell back follows from the active doctrine', () => {
  const want: Record<string, unknown> = {
    '': [{ guns: 'assault', charge: false }, { guns: 'none', charge: false }],
    assault: [{ guns: 'assault', charge: true }, { guns: 'none', charge: false }],
    devastator: [{ guns: 'all', charge: false }, { guns: 'none', charge: false }],
    tactical: [{ guns: 'assault', charge: false }, { guns: 'all', charge: true }],
  };
  for (const [key, is] of Object.entries(want)) {
    const look = withDoctrine(key);
    const b = marinesOf(look)[0]!;
    assert.deepEqual([doing(look, b, 'ADVANCE'), doing(look, b, 'FALL_BACK')], is, key || 'no doctrine');
    assert.deepEqual(doing(look, b, 'STAY'), { guns: 'all', charge: true });
  }
});

test('a doctrine changes nothing for a unit that does not have the ability', () => {
  for (const key of ['assault', 'devastator', 'tactical']) {
    const look = withDoctrine(key, (s) => { for (const u of Object.values(s.units) as Dict[]) u.meta.abilities = (u.meta.abilities ?? []).filter((a: Dict) => a.name !== 'Combat Doctrines'); });
    for (const b of look.world.bodies.values()) if (b.owner === 1 && onTable(b)) assert.deepEqual([doing(look, b, 'ADVANCE'), doing(look, b, 'FALL_BACK')], [{ guns: 'assault', charge: false }, { guns: 'none', charge: false }], `${key}: ${b.name}`);
  }
});

test('with the Devastator Doctrine an advanced unit fires all its guns, without it only the [ASSAULT] ones', () => {
  /** The guns the shooting expert would fire with unit `id` after an advance, an enemy standing 8" away. */
  const fired = (key: string, id: string, dx: number, dy: number, advanced: boolean): string[] => {
    const look = withDoctrine(key, (s) => {
      const from = s.units[id].models.find((m: Dict) => m.alive).position;
      const foe = Object.values(s.units as Dict).find((u: Dict) => u.owner === 2 && u.models.length === 1 && u.models[0].position) ?? (Object.values(s.units) as Dict[]).find((u) => u.owner === 2 && u.models[0].position);
      foe.models.forEach((m: Dict, i: number) => { m.position = { x: from.x + dx * 320 + i * 60, y: from.y + dy * 320 }; });
      if (advanced) s.units[id].flags.advanced = true;
    });
    const options = shootingExpert.suggest({ ...look, offers: [{ type: 'SELECT_SHOOTER', actor_unit_id: id }] });
    return [...new Set(options.flatMap((o) => ((o.actions[0]!.payload as Dict).assignments as Dict[]).map((a) => String(a.weapon_id))))].sort();
  };
  const assault = (look: Look, id: string): string[] => look.world.bodies.get(id)!.stats.ranged.filter((r) => r.weapon.assault).map((r) => r.weapon.id);
  const look = withDoctrine('');
  for (const b of marinesOf(look)) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    const still = fired('', b.id, dx, dy, false);
    if (!still.some((w) => !assault(look, b.id).includes(w))) continue;
    assert.deepEqual(fired('', b.id, dx, dy, true).filter((w) => !assault(look, b.id).includes(w)), [], 'no doctrine: only [ASSAULT] guns');
    assert.deepEqual(fired('devastator', b.id, dx, dy, true), still, 'Devastator Doctrine: all of them');
    return;
  }
  assert.fail('no marine unit found a target');
});

test('every offer of the Command phase becomes an option: the doctrines at no cost, a stratagem at its price', () => {
  const look = lookAt(start.state);
  const offers = [...look.offers, { type: 'USE_UNLEASH_THE_LIONS', unit_id: 'X', description: 'Unleash the Lions: split X into 3 single-model units (1 CP)', player: 1 }];
  const options = commandExpert.suggest({ ...look, offers });
  const of = (type: string): Option[] => options.filter((o) => o.actions[0]!.type === type);
  assert.equal(of('SELECT_COMBAT_DOCTRINE').length, 3);
  assert.equal(of('SKIP_COMBAT_DOCTRINE').length, 1);
  assert.ok(of('SELECT_COMBAT_DOCTRINE').every((o) => o.outcomes[0]!.bonus === 0));
  assert.ok(of('USE_UNLEASH_THE_LIONS')[0]!.outcomes[0]!.bonus! < 0, 'costs 1 CP and changes nothing the AI can see');
  const seen = new Set(options.map((o) => o.actions[0]!.type));
  for (const a of offers) assert.ok(seen.has(a.type) || a.type === 'REPLACE_SECONDARY_MISSION', `${a.type} is dropped silently`);
});

test('the swap of a secondary card, which ends the Command phase, comes up when the free offers are dealt with', () => {
  const look = lookAt(start.state);
  const swap = { type: 'REPLACE_SECONDARY_MISSION', mission_index: 0, player: 1 };
  const types = (offers: Dict[]): string[] => commandExpert.suggest({ ...look, offers }).map((o) => String(o.actions[0]!.type));
  const end = { type: 'END_COMMAND', player: 1 };
  assert.deepEqual(types([swap, { type: 'SELECT_COMBAT_DOCTRINE', doctrine_key: 'assault', player: 1 }, end]), ['SELECT_COMBAT_DOCTRINE', 'END_COMMAND']);
  assert.deepEqual(types([swap, { type: 'USE_UNLEASH_THE_LIONS', unit_id: 'X', description: '(1 CP)', player: 1 }, end]), ['USE_UNLEASH_THE_LIONS', 'END_COMMAND', 'REPLACE_SECONDARY_MISSION']);
});

test('a doctrine is chosen before the Command phase ends', () => {
  const brain = createBrain({ data: start.data as never, seat: 1, seed: 1 });
  const s = structuredClone(start.state);
  const step = brain.next(s as never)!;
  assert.equal(step.actions[0]!.type, 'SELECT_COMBAT_DOCTRINE', step.label);
});
