// Combat Calc 3D Board (scene3d.mjs): what the 3D view draws, headless (no WebGL).
// Run: node --test server/tests/calc-scene3d.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const S = await import(new URL('../public/calc/scene3d.mjs', import.meta.url).href);
const T = await import(new URL('../public/calc/terrain-11e.mjs', import.meta.url).href);

const MM = 1 / 25.4;
const round = (mm) => ({ shape: 'round', r: mm * MM / 2 });

test('stand-in bodies: picked from keywords and base, sized from the base', () => {
  const marine = S.bodyOf(round(32), ['Infantry', 'Imperium']);
  const gretchin = S.bodyOf(round(25), ['INFANTRY']);
  const terminator = S.bodyOf(round(40), ['INFANTRY', 'TERMINATOR']);
  assert.equal(marine.kind, 'trooper');
  assert.ok(gretchin.h < marine.h && marine.h < terminator.h, JSON.stringify({ gretchin, marine, terminator }));
  assert.equal(S.bodyOf({ shape: 'oval', rx: 75 * MM / 2, ry: 42 * MM / 2 }, ['MOUNTED']).kind, 'rider');
  assert.equal(S.bodyOf({ shape: 'oval', rx: 75 * MM / 2, ry: 42 * MM / 2 }, ['INFANTRY']).kind, 'rider', 'a long oval base is a rider');
  assert.equal(S.bodyOf({ shape: 'rect', hw: 3, hh: 1.7, approx: true }, ['VEHICLE']).kind, 'hull');
  assert.equal(S.bodyOf(round(90), ['VEHICLE', 'WALKER']).kind, 'walker');
  const monster = S.bodyOf(round(100), ['MONSTER']);
  assert.equal(monster.kind, 'monster');
  assert.ok(monster.h > terminator.h);
  // a vehicle on a big round/oval flying base without WALKER is a hull
  assert.equal(S.bodyOf({ shape: 'oval', rx: 120 * MM / 2, ry: 92 * MM / 2 }, ['VEHICLE', 'FLY']).kind, 'hull');
});

test('scene from a real 11e layout: walls at the layout heights on their areas, zones, objectives', () => {
  const l = T.LAYOUTS[0];
  const dep = T.DEPLOYMENTS[l.deployment];
  const d = {
    w: 44, h: 60, layout: l.id, objRange: 3 + 20 * MM,
    zones: dep.zones.map(z => ({ poly: z.poly, color: '#123456' })),
    objectives: l.objectives.map(o => ({ x: o.x, y: o.y })),
    pieces: l.pieces.map(p => ({ id: p.id, poly: p.poly, cls: p.cls, cat: p.cat, h: p.h, parent: p.parent })),
    steps: [{ name: 'Deploy', units: [{ side: 'A', name: 'Intercessor Squad', color: '#1f5fa8', kw: ['INFANTRY'], models: [{ x: 10, y: 5, fp: round(32), rot: 0 }, { x: 11.5, y: 5, fp: round(32), rot: 0 }] }] },
      { name: 'Turn 1', units: [] }],
    cur: 0,
  };
  const s = S.sceneSpec(d);
  const areas = l.pieces.filter(p => p.cls === 'area' && p.poly?.length >= 3).length, feats = l.pieces.filter(p => p.cls !== 'area' && p.poly?.length >= 3).length;
  assert.equal(s.terrain.plates.length, areas);
  assert.equal(s.terrain.walls.length, feats);
  assert.ok(feats > 0 && areas > 0);
  for (const w of s.terrain.walls) assert.ok([2, 3, 5].includes(w.h), `wall ${w.id} h ${w.h}`);
  assert.ok(s.terrain.rubble.length > 0, 'dense areas get rubble');
  for (const r of s.terrain.rubble) assert.ok(s.terrain.plates.some(p => p.cat === 'dense' && S.inPoly(r.x, r.y, p.poly)), 'rubble lies on a dense area');
  assert.equal(s.objectives.length, l.objectives.length);
  assert.equal(s.zones.length, 2);
  assert.deepEqual(s.steps, ['Deploy', 'Turn 1']);
  assert.equal(s.units.length, 1);
  assert.equal(s.units[0].models.length, 2);
  assert.equal(s.units[0].cx, 10.75);
  assert.ok(s.units[0].top > 1 && s.units[0].top < 2);
  // same rubble every time (seeded by the area id)
  assert.deepEqual(S.sceneSpec(d).terrain.rubble, s.terrain.rubble);
  // another step; out-of-range steps clamp
  assert.equal(S.sceneSpec(d, 1).units.length, 0);
  assert.equal(S.sceneSpec(d, 9).step, 1);
  assert.match(S.specSummary(s), /2 trooper/);
});

