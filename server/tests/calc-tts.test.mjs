// Combat Calc "My models": reading a Tabletop Simulator save (tts.mjs), headless.
// Run: node --test server/tests/calc-tts.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeBSON, fixtureSave } from './tts-fixture.mjs';

const T = await import(new URL('../public/calc/tts.mjs', import.meta.url).href);
const S = await import(new URL('../public/calc/scene3d.mjs', import.meta.url).href);

test('Workshop ids: from a link or the id itself', () => {
  assert.equal(T.workshopId('https://steamcommunity.com/sharedfiles/filedetails/?id=2883787476'), '2883787476');
  assert.equal(T.workshopId('https://steamcommunity.com/sharedfiles/filedetails/?l=german&id=2883787476&searchtext='), '2883787476');
  assert.equal(T.workshopId(' 2883787476 '), '2883787476');
  assert.equal(T.workshopId('https://example.com/?id=12'), null);
  assert.equal(T.workshopId('hello'), null);
  assert.equal(T.workshopId(''), null);
});

test('BSON: a save as the Workshop has it reads back as it was; JSON too; anything else is refused', () => {
  const save = fixtureSave('https://example.test/f');
  const fromBson = T.readSave(encodeBSON(save));
  assert.deepEqual(fromBson, JSON.parse(JSON.stringify(save)));
  const fromJson = T.readSave(Buffer.from('﻿' + JSON.stringify(save), 'utf8'));
  assert.equal(fromJson.SaveName, save.SaveName);
  assert.throws(() => T.readSave(Buffer.from('not a save at all')), /not a Tabletop Simulator save/);
  assert.throws(() => T.readSave(Buffer.from('{"a": 1}')), /not a Tabletop Simulator save/);
  assert.throws(() => T.readSave(encodeBSON({ a: 1 }).subarray(0, 6)), /not a Tabletop Simulator save/);
  // doubles, strings, nested arrays, booleans, null
  const back = T.decodeBSON(encodeBSON({ x: 0.25, s: 'é', a: [1, [2, 'z']], b: true, n: null }));
  assert.deepEqual(back, { x: 0.25, s: 'é', a: [1, [2, 'z']], b: true, n: null });
});

test('the models of a save: grouped by name, a figure on its base is one model, poses, bags, bundles, tools', () => {
  const groups = T.saveModels(fixtureSave('https://example.test/f'));
  assert.deepEqual(groups.map(g => g.name), ['Custodian Guard', 'Venerable Land Raider', 'Prosecutor']);
  const [guard, lr, pro] = groups;
  assert.equal(guard.count, 3, 'two on the table and one in a bag');
  assert.equal(guard.variants.length, 2, 'two copies of one pose are one variant; the bag has the second pose');
  for (const v of guard.variants) {
    assert.equal(v.parts.length, 2, 'the base and the figure attached to it');
    assert.deepEqual(v.parts[0].color.map(c => Math.round(c * 100)), [12, 12, 12], 'the base keeps its tint');
    assert.equal(v.parts[0].tex, null);
    assert.equal(v.parts[1].tex, 'https://example.test/f/gold.png');
    assert.equal(v.parts[1].matrix[13], 0.15, 'the figure stands on top of its base (its local offset)');
    assert.equal(v.parts[0].matrix[12], 0, 'the top object is at the origin, not where it was on the table');
  }
  assert.equal(lr.variants.length, 1);
  assert.equal(pro.variants.length, 0, 'an asset bundle only: nothing a browser can draw');
  assert.equal(pro.bundles, 1);
});

