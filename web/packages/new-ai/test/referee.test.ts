// The referee has to catch what it is there for: each case plants one broken rule and one legal twin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newRoom } from './support/game.ts';
import { Referee } from './support/referee.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON
type At = readonly [number, number];

const fresh: Dict = { ...structuredClone(newRoom({ board: 'A', first: 'custodes', seed: 1 }).state as Dict), phase_state: {} };
const PROSECUTORS = 'U_PROSECUTOR_SQUAD_A';
const ALLARUS = 'U_ALLARUS_CUSTODIANS_A';
const BOYZ = 'U_STORMBOYZ_A';
const WAGON = 'U_GUNWAGON_A';

/** Positions in inches; every other unit is off the table. */
function table(units: Record<string, readonly At[]>): Dict {
  const s = structuredClone(fresh);
  for (const u of Object.values(s.units) as Dict[]) {
    const at = units[u.id];
    u.status = at ? 2 : 0;
    u.attached_to = null;
    u.models.forEach((m: Dict, i: number) => { m.alive = Boolean(at?.[i]); m.position = at?.[i] ? { x: at[i][0] * 40, y: at[i][1] * 40 } : null; m.rotation = 0; });
  }
  return s;
}
const row = (x: number, y: number, n: number, step = 1.6): At[] => Array.from({ length: n }, (_, i) => [x + i * step, y] as const);

/** Moves the unit's models by (dx, dy) the way a seat does and returns the state after. */
function walk(r: Referee, s: Dict, id: string, begin: string, to: readonly At[], active: Dict = {}): Dict {
  r.saw({ type: begin, actor_unit_id: id }, s);
  const after = structuredClone(s);
  to.forEach(([x, y], i) => {
    r.saw({ type: 'STAGE_MODEL_MOVE', actor_unit_id: id, payload: { model_id: s.units[id].models[i].id, model_source_unit_id: id, dest: [x * 40, y * 40], rotation: 0 } }, s);
    after.units[id].models[i].position = { x: x * 40, y: y * 40 };
  });
  after.phase_state.movement = { active_moves: { [id]: active } };
  r.saw({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: id }, after);
  return after;
}

const catches = (name: string, rule: RegExp, run: (broken: boolean) => string[]): void => {
  test(`the referee catches ${name}`, () => {
    assert.deepEqual(run(false), [], 'the legal twin');
    const found = run(true);
    assert.ok(found.some((b) => rule.test(b)), `found only: ${found.join(' | ') || 'nothing'}`);
  });
};

// an open strip of board A (no dense terrain) for the plain cases
const dense = (fresh.board.terrain_features as Dict[]).filter((f) => f.piece_class === 'feature' && f.category === 'dense').map((f) => (f.polygon?.data ?? f.polygon) as Dict[]);
const box = (p: Dict[]): { x0: number; x1: number; y0: number; y1: number } => ({ x0: Math.min(...p.map((q) => q.x)) / 40, x1: Math.max(...p.map((q) => q.x)) / 40, y0: Math.min(...p.map((q) => q.y)) / 40, y1: Math.max(...p.map((q) => q.y)) / 40 });
function open(w: number, h: number): At {
  for (let y = 1; y < 60 - h; y++) for (let x = 1; x < 44 - w; x++) if (dense.map(box).every((b) => b.x1 < x || b.x0 > x + w || b.y1 < y || b.y0 > y + h)) return [x, y];
  throw new Error('no open ground');
}
const [X, Y] = open(12, 10);

catches('a move that is too long', /normal distance/, (bad) => {
  const s = table({ [PROSECUTORS]: row(X + 1, Y + 1, 4) });
  const r = new Referee(s);
  walk(r, s, PROSECUTORS, 'BEGIN_NORMAL_MOVE', row(X + 1, Y + (bad ? 9 : 6), 4));
  return r.breaches;
});

