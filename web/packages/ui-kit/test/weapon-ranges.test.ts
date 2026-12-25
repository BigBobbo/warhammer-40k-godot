// The Weapon Range Comparison panel (Main.gd T-103) on cf_g01's state: every ranged weapon of both players' units with
// an alive model, by owner / name / range, counted per alive model, longest first; the HUD opens it from the button
// above the army strip, and with its key when one is bound (unbound by default, as in Godot).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { cloneValue } from '@w40k/engine/core';
import { engineContextFor } from '@w40k/engine/replay';
import { mountHud } from '../src/hud.ts';
import { HOTKEY_BINDINGS } from '../src/hotkeys.ts';
import { weaponRangePanelHtml, weaponRangeRows } from '../src/weapon-ranges.ts';
import type { State } from '../src/model.ts';
import { scenarios } from './scenarios.ts';

const sc = scenarios().scenarios.find((x) => x.id === 'shooting')!;
const ctx = engineContextFor(scenarios().source, { windowDecider: null, seats: { isAi: () => false, networked: false } });

test('weaponRangeRows: ranged weapons only, aggregated per owner|name|range by alive models, longest range first', () => {
  const st = cloneValue(sc.state) as State;
  const rows = weaponRangeRows(st);
  assert.ok(rows.length > 3, `${rows.length} rows`);
  for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].range >= rows[i].range, 'range descending');
  assert.ok(rows.some((r) => r.owner === 1) && rows.some((r) => r.owner === 2), 'both players');
  // the expected count for one row, from the units themselves
  const r0 = rows[0];
  let want = 0;
  for (const u of Object.values(st.units) as State[]) {
    const alive = (u.models as State[]).filter((m) => m.alive !== false).length;
    if (alive === 0 || Number(u.owner) !== r0.owner) continue;
    for (const w of (u.meta?.weapons ?? []) as State[]) if (String(w.name) === r0.name && Number.parseInt(String(w.range).replace(/"/g, ''), 10) === r0.range) want += alive;
  }
  assert.equal(r0.count, want);
  // a destroyed unit's weapons leave the panel
  for (const u of Object.values(st.units) as State[]) if (Number(u.owner) === 2) for (const m of u.models as State[]) m.alive = false;
  assert.ok(weaponRangeRows(st).every((r) => r.owner === 1));
  assert.match(weaponRangePanelHtml([], ''), /\(no ranged weapons in play\).*Bind a key in Settings › Keybindings to toggle this panel/);
  assert.match(weaponRangePanelHtml([{ range: 24, name: 'Bolt rifle', owner: 1, count: 5 }], 'W'), /<span class="uk-wr-range">24"<\/span><span class="uk-wr-name">Bolt rifle ×5<\/span><span class="uk-wr-owner uk-vpt-p1">P1<\/span>.*Press W to close/);
});

test('HUD: the button above the army strip opens it, its hint closes it; a bound weapon_range_panel key toggles it', () => {
  const win = new Window({ width: 1440, height: 900 });
  const host = win.document.createElement('div');
  win.document.body.appendChild(host);
  const bindings = HOTKEY_BINDINGS.map((b) => (b.id === 'weapon_range_panel' ? { ...b, key: 'W' } : b));
  const hud = mountHud(host as unknown as HTMLElement, { ctx, state: sc.state, viewer: sc.viewer, log: [], selectedUnitId: null }, {}, { bindings });
  const panel = hud.el.querySelector('.uk-weapon-ranges') as unknown as HTMLElement;
  const btn = hud.el.querySelector('.uk-hud-left [data-uk-wr-open]') as unknown as HTMLElement;
  assert.ok(btn, 'the button sits above the army strip');
  btn.click();
  assert.equal(panel.hidden, false);
  assert.equal(panel.querySelectorAll('.uk-wr-row').length, weaponRangeRows(sc.state).length);
  assert.match(panel.textContent ?? '', /Press W to close/);
  (panel.querySelector('[data-uk-wr-close]') as unknown as HTMLElement).click();
  assert.equal(panel.hidden, true);
  win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'w', code: 'KeyW', bubbles: true }) as never);
  assert.equal(panel.hidden, false, 'W (bound) opens it');
  win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'w', code: 'KeyW', bubbles: true }) as never);
  assert.equal(panel.hidden, true, 'W again closes it');
  hud.destroy();
});