test('transforms: mirrored in x (Unity is left-handed), turns about y the other way, scale kept', () => {
  const m = T.partMatrix({ posX: 1, posY: 2, posZ: 3, rotX: 0, rotY: 90, rotZ: 0, scaleX: 2, scaleY: 2, scaleZ: 2 });
  assert.deepEqual([m[12], m[13], m[14]], [-1, 2, 3]);
  // Unity: rotY +90 turns +z towards +x; mirrored: towards -x. Column 2 is where +z goes (times the scale).
  assert.ok(Math.abs(m[8] - -2) < 1e-9 && Math.abs(m[10]) < 1e-9, JSON.stringify(m));
  const s = T.partMatrix({ posX: 5, rotY: 45, scaleX: 1.5, scaleY: 1.5, scaleZ: 1.5 }, 'scale');
  assert.deepEqual(s, [1.5, 0, 0, 0, 0, 1.5, 0, 0, 0, 0, 1.5, 0, 0, 0, 0, 1]);
  assert.deepEqual(T.mul(s, T.compose([0, 1, 0], [0, 0, 0], [1, 1, 1])).slice(12), [0, 1.5, 0, 1], 'a child sits at its offset times its parent\'s scale');
});

test('Steam links: old hosts and {verifycache} as today\'s CDN', () => {
  assert.equal(T.cleanUrl('{verifycache}http://cloud-3.steamusercontent.com/ugc/1/ABC/'), 'https://steamusercontent-a.akamaihd.net/ugc/1/ABC/');
  assert.equal(T.cleanUrl('http://steamusercontent-a.akamaihd.net/ugc/1/ABC/'), 'https://steamusercontent-a.akamaihd.net/ugc/1/ABC/');
  assert.equal(T.cleanUrl(' https://cdn.steamusercontent.com/ugc/2/D/ '), 'https://cdn.steamusercontent.com/ugc/2/D/');
});

test('which datasheet a model is, by name: short names, plurals, wargear, spelling', () => {
  const sheets = ['Custodian Guard', 'Custodian Wardens', 'Sagittarum Custodians', 'Allarus Custodians', 'Shield-Captain', 'Shield-Captain in Allarus Terminator Armour',
    'Shield-Captain on Dawneagle Jetbike', 'Vertus Praetors', 'Venerable Land Raider', 'Anathema Psykana Rhino', 'Telemon Heavy Dreadnought', 'Venatari Custodians',
    'Aquilon Terminators with Solarite Power Gauntlets', 'Contemptor-Achillus Dreadnought', 'Venerable Contemptor Dreadnought'];
  const m = (n) => T.matchSheet(n, sheets)?.sheet ?? null;
  assert.equal(m('Custodian Guard Sodality'), 'Custodian Guard');
  assert.equal(m('Custodian Guard w/Spear '), 'Custodian Guard', 'wargear in the name does not count against');
  assert.equal(m('Sagittarum'), 'Sagittarum Custodians', 'a short name of a datasheet');
  assert.equal(m('Shield-Captain on Bike'), 'Shield-Captain on Dawneagle Jetbike', 'bike / jetbike');
  assert.equal(m('Shield Captain in Allarus Terminator Armor'), 'Shield-Captain in Allarus Terminator Armour', 'armor / armour');
  assert.equal(m('Shield Captain with Sintinel Blade and Praesidium Shield'), 'Shield-Captain', 'wargear, and a misspelt word that is no datasheet\'s');
  assert.equal(m('Ventari Sodality'), 'Venatari Custodians', 'one letter off');
  assert.equal(m('Aquillon Terminator'), 'Aquilon Terminators with Solarite Power Gauntlets');
  assert.equal(m('Contemptor-Achillus Dreadnought '), 'Contemptor-Achillus Dreadnought');
  assert.equal(m('Vertus Praetors'), 'Vertus Praetors');
  assert.equal(m('telemon dreadnought photoscans (not by me) loadouts, rebased'), 'Telemon Heavy Dreadnought', 'what a modeller adds to a name');
  assert.equal(m('Allarus Terminator w/ Spear'), 'Allarus Custodians', 'the armour it wears');
  assert.equal(m('Shield Captain in Allarus Terminator Armor'), 'Shield-Captain in Allarus Terminator Armour', 'the armour, when a datasheet has it');
  assert.equal(T.matchSheet('Allarus Terminator w/ Spear', ['Allarus Custodians', 'Shield-Captain in Allarus Terminator Armour'])?.sheet, 'Allarus Custodians');
  assert.equal(m('Null Maiden Rhino'), null, 'not a name the datasheets have: left for the player to pick');
  assert.equal(m('Ork Boyz'), null);
  assert.equal(T.matchSheet('Anything', []), null);
});