catches('a unit split in two', /coherency/, (bad) => {
  const s = table({ [PROSECUTORS]: row(X + 1, Y + 1, 4) });
  const r = new Referee(s);
  const to = row(X + 1, Y + 2, 4);
  walk(r, s, PROSECUTORS, 'BEGIN_NORMAL_MOVE', bad ? [to[0], to[1], [to[2][0] + 2.5, to[2][1]], [to[3][0] + 2.5, to[3][1]]] : to);
  return r.breaches;
});

catches('a move ending in engagement range', /ends unengaged/, (bad) => {
  const s = table({ [PROSECUTORS]: row(X + 1, Y + 1, 2), [BOYZ]: row(X + 1, Y + 9, 2) });
  const r = new Referee(s);
  walk(r, s, PROSECUTORS, 'BEGIN_NORMAL_MOVE', row(X + 1, Y + (bad ? 6.5 : 4), 2));
  return r.breaches;
});

catches('a move through an enemy', /not through enemies/, (bad) => {
  const s = table({ [PROSECUTORS]: [[X + 3, Y + 1]], [BOYZ]: [[bad ? X + 3 : X + 7, Y + 3.7]] });
  s.units[PROSECUTORS].meta.stats.move = 9;
  const r = new Referee(s);
  walk(r, s, PROSECUTORS, 'BEGIN_NORMAL_MOVE', [[X + 3, Y + 7.6]]);
  return r.breaches.filter((b) => !/moves when unengaged/.test(b));
});

catches('a vehicle driving through a wall', /not through walls/, (bad) => {
  const b = dense.map(box).find((q) => q.x0 > 7 && q.x1 < 37 && q.y0 > 9 && q.y1 < 51)!;
  const s = table({ [WAGON]: [[b.x0 - 4, bad ? (b.y0 + b.y1) / 2 : 1.5]] });
  s.units[WAGON].meta.stats.move = 40;
  const r = new Referee(s);
  walk(r, s, WAGON, 'BEGIN_NORMAL_MOVE', [[b.x1 + 4, bad ? (b.y0 + b.y1) / 2 : 1.5]]);
  return r.breaches.filter((x) => bad ? /through/.test(x) : /through/.test(x) && b.y0 > 4);
});

catches('a model left standing in a wall', /not in a wall/, (bad) => {
  const b = box(dense.find((p) => p.length === 4)!);
  const s = table({ [PROSECUTORS]: [[X + 2, Y + 2]] });
  const r = new Referee(s);
  const after = structuredClone(s);
  const [x, y] = bad ? [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2] : [X + 4, Y + 4];
  after.units[PROSECUTORS].models[0].position = { x: x * 40, y: y * 40 };
  r.saw({ type: 'CONSOLIDATE', actor_unit_id: PROSECUTORS }, after);
  return r.breaches;
});

catches('models standing on each other', /not on another model/, (bad) => {
  const s = table({ [PROSECUTORS]: row(X + 1, Y + 1, 2) });
  const r = new Referee(s);
  walk(r, s, PROSECUTORS, 'BEGIN_NORMAL_MOVE', row(X + 1, Y + 2, 2, bad ? 0.5 : 1.6));
  return r.breaches;
});

catches('deployment outside the zone', /own zone/, (bad) => {
  const zone = (fresh.board.deployment_zones as Dict[]).find((z) => z.player === 1)!.poly as Dict[];
  const mid = { x: zone.reduce((a, p) => a + p.x, 0) / zone.length, y: zone.reduce((a, p) => a + p.y, 0) / zone.length };
  const s = table({});
  const r = new Referee(s);
  const [cx, cy] = bad ? [mid.x, 30] : [mid.x, mid.y];
  r.saw({ type: 'DEPLOY_UNIT', unit_id: PROSECUTORS }, table({ [PROSECUTORS]: row(cx, cy, 2) }));
  return r.breaches.filter((b) => !/in a wall/.test(b));
});

const gun = (s: Dict): Dict => (s.units[PROSECUTORS].meta.weapons as Dict[]).find((w) => /ranged/i.test(w.type))!;
const shoot = (s: Dict): Dict => ({ type: 'SHOOT', actor_unit_id: PROSECUTORS, payload: { assignments: [{ weapon_id: `${String(gun(s).name).toLowerCase().replace(/[^a-z0-9]+/g, '_')}_ranged`, target_unit_id: BOYZ, model_ids: [s.units[PROSECUTORS].models[0].id] }] } });

