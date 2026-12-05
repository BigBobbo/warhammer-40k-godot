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

test('model kits: the Custodes datasheets (11e codex names too) have their miniatures, sized from the base', async () => {
  const K = S.KITS.find(k => k.id === 'custodes');
  assert.ok(K && K.file === 'custodes.glb' && Object.keys(K.models).length >= 30, 'the custodes kit and its manifest');
  // every model of the manifest is somewhere in byName, every byName id is a model
  const used = new Set(Object.values(K.byName));
  for (const id of Object.keys(K.models)) assert.ok(used.has(id), `${id} is used by a datasheet`);
  for (const id of used) assert.ok(K.models[id], `${id} is in the kit`);
  const kit = (name, fp = round(40)) => S.kitOf(name, fp)?.id ?? null;
  assert.equal(kit('Custodian Guard'), 'custodian_guard');
  assert.equal(kit('Custodian Guard Sodality'), 'custodian_guard', '11e codex name');
  assert.equal(kit('Sentinel Guard Sodality'), 'sentinel_guard');
  assert.equal(kit('Allarus Custodians'), 'allarus');
  assert.equal(kit('Trajann Valoris'), 'trajann');
  assert.equal(kit('Shield-Captain'), 'shield_captain');
  assert.equal(kit('Shield-Captain in Allarus Terminator Armour'), 'shield_captain_allarus');
  assert.equal(kit('Prosecutor Squad', round(32)), 'prosecutor');
  assert.equal(kit('Telemon Heavy Dreadnought', round(100)), 'telemon');
  assert.equal(kit('Gyrfalcon Jetbike Sodality', { shape: 'oval', rx: 75 * MM / 2, ry: 42 * MM / 2 }), 'vertus_praetor', '11e codex name');
  assert.equal(kit('Caladius Grav-Tank', { shape: 'oval', rx: 150 * MM / 2, ry: 95 * MM / 2 }), 'caladius');
  // a pasted list's non-breaking hyphen, other case, extra spaces
  assert.equal(kit('Contemptor‑Galatus  Dreadnought', round(60)), 'contemptor_galatus');
  assert.equal(kit('  shield-captain '), 'shield_captain');
  // not in a kit
  assert.equal(S.kitOf('Intercessor Squad', round(32)), null);
  assert.equal(S.kitOf(null, round(32)), null);
  // sized from the base the model was built on (40 mm): the same base 1x, a bigger one larger (within 0.8-1.25x)
  const k40 = S.kitOf('Custodian Guard', round(40)), k50 = S.kitOf('Custodian Guard', round(50)), k25 = S.kitOf('Custodian Guard', round(25));
  assert.deepEqual(k40.scale.map(v => +v.toFixed(6)), [1, 1, 1]);
  assert.ok(Math.abs(k50.scale[0] - 1.25) < 1e-9 && Math.abs(k25.scale[0] - 0.8) < 1e-9, JSON.stringify([k50.scale, k25.scale]));
  assert.ok(k40.h > 1.6 && k40.h < 2.6 && k40.top >= k40.h, `a Custodian's head about 2" over its base: ${k40.h}`);
  // a hull (no base: the Land Raider) is fitted to a footprint that was measured, length along x, its outline centred
  const lr = S.kitOf('Venerable Land Raider', { shape: 'rect', hw: 4, hh: 2.25, measured: true }), mm = K.models.land_raider;
  assert.ok(Math.abs(lr.scale[0] * (mm.max[0] - mm.min[0]) - 8) < 1e-9 && Math.abs(lr.scale[2] * (mm.max[1] - mm.min[1]) - 4.5) < 1e-9, JSON.stringify(lr.scale));
  assert.ok(lr.hull && lr.foot === null && Math.abs(lr.dx + (mm.max[0] + mm.min[0]) / 2 * lr.scale[0]) < 1e-9, JSON.stringify(lr));
  // on the rough footprint the board gives any vehicle it has no size for (board.footprint: 5.2 x 3.2"), a hull keeps
  // the size it was built at: a Land Raider is longer, wider and taller than a Rhino, taller than a Custodian's head
  const B = await import(new URL('../public/calc/board.mjs', import.meta.url).href);
  const rough = B.footprint({ shape: 'hull', draft: true }, ['VEHICLE']);
  assert.ok(rough.approx && rough.shape === 'rect', JSON.stringify(rough));
  const lr2 = S.kitOf('Venerable Land Raider', rough), rh = S.kitOf('Anathema Psykana Rhino', rough), cg = S.kitOf('Custodian Guard', round(40));
  assert.deepEqual([lr2.scale, rh.scale], [[1, 1, 1], [1, 1, 1]]);
  assert.ok(lr2.foot.hw > rh.foot.hw && lr2.foot.hh > rh.foot.hh && lr2.top > rh.top && lr2.top > cg.h, JSON.stringify({ lr: lr2.foot, rh: rh.foot, lrTop: lr2.top, rhTop: rh.top, cg: cg.h }));
  assert.ok(Math.abs(lr2.foot.hw * 2 - (mm.max[0] - mm.min[0])) < 1e-9, 'its band round its own outline');
  // sceneSpec: such a hull stands on its own outline (its band and halo), still marked approximate
  const d = { w: 44, h: 60, zones: [], objectives: [], pieces: [], cur: 0, steps: [{ name: 'Deploy', units: [{ side: 'A', key: 'A:lr', name: 'Venerable Land Raider', color: '#1f5fa8', kw: ['VEHICLE'], models: [{ x: 20, y: 10, fp: rough, rot: 0, label: 'Venerable Land Raider' }] }] }] };
  const m0 = S.sceneSpec(d).units[0].models[0];
  assert.deepEqual(m0.fp, { shape: 'rect', hw: lr2.foot.hw, hh: lr2.foot.hh, approx: true });
  // the rearmost point: a character's banner pole stands behind it (a jetbike reaches far back on its oval base)
  const jb = S.kitOf('Shield-Captain on Dawneagle Jetbike', { shape: 'oval', rx: 75 * MM / 2, ry: 42 * MM / 2 });
  assert.ok(Math.abs(jb.back - K.models.captain_jetbike.min[0]) < 1e-9 && jb.back < -1.2, JSON.stringify(jb));
});