test('no layout, no plan: an empty board, no crash', () => {
  const s = S.sceneSpec({ w: 44, h: 60, zones: [], objectives: [], pieces: [], steps: [], cur: 0 });
  assert.equal(s.units.length, 0);
  assert.equal(s.terrain.walls.length, 0);
  assert.deepEqual(s.board, { w: 44, h: 60 });
});

test('telling units apart: an accent per unit, characters per model', () => {
  const r32 = round(32), r40 = round(40);
  const unit = (side, key, name, kw, models) => ({ side, key, name, color: side === 'A' ? '#1f5fa8' : '#c8501e', kw, models });
  const mk = (x, fp, extra = {}) => ({ x, y: 5, fp, rot: 0, label: extra.label ?? null, leader: !!extra.leader });
  const boyz = unit('B', 'B:boyz', 'Warboss + Boyz', ['INFANTRY', 'CHARACTER', 'ORKS'], [
    mk(1, r32, { label: 'Boyz' }), mk(2, r40, { label: 'Warboss', leader: true }), mk(3, r32, { label: 'Boyz' })]);
  const beastboss = unit('B', 'B:bb', 'Beastboss', ['INFANTRY', 'CHARACTER'], [mk(6, r40, { label: 'Beastboss' })]);
  const gh = unit('A', 'A:gh', 'Grey Hunters', ['INFANTRY'], [mk(10, r32), mk(11, r32)]);
  const scouts = unit('A', 'A:sc', 'Scout Squad', ['INFANTRY'], [mk(14, r32), mk(15, r32)]);
  const d = { w: 44, h: 60, zones: [], objectives: [], pieces: [], cur: 1,
    steps: [{ name: 'Deploy', units: [gh, boyz] }, { name: 'Turn 1', units: [scouts, beastboss, boyz, gh] }] };
  const s = S.sceneSpec(d);
  const by = Object.fromEntries(s.units.map(u => [u.key, u]));
  // accents: different for units of one army, the same unit keeps its accent from step to step
  assert.notEqual(by['A:gh'].accent, by['A:sc'].accent);
  assert.notEqual(by['B:boyz'].accent, by['B:bb'].accent);
  assert.equal(by['A:gh'].accent, S.sceneSpec(d, 0).units.find(u => u.key === 'A:gh').accent);
  assert.equal(by['A:gh'].accent, S.ACCENTS[0], 'Grey Hunters were first on the board');
  for (const a of S.ACCENTS) assert.notEqual(a.toLowerCase(), S.CHAR_GOLD, 'no accent is the characters\' gold');
  // characters: only the attached leader of Warboss + Boyz, every model of a lone CHARACTER unit, none in a squad
  assert.deepEqual(by['B:boyz'].models.map(m => m.character), [false, true, false]);
  assert.equal(by['B:boyz'].characters, 1);
  assert.equal(by['B:boyz'].models[1].label, 'Warboss');
  assert.equal(by['B:bb'].characters, 1);
  assert.equal(by['A:gh'].characters, 0);
  // sergeants: marked by boardview (sgt), never a character; their own name
  const d2 = { ...d, steps: [{ name: 'Deploy', units: [{ ...gh, models: [{ ...mk(10, r32, { label: 'Grey Hunters' }), sgt: 'Grey Hunter Pack Leader' }, mk(11, r32, { label: 'Grey Hunters' })] },
    { ...boyz, models: [{ ...mk(1, r32, { label: 'Boyz' }), sgt: 'Nob' }, { ...mk(2, r40, { label: 'Warboss', leader: true }), sgt: 'ignored' }, mk(3, r32, { label: 'Boyz' })] }] }], cur: 0 };
  const s2 = Object.fromEntries(S.sceneSpec(d2).units.map(u => [u.key, u]));
  assert.deepEqual(s2['A:gh'].models.map(m => m.sergeant), ['Grey Hunter Pack Leader', null]);
  assert.equal(s2['A:gh'].models[0].label, 'Grey Hunter Pack Leader');
  assert.equal(s2['A:gh'].sergeants, 1);
  assert.deepEqual(s2['B:boyz'].models.map(m => [m.character, m.sergeant]), [[false, 'Nob'], [true, null], [false, null]]);
  // a character stands a little taller than a bodyguard on the same base
  const plain = S.bodyOf(r40, ['INFANTRY']).h;
  assert.ok(Math.abs(by['B:boyz'].models[1].body.h - plain * 1.12) < 1e-9);
});