catches('a shot out of range', /in range/, (bad) => {
  const s = table({ [PROSECUTORS]: [[2, 2]], [BOYZ]: [[2, 2 + Number(gun(fresh).range) + (bad ? 4 : -2)]] });
  const r = new Referee(s);
  r.saw(shoot(s), s);
  return r.breaches;
});

catches('a unit shooting twice', /one shooting a phase/, (bad) => {
  const s = table({ [PROSECUTORS]: [[2, 2]], [BOYZ]: [[2, 12]] });
  const r = new Referee(s);
  r.saw(shoot(s), s);
  if (bad) r.saw(shoot(s), s);
  return r.breaches;
});

catches('a charge after advancing', /no charge after advancing/, (bad) => {
  const s = table({ [PROSECUTORS]: row(X + 1, Y + 1, 2), [BOYZ]: row(X + 1, Y + 9, 2) });
  const r = new Referee(s);
  const after = walk(r, s, PROSECUTORS, bad ? 'BEGIN_ADVANCE' : 'BEGIN_NORMAL_MOVE', row(X + 1, Y + 2, 2), { advance_roll: 3 });
  r.saw({ type: 'DECLARE_CHARGE', actor_unit_id: PROSECUTORS }, after);
  return r.breaches;
});

// Kult of Speed's Adrenaline Junkies lets SPEED FREEKS charge after falling back; nobody else in the army may
catches('a charge after falling back', /no charge after falling back/, (bad) => {
  const id = bad ? WAGON : 'U_RUKKATRUKK_SQUIGBUGGIES_A';
  const s = table({ [id]: [[X + 5, Y + 2]], [PROSECUTORS]: row(X + 1, Y + 9, 2) });
  const r = new Referee(s);
  const after = walk(r, s, id, 'BEGIN_FALL_BACK', [[X + 5, Y + 2.5]]);
  r.saw({ type: 'DECLARE_CHARGE', actor_unit_id: id }, after);
  return r.breaches.filter((b) => /DECLARE_CHARGE/.test(b));
});

// ... and after advancing
catches('a charge after advancing by the wrong unit', /no charge after advancing/, (bad) => {
  const id = bad ? WAGON : 'U_RUKKATRUKK_SQUIGBUGGIES_A';
  const s = table({ [id]: [[X + 5, Y + 2]], [PROSECUTORS]: row(X + 1, Y + 9, 2) });
  const r = new Referee(s);
  const after = walk(r, s, id, 'BEGIN_ADVANCE', [[X + 5, Y + 2.5]], { advance_roll: 3 });
  r.saw({ type: 'DECLARE_CHARGE', actor_unit_id: id }, after);
  return r.breaches.filter((b) => /DECLARE_CHARGE/.test(b));
});

// the Solar Watch stratagem At Spear's Length allows it, for a fall-back move
catches('shooting after falling back', /no shooting after falling back/, (bad) => {
  const s = table({ [PROSECUTORS]: row(X + 1, Y + 1, 2), [BOYZ]: row(X + 1, Y + 9, 2) });
  const r = new Referee(s);
  r.saw({ type: 'BEGIN_FALL_BACK', actor_unit_id: PROSECUTORS }, s);
  if (!bad) r.saw({ type: 'USE_WINDOW_STRATAGEM', stratagem_id: 'faction_ac_solar_watch_at_spears_length', target_unit_id: PROSECUTORS }, s);
  r.saw({ type: 'SHOOT', actor_unit_id: PROSECUTORS, payload: { assignments: [] } }, s);
  return r.breaches.filter((b) => /SHOOT/.test(b));
});