test('kit models: each faces the nearest enemy model; a long base keeps its line; the kit is wanted only for its datasheets', () => {
  const r40 = round(40), bike = { shape: 'oval', rx: 75 * MM / 2, ry: 42 * MM / 2 };
  const unit = (side, key, name, kw, models) => ({ side, key, name, color: side === 'A' ? '#1f5fa8' : '#c8501e', kw, models });
  const cg = unit('A', 'A:cg', 'Custodian Guard', ['INFANTRY'], [{ x: 10, y: 10, fp: r40, rot: 0, label: 'Custodian Guard' }, { x: 11.7, y: 10, fp: r40, rot: 0, label: 'Custodian Guard' }]);
  const vp = unit('A', 'A:vp', 'Vertus Praetors', ['MOUNTED'], [{ x: 30, y: 10, fp: bike, rot: 180, label: 'Vertus Praetors' }]);
  const boyz = unit('B', 'B:boyz', 'Boyz', ['INFANTRY'], [{ x: 10.85, y: 30, fp: round(32), rot: 0, label: 'Boyz' }]);
  const far = unit('B', 'B:far', 'Gretchin', ['INFANTRY'], [{ x: 40, y: 58, fp: round(25), rot: 0, label: 'Gretchin' }]);
  const d = { w: 44, h: 60, zones: [], objectives: [], pieces: [], cur: 0, steps: [{ name: 'Deploy', units: [cg, vp, boyz, far] }] };
  const s = S.sceneSpec(d);
  const by = Object.fromEntries(s.units.map(u => [u.key, u]));
  assert.equal(by['A:cg'].kitModels, 2);
  assert.equal(by['B:boyz'].kitModels, 0);
  // each Custodian Guard faces the Boyz from where it stands (down the board: +y is 90 degrees)
  for (const m of by['A:cg'].models) assert.ok(Math.abs(m.face - Math.atan2(30 - m.y, 10.85 - m.x) * 180 / Math.PI) < 1e-9 && Math.abs(m.face - 90) < 3, `face ${m.face}`);
  // a kit model's body is as tall as its head (names over it), its kit carried on the model
  assert.equal(by['A:cg'].models[0].kit.id, 'custodian_guard');
  assert.ok(Math.abs(by['A:cg'].models[0].body.h - by['A:cg'].models[0].kit.h) < 1e-9);
  assert.equal(by['B:boyz'].models[0].kit, null);
  assert.equal(by['B:boyz'].models[0].face, undefined, 'a stand-in keeps its turn');
  // the bike's base points along x (rot 180): it stays on that line, nose towards the Boyz' side (x -)
  const f = by['A:vp'].models[0].face;
  assert.ok(f === 180, `bike face ${f}`);
  const vp2 = { ...vp, models: [{ ...vp.models[0], rot: 0 }] };
  assert.equal(S.sceneSpec({ ...d, steps: [{ name: 'Deploy', units: [cg, vp2, boyz, far] }] }).units.find(u => u.key === 'A:vp').models[0].face, 180, 'turned end for end');
  // no enemy on the board: towards the enemy's deployment zone, else the middle of the board
  const zones = [{ poly: [[0, 0], [44, 0], [44, 12], [0, 12]], color: '#1f5fa8' }, { poly: [[0, 48], [44, 48], [44, 60], [0, 60]], color: '#c8501e' }];
  const at = { x: 10.85, y: 10, side: 'A', color: '#1f5fa8' };
  assert.ok(Math.abs(S.faceOf(at, [], zones, s.board) - Math.atan2(54 - 10, 22 - 10.85) * 180 / Math.PI) < 1e-9);
  assert.ok(Math.abs(S.faceOf(at, [], [], s.board) - Math.atan2(30 - 10, 22 - 10.85) * 180 / Math.PI) < 1e-9);
  // five Custodian Guard round an Ork Warboss (a Boyz mob 18" away): each faces the Warboss, from its own side
  const wb = { x: 20, y: 30 }, ring = [0, 72, 144, 216, 288].map(a => ({ x: wb.x + 1.4 * Math.cos(a * Math.PI / 180), y: wb.y + 1.4 * Math.sin(a * Math.PI / 180), fp: r40, rot: 0, label: 'Custodian Guard' }));
  const s3 = S.sceneSpec({ ...d, steps: [{ name: 'Fight', units: [unit('A', 'A:ring', 'Custodian Guard', ['INFANTRY'], ring), unit('B', 'B:wb', 'Warboss', ['INFANTRY', 'CHARACTER'], [{ ...wb, fp: round(40), rot: 0, label: 'Warboss' }]), unit('B', 'B:boyz', 'Boyz', ['INFANTRY'], [{ x: 20, y: 48, fp: round(32), rot: 0, label: 'Boyz' }])] }] });
  for (const m of s3.units[0].models) {
    const want = Math.atan2(wb.y - m.y, wb.x - m.x) * 180 / Math.PI;
    assert.ok(Math.abs(((m.face - want) % 360 + 540) % 360 - 180) < 1e-9, `ring model at ${m.x.toFixed(2)},${m.y.toFixed(2)}: face ${m.face}, the Warboss at ${want}`);
  }
  // an enemy model right on top of one gives no direction: the next nearest
  assert.ok(Math.abs(S.faceOf({ x: 20, y: 30.2, side: 'A' }, [{ models: [{ x: 20, y: 30 }, { x: 30, y: 30.2 }] }], [], s.board)) < 1e-9);
  // the kit is wanted (loaded) only when a model of the plan, at any step, is in it
  assert.equal(S.usesKits(d), true);
  assert.equal(S.usesKits({ ...d, steps: [{ name: 'Deploy', units: [boyz] }, { name: 'Turn 1', units: [boyz, { ...cg }] }] }), true, 'a later step');
  assert.equal(S.usesKits({ ...d, steps: [{ name: 'Deploy', units: [boyz, far] }] }), false);
  assert.equal(S.usesKits({ steps: [] }), false);
  assert.equal(S.usesKits(null), false);
  assert.match(S.specSummary(s), /kit models: 3 custodes/);
});