test('names with Tabletop Simulator\'s BBCode (colours, bold) and wound counters: read and matched without them', () => {
  const sheets = ['Tormentors', 'Fulgrim', 'Noise Marines', 'Chaos Land Raider'];
  assert.equal(T.matchSheet('[00ff16]2/2[-] Tormentor', sheets)?.sheet, 'Tormentors');
  assert.equal(T.matchSheet('[00ff16]16/16[-] Fulgrim', sheets)?.sheet, 'Fulgrim');
  assert.equal(T.matchSheet('[b]Noise Marines[/b]', sheets)?.sheet, 'Noise Marines');
  assert.deepEqual(T.nameTokens('[FF0000]16/16[-] [i]Fulgrim[/i] #1'), ['fulgrim']);
  // the name a save's model is listed by: without the codes
  const save = { ObjectStates: [{ Name: 'Custom_Model', Nickname: '[00ff16]2/2[-] Tormentor', Transform: { posX: 0, posY: 0, posZ: 0, rotX: 0, rotY: 0, rotZ: 0, scaleX: 1, scaleY: 1, scaleZ: 1 }, CustomMesh: { MeshURL: 'https://steamusercontent-a.akamaihd.net/ugc/1/A/', DiffuseURL: '' } }] };
  assert.equal(T.saveModels(save)[0].name, '2/2 Tormentor');
  // [Legends] and other brackets are kept: only those codes go
  assert.equal(T.saveModels({ ObjectStates: [{ ...save.ObjectStates[0], Nickname: 'Valerian [Legends]' }] })[0].name, 'Valerian [Legends]');
});

test('a community item\'s fixes: a model named there is that datasheet, or none ("" or not on the board), never the matcher\'s guess', () => {
  const sheets = ['Anathema Psykana Rhino', 'Custodian Guard', 'Canoptek Tomb Crawlers', 'Sagittarum Custodians'];
  const fix = { 'Null Maiden Rhino': 'Anathema Psykana Rhino', 'Canoptek Tomb Stalker': '', 'Saggitarum Guard': 'Sagittarum Custodians', 'Rhino - Sisters Of Battle': 'Sororitas Rhino' };
  assert.equal(T.matchSheet('Null Maiden Rhino', sheets), null, 'the matcher alone does not find it');
  assert.deepEqual(T.matchFixed('Null Maiden Rhino', sheets, fix), { sheet: 'Anathema Psykana Rhino', score: 1 });
  assert.equal(T.matchSheet('Canoptek Tomb Stalker', sheets)?.sheet, 'Canoptek Tomb Crawlers', 'a false match of the matcher...');
  assert.equal(T.matchFixed('Canoptek Tomb Stalker', sheets, fix), null, '... that "" takes away');
  assert.equal(T.matchFixed('Rhino - Sisters Of Battle', sheets, fix), null, 'its datasheet is not on the board: none, not the matcher\'s guess');
  assert.deepEqual(T.matchFixed('Saggitarum Guard', ['Sagittarum Custodians (Legends)', 'Custodian Guard'], fix)?.sheet, 'Sagittarum Custodians (Legends)', 'the nearest name on the board');
  assert.deepEqual(T.matchFixed('Custodian Guard', sheets, fix), T.matchSheet('Custodian Guard', sheets), 'a name not in the fixes: the matcher');
  assert.deepEqual(T.matchFixed('Custodian Guard', sheets, null), T.matchSheet('Custodian Guard', sheets));
});

test('a model whose files are all on Steam\'s servers (a browser may download them) is told from one with files elsewhere', () => {
  const g = (...urls) => ({ variants: [{ parts: urls.map(u => ({ mesh: u, tex: null })) }] });
  assert.equal(T.steamHosted(g('https://steamusercontent-a.akamaihd.net/ugc/1/A/', 'https://cdn.steamusercontent.com/ugc/2/B/', 'https://cloud-3.steamusercontent.com/ugc/3/C/')), true);
  assert.equal(T.steamHosted(g('https://steamusercontent-a.akamaihd.net/ugc/1/A/', 'https://i.imgur.com/x.png')), false);
  assert.equal(T.steamHosted({ variants: [{ parts: [{ mesh: 'https://cdn.steamusercontent.com/ugc/2/B/', tex: 'http://pastebin.com/raw/x' }] }] }), false);
  assert.equal(T.steamHosted(g('https://evil.example/steamusercontent.com/ugc/1/')), false);
});

