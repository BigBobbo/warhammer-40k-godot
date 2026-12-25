// Row 68 (Z2 gap sweep): Godot's per-squad token colour + letter label (GameState.unit_visuals), their rendering, and
// the save round trip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderBoardSvg } from '../src/index.ts';
import * as S from '../src/setup.ts';
import { autoAssignUnitColor, ensureUnitColors, factionPalette, letterLabel, setUnitColor, setUnitLabel, storedUnitColor, toHtml, unitColorMap, unitLabel } from '../src/unit-visuals.ts';
import { armyText, setupTables } from './support/tables.ts';
import type { Dict } from '../src/flows.ts';

const unit = (owner: number, name: string, keywords: string[] = [], composition: unknown[] = []): Dict => ({ owner, meta: { name, keywords, unit_composition: composition }, models: [] });

test('Color.to_html(false): rounded 8-bit lower-case hex, as Godot prints it (live: 338026 d9b333 8c731a 26408c)', () => {
  assert.deepEqual([[0.2, 0.5, 0.15], [0.85, 0.7, 0.2], [0.55, 0.45, 0.1], [0.15, 0.25, 0.55]].map((c) => toHtml(c as [number, number, number])), ['338026', 'd9b333', '8c731a', '26408c']);
  assert.equal(factionPalette('Orks')[0], '338026');
  assert.equal(factionPalette('Adeptus Custodes')[0], 'd9b333');
  assert.equal(factionPalette('Unknown army').length, 12, 'generic palette');
});

test('auto_assign_unit_color: the first palette colour none of the player\'s units uses; the other player is separate', () => {
  const st: Dict = { factions: { 1: { name: 'Orks' }, 2: { name: 'Orks' } }, units: { A: unit(1, 'Boyz'), B: unit(1, 'Boyz'), C: unit(1, 'Nob'), D: unit(2, 'Boyz') }, unit_visuals: {} };
  const pal = factionPalette('Orks');
  assert.equal(autoAssignUnitColor(st, 'A'), pal[0]);
  assert.equal(autoAssignUnitColor(st, 'B'), pal[1], 'a second Boyz squad differs');
  assert.equal(autoAssignUnitColor(st, 'C'), pal[2]);
  assert.equal(autoAssignUnitColor(st, 'D'), pal[0], "P2's units do not count against P1's");
  assert.deepEqual(st.unit_visuals.A, { color: pal[0], label: '' });
});

test('auto_assign_unit_color: palette exhausted -> keep same-named squads distinct', () => {
  const pal = factionPalette('Adeptus Custodes');
  const units: Dict = {};
  pal.forEach((_c, i) => (units[`U${i}`] = unit(1, `Unit ${i}`)));
  units.G1 = unit(1, 'Unit 0');
  const st: Dict = { factions: { 1: { name: 'Adeptus Custodes' } }, units, unit_visuals: {} };
  ensureUnitColors(st);
  assert.equal(new Set(pal.map((_c, i) => storedUnitColor(st, `U${i}`))).size, pal.length, 'every palette colour once');
  assert.notEqual(storedUnitColor(st, 'G1'), storedUnitColor(st, 'U0'), 'the second "Unit 0" differs from the first');
});

test('stored colours win (a save\'s colours stay), set_unit_color / set_unit_label, labels max 6', () => {
  const st: Dict = { factions: { 1: { name: 'Orks' } }, units: { A: unit(1, 'Boyz'), B: unit(1, 'Gretchin') }, unit_visuals: { A: { color: '335999', label: '' } } };
  assert.equal(ensureUnitColors(st), true);
  assert.equal(storedUnitColor(st, 'A'), '335999');
  assert.equal(storedUnitColor(st, 'B'), factionPalette('Orks')[0], 'B takes the first free colour');
  setUnitColor(st, 'A', '#8C731A');
  assert.equal(storedUnitColor(st, 'A'), '8c731a');
  setUnitLabel(st, 'A', 'BOYZ123');
  assert.equal(unitLabel(st, 'A'), 'BOYZ12');
  assert.equal(letterLabel(st, 'A'), 'BOYZ12');
  setUnitLabel(st, 'A', '');
  assert.equal(letterLabel(st, 'A'), 'Bo', 'empty = the auto letter');
});

test('unitColorMap does not touch the state', () => {
  const st: Dict = { factions: { 1: { name: 'Orks' } }, units: { A: unit(1, 'Boyz') } };
  assert.equal(unitColorMap(st).A, factionPalette('Orks')[0]);
  assert.equal(st.unit_visuals, undefined);
});

test('_get_letter_label: vehicle / monster first word (5), character first word (<=4, else 3), mixed "XY*", else 2', () => {
  const st: Dict = {
    units: {
      V: unit(1, 'Battlewagon Deluxe', ['VEHICLE']),
      M: unit(1, 'Squiggoth', ['MONSTER']),
      C1: unit(1, 'Warboss in Mega Armour', ['CHARACTER', 'INFANTRY']),
      C2: unit(1, 'Mek', ['CHARACTER']),
      X: unit(1, 'Beast Snagga Boyz', ['INFANTRY'], [{}, {}]),
      I: unit(1, 'Gretchin', ['INFANTRY'], [{}]),
    },
  };
  assert.deepEqual(['V', 'M', 'C1', 'C2', 'X', 'I'].map((u) => letterLabel(st, u)), ['Battl', 'Squig', 'War', 'Mek', 'BE*', 'Gr']);
});

