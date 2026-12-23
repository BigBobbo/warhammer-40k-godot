// StratagemDialog._window_header_text (dialogs/StratagemDialog.gd:140-226) ported as
// src/stratagems/window-header.ts windowHeaderText: every Godot case of
// test/fixtures/stratagem-window-headers.json (40k/tools/parity/export_window_headers.gd, Godot 4.4,
// on tests/saves/cus11e_c5_active) gives the same header text, and the display names agree.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import type { State } from '../src/core/index.ts';
import { reactiveHeaderText, unitDisplayName, windowHeaderText } from '../src/stratagems/window-header.ts';
import { REPO_40K } from './support/save-roundtrip.ts';

type Dict = { [k: string]: any };
const G = JSON.parse(readFileSync(new URL('./fixtures/stratagem-window-headers.json', import.meta.url), 'utf8')) as Dict;

function fixtureState(): State {
  const r = loadSave(readFileSync(new URL(`tests/saves/${G.fixture}.w40ksave`, REPO_40K)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  return r.state as State;
}

test('window-header goldens: written by Godot 4.4 over every window id the header names', () => {
  assert.equal(G.format, 'w40k-stratagem-window-headers');
  assert.match(G.godot_version, /^4\.4/);
  assert.ok(G.cases.length >= 400, `${G.cases.length} cases`);
});

test('unitDisplayName = GameState.get_unit_display_name on the fixture', () => {
  const s = fixtureState();
  for (const [uid, name] of Object.entries(G.display_names as Dict)) assert.equal(unitDisplayName(s, uid), name, uid);
});

test('windowHeaderText = StratagemDialog._window_header_text for every Godot case', () => {
  const s = fixtureState();
  const bad: string[] = [];
  for (const c of G.cases as Dict[]) {
    const got = windowHeaderText(s, c.window_id, c.ctx);
    if (got !== c.text) bad.push(`${c.window_id} ${JSON.stringify(c.ctx)}: ${JSON.stringify(got)} != Godot ${JSON.stringify(c.text)}`);
  }
  assert.deepEqual(bad, []);
});

test('reactiveHeaderText = StratagemDialog reactive mode (:241-249): named after the shooter, generic without one', () => {
  const s = fixtureState();
  assert.equal(reactiveHeaderText(s, 'U_NOBZ_A'), `Your units are being targeted by ${G.display_names.U_NOBZ_A}!`);
  assert.equal(reactiveHeaderText(s, ''), 'Your units are being targeted!');
});