test('my models in the scene: a datasheet with one takes it in place of its kit model, its poses in turn, sized to the base', () => {
  const entry = (base, extra = {}) => ({ min: [-0.8, -0.7, 0], max: [0.9, 0.7, 2.6], h: 2.6, head: [0, 0, 2.2], base, fit: 'base', own: true, mul: 1, ...extra });
  S.setMine([
    { sheet: 'Custodian Guard', ids: ['mine:a:0', 'mine:a:1'], models: { 'mine:a:0': entry(39.4), 'mine:a:1': entry(39.4) } },
    { sheet: 'Venerable Land Raider', ids: ['mine:b:0'], models: { 'mine:b:0': { min: [-3.6, -2.2, 0], max: [3.6, 2.2, 3], h: 3, head: [0, 0, 2.6], base: null, fit: 'hull', own: false, mul: 1.1 } } },
  ]);
  try {
    const fp40 = { shape: 'round', r: 20 / 25.4 };
    const a = S.kitOf('Custodian Guard', fp40, 0), b = S.kitOf('custodian guard', fp40, 1), c = S.kitOf('Custodian Guard', fp40, 2);
    assert.deepEqual([a.id, b.id, c.id], ['mine:a:0', 'mine:a:1', 'mine:a:0'], 'the poses in turn');
    assert.ok(a.mine && a.own && !a.hull);
    assert.ok(Math.abs(a.scale[0] - (20 / 25.4) / (39.4 / 25.4 / 2)) < 1e-9 && a.scale[0] === a.scale[2], 'one scale, the base fitted');
    const lr = S.kitOf('Venerable Land Raider', { shape: 'rect', hw: 2.6, hh: 1.6, approx: true });
    assert.ok(lr.hull && lr.mine && !lr.own);
    assert.ok(Math.abs(lr.scale[0] - 1.1) < 1e-9, 'a hull on the rough footprint: its own size, times the player\'s size');
    assert.ok(Math.abs(lr.foot.hw - 3.6 * 1.1) < 1e-9);
    // the scene: a unit of 4 guards takes the poses in turn; a datasheet without one keeps its kit model
    const d = { w: 44, h: 60, steps: [{ name: 's', units: [
      { side: 'A', name: 'Guard', key: 'A:g', color: '#c33', kw: ['INFANTRY'], models: [0, 1, 2, 3].map(i => ({ x: 10 + i * 2, y: 10, fp: fp40, label: 'Custodian Guard' })) },
      { side: 'A', name: 'Wardens', key: 'A:w', color: '#c33', kw: ['INFANTRY'], models: [{ x: 20, y: 10, fp: fp40, label: 'Custodian Wardens' }] },
      { side: 'B', name: 'Boyz', key: 'B:b', color: '#3c3', kw: ['INFANTRY'], models: [{ x: 20, y: 40, fp: { shape: 'round', r: 0.63 }, label: 'Boyz' }] },
    ] }] };
    assert.ok(S.usesMine(d));
    const spec = S.sceneSpec(d);
    assert.deepEqual(spec.units[0].models.map(m => m.kit.id), ['mine:a:0', 'mine:a:1', 'mine:a:0', 'mine:a:1']);
    assert.ok(spec.units[0].models.every(m => typeof m.face === 'number'), 'my models face the enemy as kit models do');
    assert.equal(spec.units[1].models[0].kit.kit, 'custodes', 'no model of mine: the kit\'s');
    assert.match(S.specSummary(spec), /kit models: .*4 mine/);
  } finally { S.setMine([]); }
  assert.equal(S.kitOf('Custodian Guard', { shape: 'round', r: 20 / 25.4 }).kit, 'custodes', 'gone again: the kit\'s');
});