test('render: the squad ring and the letters only with unitVisuals (default output unchanged)', () => {
  const st: Dict = {
    meta: { phase: 7, battle_round: 1, active_player: 1 },
    board: { size: { width: 44, height: 60 } },
    factions: { 1: { name: 'Orks' } },
    units: { A: { owner: 1, status: 2, meta: { name: 'Boyz', display_name: 'Boyz', keywords: ['INFANTRY'] }, models: [0, 1, 2].map((i) => ({ id: `m${i + 1}`, alive: true, wounds: 1, current_wounds: 1, base_mm: 32, position: { x: 400 + i * 60, y: 400 } })) } },
    unit_visuals: { A: { color: '8c731a', label: 'AB' } },
  };
  const plain = renderBoardSvg(st);
  assert.ok(!plain.includes('faction-ring') && !plain.includes('letter-label'), 'nothing by default');
  const on = renderBoardSvg(st, { unitVisuals: true });
  assert.equal((on.match(/class="faction-ring" data-color="8c731a"/g) ?? []).length, 3, 'a ring on each model in the squad colour');
  const letters = [...on.matchAll(/<text class="letter-label"[^>]*data-model="(m\d)"[^>]*>([^<]*)<\/text>/g)].map((m) => `${m[1]}:${m[2]}`);
  assert.deepEqual(letters, ['m2:AB', 'm3:AB'], 'the custom letter under every base but the name plate\'s');
  // name plates off (N; Godot live with show_unit_labels false: every base, the plate's too)
  const off = renderBoardSvg(st, { unitVisuals: true, labels: false });
  assert.deepEqual([...off.matchAll(/<text class="letter-label"[^>]*data-model="(m\d)"/g)].map((m) => m[1]), ['m1', 'm2', 'm3'], 'plates off: a letter under every base');
  assert.ok(!/class="labels"/.test(off), 'no name plate group');
});

test('render: unit_color_display_mode — "ring" keeps the player-coloured base, "full" fills each base with the squad colour (TokenVisual base_fill)', () => {
  const st: Dict = {
    meta: { phase: 7, battle_round: 1, active_player: 1 },
    board: { size: { width: 44, height: 60 } },
    factions: { 1: { name: 'Orks' } },
    units: {
      A: { owner: 1, status: 2, meta: { name: 'Boyz', keywords: ['INFANTRY'] }, models: [0, 1].map((i) => ({ id: `m${i + 1}`, alive: true, wounds: 1, current_wounds: 1, base_mm: 32, position: { x: 400 + i * 60, y: 400 } })) },
      B: { owner: 1, status: 2, meta: { name: 'Grots', keywords: ['INFANTRY'] }, models: [{ id: 'm1', alive: true, wounds: 1, current_wounds: 1, base_mm: 25, position: { x: 400, y: 600 } }] },
    },
    unit_visuals: { A: { color: '8c731a', label: '' }, B: { color: '', label: '' } },
  };
  const fills = (svg: string, unit: string): string[] => [...svg.matchAll(new RegExp(`<g class="model[^"]*" data-unit="${unit}"[^>]*><circle r="[^"]*" fill="([^"]*)"`, 'g'))].map((m) => m[1]!);
  const ring = renderBoardSvg(st, { unitVisuals: true });
  const def = renderBoardSvg(st, { unitVisuals: true, unitColorMode: 'ring' });
  assert.equal(def, ring, '"ring" is the default');
  assert.ok(!ring.includes('data-unit-color="full"'));
  assert.ok(fills(ring, 'A').length === 2 && fills(ring, 'A').every((f) => f !== '#8c731a'), `ring: the base keeps the player colour (${fills(ring, 'A').join(',')})`);
  const full = renderBoardSvg(st, { unitVisuals: true, unitColorMode: 'full' });
  assert.ok(full.includes('data-unit-color="full"'));
  assert.deepEqual(fills(full, 'A'), ['#8c731a', '#8c731a'], 'full: every base of the squad in its colour');
  // a squad with no colour stored gets its auto-assigned one (TokenVisual._get_token_color -> auto_assign_unit_color)
  const autoB = /data-unit="B"[^]*?class="faction-ring" data-color="([0-9a-f]{6})"/.exec(full)?.[1];
  assert.ok(autoB && autoB !== '8c731a', `B's auto colour ${autoB}`);
  assert.deepEqual(fills(full, 'B'), [`#${autoB}`]);
  assert.equal((full.match(/class="faction-ring" data-color="8c731a"/g) ?? []).length, 2, 'the squad ring is still drawn (it blends into the base)');
  assert.equal(renderBoardSvg(st, { unitColorMode: 'full' }), renderBoardSvg(st), 'no effect without unitVisuals');
});

test('save / load keeps the squads\' colours and labels (outside the hash)', () => {
  const T = setupTables();
  const o = S.setupOptions(T);
  const lay = o.layoutsFor('take_and_hold', 'disruption')[0];
  const { session: s } = S.newGameSession(T, {
    armies: { 1: { name: 'adeptus_custodes', text: armyText('adeptus_custodes') }, 2: { name: 'orks', text: armyText('orks') } },
    dispositions: { 1: 'take_and_hold', 2: 'disruption' },
    deployment: lay.deployments[0],
    terrain: lay.id,
    seed: 4242,
  });
  const h0 = s.hash;
  ensureUnitColors(s.state);
  const uid = Object.keys(s.state.units)[0];
  setUnitColor(s.state, uid, '123456');
  setUnitLabel(s.state, uid, 'ZZ');
  assert.equal(s.hash, h0, 'colours and labels are outside the state hash');
  const save = JSON.parse(JSON.stringify(S.saveGame(s, 'vis')));
  const l = S.loadGame(T, save);
  assert.equal(storedUnitColor(l.state, uid), '123456');
  assert.equal(unitLabel(l.state, uid), 'ZZ');
  assert.equal(Object.keys(l.state.unit_visuals).length, Object.keys(s.state.units).length, 'every squad\'s colour came back');
});