// the Might of the Moritoi stratagem Unceasing Onslaught lets a Dreadnought charge after advancing; it does nothing for other units
catches('Unceasing Onslaught on a unit that is no Dreadnought', /no charge after advancing/, (bad) => {
  const id = bad ? ALLARUS : 'U_TELEMON_HEAVY_DREADNOUGHT_A';
  const s = table({ [id]: [[X + 5, Y + 2]], [BOYZ]: row(X + 1, Y + 12, 2) });
  s.meta.phase = 7;
  const r = new Referee(s);
  const after = walk(r, s, id, 'BEGIN_ADVANCE', [[X + 5, Y + 2.5]], { advance_roll: 3 });
  r.saw({ type: 'USE_WINDOW_STRATAGEM', stratagem_id: 'faction_ac_might_of_the_moritoi_unceasing_onslaught', target_unit_id: id }, after);
  r.saw({ type: 'DECLARE_CHARGE', actor_unit_id: id }, after);
  return r.breaches.filter((b) => /DECLARE_CHARGE/.test(b));
});

// a fall back called off before any model moved is no fall back; one that has moved is
catches('a fall back that moved and then claims to have stayed', /no shooting after falling back/, (bad) => {
  const s = table({ [PROSECUTORS]: row(X + 1, Y + 1, 2), [BOYZ]: row(X + 1, Y + 3, 2) });
  const r = new Referee(s);
  r.saw({ type: 'BEGIN_FALL_BACK', actor_unit_id: PROSECUTORS }, s);
  const after = structuredClone(s);
  if (bad) after.units[PROSECUTORS].models[0].position.y -= 40;
  r.saw({ type: 'REMAIN_STATIONARY', actor_unit_id: PROSECUTORS }, after);
  r.saw({ type: 'SHOOT', actor_unit_id: PROSECUTORS, payload: { assignments: [] } }, after);
  return r.breaches.filter((b) => /09\.07/.test(b));
});

// 10.06: a vehicle may shoot the enemy it is itself engaged with (2" or less), also when others are engaged with it too
catches('a shot into the melee of others', /17\.03/, (bad) => {
  const s = table({ [WAGON]: [[X + 5, Y + 2]], [PROSECUTORS]: [[X + 5, Y + 20]], [BOYZ]: [[X + 5, Y + 20]] });
  const [wagon, foe, boy] = [s.units[WAGON].models[0], s.units[PROSECUTORS].models[0], s.units[BOYZ].models[0]];
  const r0 = Number(foe.base_mm) / 25.4 / 2;
  const deep = Number(wagon.base_dimensions.width) / 25.4 / 2;
  const y = Y + 2 + (bad ? 2.1 : 1.98) + r0;
  foe.position = { x: (X + 5) * 40, y: (y + deep) * 40 };
  boy.position = { x: (X + 5) * 40, y: (y + deep + 2) * 40 };
  const r = new Referee(s);
  const gun = s.units[WAGON].meta.weapons.find((w: Dict) => /ranged/i.test(w.type));
  r.saw({ type: 'SHOOT', actor_unit_id: WAGON, payload: { assignments: [{ weapon_id: `${gun.name}_ranged`, target_unit_id: PROSECUTORS, model_ids: [wagon.id] }] } }, s);
  return r.breaches.filter((b) => /17\.03/.test(b));
});

catches('a charge longer than its roll', /11\.04/, (bad) => {
  const s = table({ [PROSECUTORS]: row(X + 1, Y + 1, 1), [BOYZ]: row(X + 1, Y + 8, 1) });
  s.phase_state.charge = { pending_charges: { [PROSECUTORS]: { dice_rolls: bad ? [1, 2] : [4, 3] } } };
  const r = new Referee(s);
  const after = structuredClone(s);
  after.units[PROSECUTORS].models[0].position = { x: (X + 1) * 40, y: (Y + 6.5) * 40 };
  r.saw({ type: 'APPLY_CHARGE_MOVE', actor_unit_id: PROSECUTORS, payload: { target_unit_ids: [BOYZ], per_model_paths: { [s.units[PROSECUTORS].models[0].id]: [[(X + 1) * 40, (Y + 1) * 40], [(X + 1) * 40, (Y + 6.5) * 40]] } } }, after);
  return r.breaches;
});