test('army and chapter names, weapons, words run together, words that begin others: matched as a player names them', () => {
  const sheets = ['Rhino', 'Captain', 'Blood Angels Captain', 'Lieutenant', 'Terminator Squad', 'Terminator Assault Squad', 'Land Raider',
    'Land Raider Crusader', 'Stormraven Gunship', 'Death Company Captain', 'Eradicator Squad with Melta Rifles', 'Eradicator Squad with Heavy Bolters',
    'Scout Squad', 'Blood Claws', 'Intercessor Squad', 'Assault Intercessor Squad', 'Tactical Squad', 'Death Company Marines', 'Necron Warriors', 'Flayed Ones',
    'Chaos Rhino'];
  const m = (n) => T.matchSheet(n, sheets)?.sheet ?? null;
  // an army's (chapter's) name says which army, not which datasheet
  assert.equal(m('Dark Angels Rhino'), 'Rhino');
  assert.equal(m('World Eaters Rhino'), 'Rhino');
  assert.equal(m('Ultramarines Captain'), 'Captain');
  assert.equal(m('Primaris Lieutenant'), 'Lieutenant');
  assert.equal(m('Blood Angels Captain'), 'Blood Angels Captain', 'a datasheet named with it');
  assert.equal(m('Necron Warrior - Gauss Flayer'), 'Necron Warriors', 'a datasheet named with it; the weapon no Flayed One');
  assert.equal(m('Blood Angels'), null, 'an army\'s name alone is no datasheet');
  assert.equal(m('Blood Angels Assault Terminators - Lightning Claws'), 'Terminator Assault Squad', 'the Blood of Blood Angels is not the Blood of Blood Claws');
  assert.equal(T.matchSheet('World Eaters Rhino', ['Chaos Rhino', 'Forgefiend'])?.sheet, 'Chaos Rhino');
  // a weapon's name counts for a datasheet with that weapon, and for no other
  assert.equal(m('Terminator w/ Assault Cannon'), 'Terminator Squad', 'not a Terminator Assault Squad');
  assert.equal(m('Assault Terminator Hammer/Shield'), 'Terminator Assault Squad');
  assert.equal(m('eradicator with melta rifle'), 'Eradicator Squad with Melta Rifles');
  assert.equal(m('Scout w/ Heavy Bolter'), 'Scout Squad', 'not an Eradicator with heavy bolters');
  assert.equal(m('Tactical Marine Plasmacannon'), 'Tactical Squad', 'a weapon in one word');
  // of two as good, the one with more of the model's words
  assert.equal(m('Assault Intercessors'), 'Assault Intercessor Squad');
  assert.equal(m('Intercessors'), 'Intercessor Squad');
  assert.equal(m('Intercessor Sgt'), 'Intercessor Squad');
  // words run together, or apart
  assert.equal(T.matchSheet('Wych', ['Wyches', 'Wracks'])?.sheet, 'Wyches', 'plurals in -es');
  assert.equal(T.matchSheet('Wych w/ Razorflails', ['Wyches', 'Wracks'])?.sheet, 'Wyches', 'a weapon in one word');
  assert.equal(m('Landraider'), 'Land Raider');
  assert.equal(m('Landraider Crusader'), 'Land Raider Crusader');
  assert.equal(m('Storm Raven'), 'Stormraven Gunship');
  // a word that begins another is not that word
  assert.equal(m('Deathwatch Captain'), 'Captain', 'Deathwatch is not Death (Company)');
  assert.equal(T.sameWord('death', 'deathwatch'), false);
  assert.equal(T.sameWord('storm', 'stormraven'), false);
  assert.equal(T.sameWord('praesi', 'praesidium'), true, 'a word cut short');
  assert.equal(T.sameWord('guard', 'guardian'), true);
  assert.equal(T.sameWord('gorkanaut', 'morkanaut'), false, 'one letter apart, but another name');
  assert.equal(T.matchSheet('Gorkanaut', ['Morkanaut', 'Gorkanaut'])?.sheet, 'Gorkanaut');
  assert.equal(T.matchSheet('Gorkanaut', ['Morkanaut', 'Deff Dread']), null);
});
