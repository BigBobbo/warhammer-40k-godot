// Board parity #9: TokenVisual's name plate [alive/total], special-weapon dashes and model-type ring (token-markers.ts)
// on the Orks v Custodes save (asym_orks_vs_custodes_postdeploy): Lootas carry two Kustom Mega-blastas and a Spanner
// among Deffguns, and three model profiles; Boyz / Meganobz two.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import type { Dict } from '../src/flows.ts';
import { liveSessionFromRecipe } from '../src/setup.ts';
import { renderBoardSvg } from '../src/svg.ts';
import { boardView } from '../src/view.ts';
import { compactUnitName, factionAccentColor, modelTypeRingColor, modelTypeRingRadius, namePlate, specialWeaponModels, tokenFactionName } from '../src/token-markers.ts';
import { engineTables } from './support/cf-g01.ts';

function session() {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/asym_orks_vs_custodes_postdeploy.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  return liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'start' });
}

test('compact name: 24 characters, the trailing Greek suffix kept (TokenVisual._compact_unit_name)', () => {
  assert.equal(compactUnitName('Custodian Guard Epsilon'), 'Custodian Guard Epsilon'); // 23: fits
  // head room = 24 - suffix - 3 (".. " joiner): 16 characters before "Alpha", 10 before "Dreadnought"
  assert.equal(compactUnitName('Contemptor-Achillus Dreadnought Alpha'), 'Contemptor-Achil.. Alpha');
  assert.equal(compactUnitName('Contemptor-Achillus Dreadnought'), 'Contemptor.. Dreadnought');
  // one long word: plain tail truncation to 22 + ".."
  assert.equal(compactUnitName('Supercalifragilisticexpialidocious'), 'Supercalifragilisticex..');
});

test('plate text and colour: "Name [alive/total]", the army accent colour (or one inferred from keywords)', () => {
  const s = session();
  const st = s.state as Dict;
  const lootas = st.units.U_LOOTAS_A as Dict;
  const p = namePlate(st, lootas)!;
  assert.equal(p.text, `${lootas.meta.display_name ?? lootas.meta.name} [11/11]`);
  assert.equal(p.modelId, 'm1');
  assert.equal(p.color, 'rgb(153,179,77)'); // Ork green-yellow Color(0.6, 0.7, 0.3)
  assert.deepEqual(factionAccentColor('Adeptus Custodes', 1), [0.85, 0.7, 0.2]);
  assert.deepEqual(factionAccentColor('Player 2', 2), [0.7, 0.5, 0.45]);
  assert.equal(tokenFactionName({ factions: {} }, { owner: 2, meta: { keywords: ['INFANTRY', 'ORKS'] } }), 'Orks');
  // a casualty: the plate moves to the next model with wounds and the count drops
  lootas.models[0].alive = false;
  lootas.models[0].current_wounds = 0;
  const p2 = namePlate(st, lootas)!;
  assert.equal(p2.modelId, 'm2');
  assert.match(p2.text, /\[10\/11\]$/);
  // a single-model unit has no count
  const one = Object.values(st.units as { [k: string]: Dict }).find((u) => u.models.length === 1)!;
  assert.doesNotMatch(namePlate(st, one)!.text, /\[/);
});

test('model-type ring: sorted profile keys index MODEL_TYPE_COLORS; one profile = none', () => {
  const st = session().state as Dict;
  const lootas = st.units.U_LOOTAS_A as Dict;
  const keys = Object.keys(lootas.meta.model_profiles).sort();
  const colors = ['rgb(51,204,77)', 'rgb(77,128,255)', 'rgb(255,140,26)'];
  for (const m of lootas.models as Dict[]) assert.equal(modelTypeRingColor(lootas, m), colors[keys.indexOf(m.model_type)]);
  const custodes = Object.values(st.units as { [k: string]: Dict }).find((u) => u.owner === 1 && Object.keys(u.meta.model_profiles ?? {}).length <= 1)!;
  assert.equal(modelTypeRingColor(custodes, custodes.models[0]), '');
  // just inside the slot ring: r = 20 -> slot width 2.5, slot mid 18.75 -> 16.5
  assert.equal(modelTypeRingRadius(20), 16.5);
});

test('special weapons: resolved on a copy (state untouched); the off-majority ranged loadouts', () => {
  const s = session();
  const before = JSON.stringify(s.state.units.U_LOOTAS_A);
  const h0 = s.hash;
  const sw = specialWeaponModels(s.state as Dict, (s.ctx.data as Dict).loadout);
  assert.deepEqual([...sw].filter((k) => k.startsWith('U_LOOTAS_A/')).sort(), ['U_LOOTAS_A/m10', 'U_LOOTAS_A/m11', 'U_LOOTAS_A/m9']);
  assert.equal(JSON.stringify(s.state.units.U_LOOTAS_A), before, 'the board never resolves the live state');
  assert.equal(s.hash, h0);
  assert.equal(specialWeaponModels(s.state as Dict, undefined).size, 0, 'no loadout tables: no dashes');
});

test('svg: plate per unit under its anchor, data hooks on the ring / dash models, labels:false hides plates', () => {
  const s = session();
  const st = s.state as Dict;
  const sw = specialWeaponModels(st, (s.ctx.data as Dict).loadout);
  const svg = renderBoardSvg(st, { specialWeaponModels: sw });
  const lootas = st.units.U_LOOTAS_A as Dict;
  const plate = svg.match(/<g class="name-plate" data-unit="U_LOOTAS_A" data-model="m1" data-alive="11" data-total="11" transform="translate\(([\d.]+) ([\d.]+)\)">/);
  assert.ok(plate, 'the Lootas plate');
  assert.equal(Number(plate[1]), Math.round(lootas.models[0].position.x * 100) / 100);
  assert.equal(svg.match(/data-special-weapon="true"/g)?.length, sw.size);
  assert.match(svg, /data-unit="U_LOOTAS_A" data-model="m9"[^>]*data-special-weapon="true"/);
  assert.match(svg, /data-unit="U_LOOTAS_A" data-model="m1"[^>]*data-type-ring="rgb\(/);
  assert.match(svg, /<path d="M[^"]+" fill="none" stroke="rgb\(255,184,31\)"/);
  const drawn = boardView(st).units.filter((u) => u.models.some((m) => m.alive)).length;
  assert.equal(svg.match(/<g class="name-plate"/g)?.length, drawn, 'one plate per unit on the board');
  assert.doesNotMatch(renderBoardSvg(st, { labels: false }), /name-plate/);
  assert.doesNotMatch(renderBoardSvg(st), /data-special-weapon/, 'no set given: no dashes');
});