catches('a pile-in away from the enemy', /closer/, (bad) => {
  const s = table({ [PROSECUTORS]: row(X + 1, Y + 3, 1), [BOYZ]: row(X + 1, Y + 5.5, 1) });
  const r = new Referee(s);
  const after = structuredClone(s);
  after.units[PROSECUTORS].models[0].position = { x: (X + 1) * 40, y: (Y + (bad ? 2.8 : 3.6)) * 40 };
  r.saw({ type: 'PILE_IN', actor_unit_id: PROSECUTORS, movements: { 0: [0, 0] } }, after);
  return r.breaches;
});

catches('an objective consolidation that should have gone for the enemy instead', /objective consolidation only with no enemy/, (bad) => {
  const o = (fresh.board.objectives as Dict[]).find((x) => x.designation === 'central')!;
  const [x, y] = [o.position.x / 40, o.position.y / 40];
  const s = table({ [PROSECUTORS]: [[x, y]], [BOYZ]: [[x, y + (bad ? 4 : 9)]] });
  const r = new Referee(s);
  const after = structuredClone(s);
  after.units[PROSECUTORS].models[0].position = { x: x * 40, y: y * 40 - 10 };
  r.saw({ type: 'CONSOLIDATE', unit_id: PROSECUTORS, movements: { 0: { x: x * 40, y: y * 40 - 10 } }, chosen_mode: 'objective', chosen_objective: o.id }, after);
  return r.breaches;
});

test("CALISTUS gives 2\" more only to a Solar Watch unit that used it", () => {
  const s = table({ [ALLARUS]: row(X + 1, Y + 1, 2, 2.5) });
  s.meta.phase = 7;
  s.meta.active_player = 1;
  const far = Number(s.units[ALLARUS].meta.stats.move) + 1.5;
  const go = (state: Dict, uses: boolean): string[] => {
    const r = new Referee(state);
    r.saw({ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: ALLARUS }, state);
    if (uses) r.saw({ type: 'USE_WINDOW_STRATAGEM', stratagem_id: 'cus11e_katah_calistus', target_unit_id: ALLARUS }, state);
    const after = structuredClone(state);
    row(X + 1, Y + 1 + far, 2, 2.5).forEach(([x, y], i) => {
      r.saw({ type: 'STAGE_MODEL_MOVE', actor_unit_id: ALLARUS, payload: { model_id: state.units[ALLARUS].models[i].id, model_source_unit_id: ALLARUS, dest: [x * 40, y * 40], rotation: 0 } }, state);
      after.units[ALLARUS].models[i].position = { x: x * 40, y: y * 40 };
    });
    after.phase_state.movement = { active_moves: { [ALLARUS]: {} } };
    r.saw({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: ALLARUS }, after);
    return r.breaches;
  };
  assert.deepEqual(go(s, true), []);
  assert.match(go(s, false).join(), /09 normal distance/);
  const other = structuredClone(s);
  other.factions['1'].detachments = other.factions['1'].detachments.filter((d: string) => d !== 'Solar Watch');
  assert.match(go(other, true).join(), /09 normal distance/);
  // no Martial Ka'tah on the datasheet of a Prosecutor Squad
  const sisters = table({ [PROSECUTORS]: row(X + 1, Y + 1, 4) });
  sisters.meta.phase = 7;
  const r = new Referee(sisters);
  r.saw({ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: PROSECUTORS }, sisters);
  r.saw({ type: 'USE_WINDOW_STRATAGEM', stratagem_id: 'cus11e_katah_calistus', target_unit_id: PROSECUTORS }, sisters);
  assert.match(r.breaches.join(), /Martial Ka'tah: CALISTUS/);
});

// 12.08 "closer to the closest selected enemy unit": an enemy the player could not pick (over 3" from the unit) does not count
catches('a consolidating model that closes on no enemy it may pick', /ends closer to the closest/, (broken) => {
  const before = table({ [BOYZ]: [[10, 30], [8.5, 31.5]], [PROSECUTORS]: [[13.26, 30]], [ALLARUS]: [[8.5, 36.05]] });
  const r = new Referee(before);
  const after = structuredClone(before);
  const to = broken ? { x: 8.5 * 40, y: 33 * 40 } : { x: 10.5 * 40, y: 31.2 * 40 };
  after.units[BOYZ].models[1].position = to;
  r.saw({ type: 'CONSOLIDATE', unit_id: BOYZ, movements: { '1': to } }, after);
  return r.breaches;
});

// GUN-COPIES and LEADER-WEAPON: what the engine may write that the referee has to read
catches('more guns of one name aimed than the model has', /04.01 a weapon shoots once/, (bad) => {
  const s = table({ [WAGON]: [[X + 1, Y + 1]], [PROSECUTORS]: row(X + 1, Y + 8, 4), [ALLARUS]: row(X + 7, Y + 8, 2) });
  s.units[WAGON].meta.wargear = ['4x Big shoota'];
  const m = s.units[WAGON].models[0].id;
  const r = new Referee(s);
  r.saw({ type: 'SHOOT', actor_unit_id: WAGON, payload: { assignments: [
    { weapon_id: 'big_shoota_ranged', target_unit_id: PROSECUTORS, model_ids: [m, m], counted: true },
    { weapon_id: 'big_shoota_ranged', target_unit_id: ALLARUS, model_ids: bad ? [m, m, m] : [m, m], counted: true },
  ] } }, s);
  return r.breaches;
});
catches('an attached character\'s own gun that it does not have', /no such ranged weapon/, (bad) => {
  const s = table({ [WAGON]: [[X + 1, Y + 1]], [PROSECUTORS]: row(X + 1, Y + 8, 4) });
  const r = new Referee(s);
  const m = s.units[WAGON].models[0].id;
  r.saw({ type: 'SHOOT', actor_unit_id: WAGON, payload: { assignments: [{ weapon_id: `${bad ? 'NOBODY' : WAGON}~big_shoota_ranged`, target_unit_id: PROSECUTORS, model_ids: [m] }] } }, s);
  return r.breaches;
});

// 12.08 "closer to the closest selected enemy unit" (seeds 31700009 and 31700019): only enemies that may be selected count.
const consolidate = (s: Dict, id: string, movements: Record<string, At>): string[] => {
  s.meta.phase = 10;
  const r = new Referee(s);
  const after = structuredClone(s);
  const sent: Dict = {};
  for (const [i, [x, y]] of Object.entries(movements)) { sent[i] = { x: x * 40, y: y * 40 }; after.units[id].models[Number(i)].position = sent[i]; }
  r.saw({ type: 'CONSOLIDATE', unit_id: id, movements: sent }, after);
  return r.breaches.filter((b) => /closer to the closest|ends engaged/.test(b));
};

test('the referee lets a consolidation pick the farther of two enemies, and a model pass an enemy nobody may select', () => {
  const [x, y] = [X + 5, Y + 2];
  // 32 mm bases, 1.26" across: the Boyz 2.11" to the left, the wagon farther off to the right
  const two = table({ [PROSECUTORS]: [[x, y]], [BOYZ]: [[x - 3.37, y]], [WAGON]: [[x + 6, y]] });
  assert.deepEqual(consolidate(two, PROSECUTORS, { 0: [x + 1.5, y] }), []);
  // and the wrong way, away from both, is still caught
  assert.notDeepEqual(consolidate(two, PROSECUTORS, { 0: [x, y + 1.5] }), []);
  // the second model's closest enemy is 3.1" off, more than 3" from the whole unit: it may pass it by for the one that can be selected
  const pass = table({ [PROSECUTORS]: [[x, y], [x, y + 1.75]], [BOYZ]: [[x + 4.15, y]], [WAGON]: [[x, y + 12]] });
  const boy = pass.units[BOYZ].models[0].base_mm;
  pass.units[WAGON].models[0].base_mm = boy;
  pass.units[WAGON].models[0].base_type = 'circular';
  pass.units[WAGON].models[0].position = { x: x * 40, y: (y + 1.75 + 4.36) * 40 };
  assert.deepEqual(consolidate(pass, PROSECUTORS, { 1: [x + 2, y + 1] }), []);
});
