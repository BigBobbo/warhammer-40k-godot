// Save & Load (src/save-load.ts — SaveLoadDialog.gd + SaveLoadManager.gd). The metadata, display name, tooltip,
// round / phase / faction texts and the name sanitizer are checked against Godot's own output on the same saves
// (fixtures/save-dialog-godot.json, written by 40k/tools/parity/export_save_dialog_goldens.gd); the dialog is driven
// in happy-dom on a memory store: save -> list -> preview -> load round-trips the state hash.

import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import {
  AUTOSAVE_PHASES, MAX_SAVE_SLOTS, QUICKSAVE_NAME, SaveLoadDialog, phaseStartAutosave, UI_MODAL_Z, createSaveMetadata, defaultSaveName, detachmentNames, loadText, memorySaveStore, saveDisplayName,
  saveFactionText, saveGameTo, saveGameType, saveLoadHotkey, savePhaseName, saveRoundText, saveText, saveTimestampText, saveTooltip, sanitizeSaveName, slotLabel, sortAndFilter, stateHash,
} from '../src/save-load.ts';
import type { SaveEntry, SaveLoadHooks, SaveMetadata } from '../src/save-load.ts';
import { HOTKEY_BINDINGS } from '../src/hotkeys.ts';
import type { State } from '../src/model.ts';

const GOLDENS = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/save-dialog-godot.json', import.meta.url)), 'utf8')) as {
  saves: { path: string; load_ok: boolean; custom: { description: string }; metadata: SaveMetadata; display_name: string; display_name_plain: string; tooltip: string; round_text: string; game_type: string; faction_text: string }[];
  phase_names: [number, string][];
  sanitize: [string, string][];
};
const PINNED = 1798000000;
const savePath = (res: string): string => fileURLToPath(new URL(`../../../../40k/${res.replace('res://', '')}`, import.meta.url));
const fixtures = new Map<string, State>();
const loadFixture = (res: string): State => {
  const st = fixtures.get(res);
  assert.ok(st, `fixture ${res} loaded`);
  return structuredClone(st);
};

before(async () => {
  for (const res of ['res://tests/saves/cus11e_c5_active.w40ksave', 'res://tests/saves/mirror_orks_2000_predeploy.w40ksave', 'res://tests/saves/asym_2000_predeploy.w40ksave']) {
    const text = readFileSync(savePath(res), 'utf8');
    const r = await loadText(text);
    assert.ok(r.ok, `loadText ${res}: ${r.ok ? '' : r.error}`);
    const n = loadSave(text, { codec: nodeGzipCodec });
    assert.ok(n.ok);
    assert.equal(stateHash(r.state), stateHash(n.state as never), 'DecompressionStream path == the node zlib codec');
    fixtures.set(res, r.state);
  }
});
const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};

test('createSaveMetadata == SaveLoadManager._create_save_metadata on three real saves (game_state, save_info, preview, version, custom keys)', () => {
  assert.equal(GOLDENS.saves.length, 3);
  for (const g of GOLDENS.saves) {
    assert.equal(g.load_ok, true, g.path);
    const md = createSaveMetadata(loadFixture(g.path), PINNED, g.custom);
    assert.deepEqual(JSON.parse(JSON.stringify(md)), g.metadata, g.path);
  }
});

test('display name / tooltip / round / game type / faction text == SaveLoadDialog on the same metadata', () => {
  for (const g of GOLDENS.saves) {
    const name = g.path.split('/').pop()!.replace('.w40ksave', '');
    const e: SaveEntry = { name, metadata: g.metadata };
    assert.equal(saveDisplayName(e), g.display_name, g.path);
    assert.equal(saveDisplayName({ name, metadata: { ...g.metadata, save_info: { ...g.metadata.save_info, description: '' } } }), g.display_name_plain);
    assert.equal(saveRoundText(g.metadata), g.round_text);
    assert.equal(saveGameType(g.metadata), g.game_type);
    assert.equal(saveFactionText(g.metadata), g.faction_text);
    assert.equal(saveTooltip(e), g.tooltip);
  }
  assert.equal(saveTimestampText(PINNED), '2026-12-23 04:26');
});

test('savePhaseName == _get_phase_name for every phase (and Unknown out of range); sanitizeSaveName == _sanitize_save_name', () => {
  for (const [i, nm] of GOLDENS.phase_names) assert.equal(savePhaseName(i), nm, String(i));
  for (const [inp, out] of GOLDENS.sanitize) assert.equal(sanitizeSaveName(inp), out, inp);
  assert.equal(sanitizeSaveName('x'.repeat(250)).length, 200);
  assert.equal(defaultSaveName(new Date(2026, 11, 24, 9, 5, 7)), 'save_2026-12-24_09-05-07');
});

test('AI seats: "[P2 AI]" suffix and "vs AI" type; multiplayer saves "Multiplayer"; detachments deduped primary-first', () => {
  const md = GOLDENS.saves[0].metadata;
  const ai = { ...md, game_state: { ...md.game_state, player2_type: 'AI' } };
  assert.equal(saveDisplayName({ name: 'x', metadata: ai }), `${md.save_info.description} - 2026-12-23 04:26  [P2 AI]`);
  assert.equal(saveGameType(ai), 'vs AI');
  assert.equal(saveGameType({ ...md, game_state: { ...md.game_state, is_multiplayer: true } }), 'Multiplayer');
  assert.deepEqual(detachmentNames({ detachment: 'Kult of Speed', detachments: ['War Horde', 'kult of speed', 'Bully Boyz'] }), ['Kult of Speed', 'Bully Boyz'], 'a different first entry is dropped, then deduped by det_key');
  assert.deepEqual(detachmentNames({ detachment: 'Kult of Speed', detachments: ['Kult of Speed', 'Bully Boyz'] }), ['Kult of Speed', 'Bully Boyz']);
  assert.deepEqual(detachmentNames({ detachments: ['A', 'B'] }), ['A', 'B']);
});

test('sortAndFilter: the five sort modes and the filter over name / description / factions', () => {
  const mk = (name: string, created: number, desc = '', p2 = 'HUMAN', faction = 'Orks'): SaveEntry => ({
    name,
    metadata: { created_at: created, save_info: { save_type: 'manual', description: desc, tags: [] }, game_state: { player1_type: 'HUMAN', player2_type: p2 } as never, preview: { battle_round: 1, players: { '1': { faction } as never } } },
  });
  const list = [mk('b', 2), mk('a', 3, '', 'AI'), mk('c', 1, 'Zulu', 'HUMAN', 'Adeptus Custodes')];
  assert.deepEqual(sortAndFilter(list, 'date_newest', '').map((e) => e.name), ['a', 'b', 'c']);
  assert.deepEqual(sortAndFilter(list, 'date_oldest', '').map((e) => e.name), ['c', 'b', 'a']);
  assert.deepEqual(sortAndFilter(list, 'name_az', '').map((e) => e.name), ['a', 'b', 'c']);
  assert.deepEqual(sortAndFilter(list, 'name_za', '').map((e) => e.name), ['c', 'b', 'a']);
  assert.deepEqual(sortAndFilter(list, 'game_type', '').map((e) => e.name), ['b', 'c', 'a'], 'PvP < vs AI, then newest first');
  assert.deepEqual(sortAndFilter(list, 'date_newest', 'custodes').map((e) => e.name), ['c']);
  assert.deepEqual(sortAndFilter(list, 'date_newest', ' ZUL ').map((e) => e.name), ['c']);
});

test('saveText / loadText round-trip the state hash; slotLabel reads "<P1> vs <P2>  Round N - Phase  <time>"', async () => {
  const st = loadFixture('res://tests/saves/cus11e_c5_active.w40ksave');
  const text = saveText(st, PINNED);
  const r = await loadText(text);
  assert.ok(r.ok);
  assert.equal(stateHash(r.state), stateHash(st));
  const store = memorySaveStore();
  const rec = await saveGameTo(store, 'slot_1', st, PINNED * 1000, { type: 'slot', slot_number: 1 });
  assert.equal(rec.metadata.save_info.save_type, 'slot');
  assert.equal(rec.metadata.slot_number, 1);
  assert.equal(slotLabel(rec.metadata), 'Adeptus Custodes vs Orks  Round 2 - Command  2026-12-23 04:26');
  assert.equal(slotLabel(null), '[Empty]');
});

test('saveLoadHotkey: "[" quick save, "]" quick load, Alt+1..5 save slot (web-deviations #1), Shift+1..5 load slot; nothing else', () => {
  const k = (code: string, key: string, m: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}) => saveLoadHotkey({ code, key, ctrlKey: !!m.ctrl, shiftKey: !!m.shift, altKey: !!m.alt, metaKey: false });
  assert.deepEqual(k('BracketLeft', '['), { kind: 'quick_save' });
  assert.deepEqual(k('BracketRight', ']'), { kind: 'quick_load' });
  // Mac Option+1 types '¡': the key code decides
  const macOption = ['¡', '™', '£', '¢', '∞'];
  for (let s = 1; s <= MAX_SAVE_SLOTS; s++) {
    assert.deepEqual(k(`Digit${s}`, String(s), { alt: true }), { kind: 'save_slot', slot: s });
    assert.deepEqual(k(`Digit${s}`, macOption[s - 1], { alt: true }), { kind: 'save_slot', slot: s });
    assert.equal(k(`Digit${s}`, String(s), { ctrl: true }), null, "Godot's Ctrl+N is the browser's tab switch: not the default");
    assert.deepEqual(k(`Digit${s}`, '!', { shift: true }), { kind: 'load_slot', slot: s });
  }
  // rebinding (Settings › Controls) is honoured: slot 3 back on Ctrl+3
  const rebound = HOTKEY_BINDINGS.map((b) => (b.id === 'save_slot_3' ? { ...b, mods: { ctrl: true } } : b));
  assert.deepEqual(saveLoadHotkey({ code: 'Digit3', key: '3', ctrlKey: true, shiftKey: false, altKey: false, metaKey: false }, rebound), { kind: 'save_slot', slot: 3 });
  assert.equal(saveLoadHotkey({ code: 'Digit3', key: '3', ctrlKey: false, shiftKey: false, altKey: true, metaKey: false }, rebound), null);
  assert.equal(k('Digit6', '6', { alt: true }), null);
  assert.equal(k('Digit1', '1'), null);
  assert.equal(k('BracketLeft', '[', { alt: true }), null);
});

function mountDialog(state: State, extra: Partial<SaveLoadHooks> = {}) {
  const w = new Window({ width: 1280, height: 800 });
  const host = w.document.createElement('div');
  w.document.body.appendChild(host);
  const store = memorySaveStore();
  const loaded: State[] = [];
  const notes: string[] = [];
  let now = PINNED * 1000;
  const dlg = new SaveLoadDialog(host as unknown as HTMLElement, {
    store,
    current: () => state,
    load: (s) => void loaded.push(s),
    notify: (t) => void notes.push(t),
    now: () => (now += 60000),
    mainMenu: () => undefined,
    ...extra,
  });
  const $ = (sel: string) => dlg.el.querySelector(sel) as unknown as HTMLElement & HTMLInputElement;
  const click = async (sel: string) => {
    const b = $(sel);
    assert.ok(b, sel);
    b.click();
    await flush();
  };
  return { w, dlg, store, loaded, notes, $, click };
}

test('SaveLoadDialog: Godot layout (title, Create New Save, 5 slots, filter, sort, preview placeholder, buttons) at UI_MODAL_Z', async () => {
  const st = loadFixture('res://tests/saves/cus11e_c5_active.w40ksave');
  const { dlg, $ } = mountDialog(st);
  assert.equal(dlg.visible, false);
  await dlg.show();
  assert.equal(dlg.visible, true);
  assert.equal(dlg.el.style.zIndex, String(UI_MODAL_Z));
  assert.equal(UI_MODAL_Z, 2000);
  const text = dlg.el.textContent ?? '';
  for (const s of ['SAVE & LOAD GAME', 'Create New Save', 'Save Slots (Alt+1..5 save, Shift+1..5 load)', 'Existing Saves', 'No saved games yet.', 'Select a save file', 'to see preview']) assert.ok(text.includes(s), s);
  assert.equal($('#sl-name').getAttribute('placeholder'), 'Enter save name (leave empty for timestamp)');
  assert.equal($('#sl-filter').getAttribute('placeholder'), 'Search by name...');
  assert.deepEqual([...dlg.el.querySelectorAll('#sl-sort option')].map((o) => o.textContent), ['Date (Newest)', 'Date (Oldest)', 'Name (A-Z)', 'Name (Z-A)', 'Game Type']);
  assert.equal(dlg.el.querySelectorAll('.uk-sl-slot').length, 5);
  assert.deepEqual([...dlg.el.querySelectorAll('.uk-sl-slot-info')].map((e) => e.textContent), Array(5).fill('[Empty]'));
  for (const id of ['#sl-load', '#sl-delete', '#sl-export']) assert.ok($(id).hasAttribute('disabled'), id);
  for (const id of ['#sl-import', '#sl-menu', '#sl-close']) assert.ok(!$(id).hasAttribute('disabled'), id);
  // the Import file input is not redrawn (a file picked while the stored list arrives must not land on a detached input)
  const file = $('#sl-import-file');
  assert.equal(file.getAttribute('type'), 'file');
  await dlg.refresh();
  await dlg.show();
  assert.equal($('#sl-import-file'), file);
  assert.equal(dlg.el.querySelectorAll('#sl-import-file').length, 1);
});

test('SaveLoadDialog: a save name typed while the stored list is still arriving survives the redraw (and is the save\'s name)', async () => {
  const st = loadFixture('res://tests/saves/cus11e_c5_active.w40ksave');
  const mem = memorySaveStore();
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  const slow = { ...mem, list: async () => { await gate; return mem.list(); } };
  const { dlg, $, click } = mountDialog(st, { store: slow });
  const shown = dlg.show(); // drawn at once; the list redraws when the store answers
  $('#sl-name').value = 'Typed early';
  $('#sl-name').focus();
  release();
  await shown;
  assert.equal($('#sl-name').value, 'Typed early');
  assert.equal(dlg.el.ownerDocument.activeElement, $('#sl-name'));
  await click('#sl-save');
  assert.ok((await slow.list()).some((e) => e.name === 'Typed early'));
  assert.equal($('#sl-name').value, '', 'a done save clears the field');
});

test('SaveLoadDialog: named save, overwrite confirmation, select -> preview, load confirmation -> host load with the same state hash; delete confirmation', async () => {
  const st = loadFixture('res://tests/saves/cus11e_c5_active.w40ksave');
  const { dlg, $, click, loaded, store } = mountDialog(st);
  await dlg.show();
  $('#sl-name').value = 'Before the charge';
  await click('#sl-save');
  assert.deepEqual((await store.list()).map((e) => e.name), ['Before the charge']);
  const row = dlg.el.querySelector('.uk-sl-row') as unknown as HTMLElement;
  assert.ok(row.textContent!.startsWith('Before the charge - '), row.textContent!);
  assert.ok(row.getAttribute('title')!.includes('Phase: Command\nActive Player: 1\nFile: Before the charge'));
  // overwrite
  $('#sl-name').value = 'Before the charge';
  await click('#sl-save');
  assert.ok($('.uk-sl-confirm').textContent!.includes("A save file named 'Before the charge' already exists."));
  await click('[data-sl="confirm-no"]');
  assert.equal($('.uk-sl-confirm'), null);
  // a cancelled overwrite keeps the name typed (Godot clears save_name_input only after a save: _perform_save)
  assert.equal($('#sl-name').value, 'Before the charge');
  // empty name -> timestamp name
  $('#sl-name').value = '';
  await click('#sl-save');
  assert.equal((await store.list()).filter((e) => /^save_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d$/.test(e.name)).length, 1);
  // select + preview
  await click('.uk-sl-row[data-name="Before the charge"]');
  const pv = $('#sl-preview').textContent ?? '';
  for (const s of ['Round 2', 'Command', 'Player 1', 'Adeptus Custodes', 'Guardians of the Throne', '3000pts', 'VP: 0', 'CP: 6', 'Units: 13/13', 'Models: 30/30', 'Player 2', 'Orks']) assert.ok(pv.includes(s), s);
  assert.ok(!$('#sl-load').hasAttribute('disabled'));
  await click('#sl-load');
  assert.ok($('.uk-sl-confirm').textContent!.includes("Loading a save will replace your current game.Any unsaved progress will be lost.Load 'Before the charge'?"));
  await click('[data-sl="confirm-yes"]');
  assert.equal(loaded.length, 1);
  assert.equal(stateHash(loaded[0]), stateHash(st));
  assert.equal(dlg.visible, false, 'the dialog closes on load');
  // delete
  await dlg.show();
  await click('.uk-sl-row[data-name="Before the charge"]');
  await click('#sl-delete');
  assert.ok($('.uk-sl-confirm').textContent!.includes("Are you sure you want to delete the save file 'Before the charge'?"));
  await click('[data-sl="confirm-yes"]');
  assert.deepEqual((await store.list()).map((e) => e.name).filter((n) => n === 'Before the charge'), []);
});

test('SaveLoadDialog: slots (save / overwrite / load / delete), filter empty text, quick save + load hotkeys, multiplayer guest cannot load', async () => {
  const st = loadFixture('res://tests/saves/cus11e_c5_active.w40ksave');
  const { dlg, $, click, loaded, notes, store } = mountDialog(st);
  await dlg.show();
  await click('[data-sl="slot-save"][data-slot="2"]');
  assert.equal(notes.at(-1), 'Saved to slot 2!');
  assert.ok($('.uk-sl-slot[data-slot="2"] .uk-sl-slot-info').textContent!.startsWith('Adeptus Custodes vs Orks  Round 2 - Command  '));
  await click('[data-sl="slot-save"][data-slot="2"]');
  assert.ok($('.uk-sl-confirm').textContent!.includes('Slot 2 already has a save.Overwrite it?'));
  await click('[data-sl="confirm-yes"]');
  await click('[data-sl="slot-load"][data-slot="2"]');
  assert.ok($('.uk-sl-confirm').textContent!.includes('Loading Slot 2 will replace your current game.'));
  await click('[data-sl="confirm-yes"]');
  assert.equal(loaded.length, 1);
  assert.equal(notes.at(-1), 'Loaded slot 2!');
  await dlg.show();
  const filter = $('#sl-filter');
  filter.value = 'nothing-like-this';
  filter.dispatchEvent(new (filter.ownerDocument.defaultView as unknown as typeof globalThis).Event('input', { bubbles: true }));
  assert.ok(dlg.el.textContent!.includes('No saves match "nothing-like-this".'));
  await click('[data-sl="slot-delete"][data-slot="2"]');
  await click('[data-sl="confirm-yes"]');
  assert.equal(await store.get('slot_2'), null);
  dlg.hide();
  // hotkeys (dialog closed)
  assert.equal(await dlg.loadSlot(4), false);
  assert.equal(notes.at(-1), 'Slot 4 is empty!');
  await dlg.hotkey({ kind: 'quick_save' });
  assert.equal(notes.at(-1), 'Game saved!');
  assert.equal((await store.get(QUICKSAVE_NAME))?.metadata.save_info?.save_type, 'quicksave');
  await dlg.hotkey({ kind: 'quick_load' });
  assert.equal(loaded.length, 2);
  // nothing while the dialog is open
  await dlg.show();
  await dlg.hotkey({ kind: 'quick_load' });
  assert.equal(loaded.length, 2);
  dlg.hide();
  // SAVE-8
  const g = mountDialog(st, { canLoad: () => false });
  await g.dlg.show();
  assert.equal(g.$('#sl-load'), null);
  assert.equal(g.dlg.el.querySelectorAll('[data-sl="slot-load"]').length, 0);
  g.dlg.hide();
  await g.dlg.hotkey({ kind: 'quick_load' });
  assert.equal(g.notes.at(-1), 'Only host can load games in multiplayer');
});

test('SaveLoadDialog: Main Menu asks first; Close and Escape close', async () => {
  let menu = 0;
  const { dlg, click } = mountDialog({}, { mainMenu: () => void menu++ });
  await dlg.show();
  await click('#sl-menu');
  assert.ok(dlg.el.textContent!.includes('Return to the Main Menu?Any unsaved progress will be lost.'));
  await click('[data-sl="confirm-yes"]');
  assert.equal(menu, 1);
  assert.equal(dlg.visible, false);
  await dlg.show();
  await click('#sl-close');
  assert.equal(dlg.visible, false);
  // Escape: closes an open confirmation first, then the dialog
  await dlg.show();
  await click('#sl-menu');
  const esc = () => dlg.el.querySelector('#sl-filter')!.dispatchEvent(new (dlg.el.ownerDocument.defaultView as unknown as typeof globalThis).KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  esc();
  assert.equal(dlg.el.querySelector('.uk-sl-confirm'), null);
  assert.equal(dlg.visible, true);
  esc();
  assert.equal(dlg.visible, false);
  assert.equal(menu, 1);
});

test('SaveLoadDialog from the main menu (no game: current() null): Save off, Load works; custom metadata rides every save', async () => {
  const st = loadFixture('res://tests/saves/asym_2000_predeploy.w40ksave');
  const store = memorySaveStore();
  const w = new Window();
  const host = w.document.createElement('div');
  w.document.body.appendChild(host);
  const inGame = new SaveLoadDialog(host as unknown as HTMLElement, { store, current: () => st, load: () => undefined, customMetadata: () => ({ web_game: { mode: 'hotseat', seed: 7 } }) });
  await inGame.saveSlot(3);
  assert.deepEqual((await store.get('slot_3'))?.metadata.web_game, { mode: 'hotseat', seed: 7 });
  assert.equal((await store.get('slot_3'))?.metadata.save_info?.save_type, 'slot');
  const loaded: State[] = [];
  const notes: string[] = [];
  const menu = new SaveLoadDialog(host as unknown as HTMLElement, { store, current: () => null, load: (s) => void loaded.push(s), notify: (t) => void notes.push(t) });
  await menu.show();
  const $ = (sel: string) => menu.el.querySelector(sel) as unknown as HTMLElement;
  assert.ok($('#sl-save').hasAttribute('disabled'));
  assert.ok($('[data-sl="slot-save"][data-slot="1"]').hasAttribute('disabled'));
  assert.equal($('#sl-menu'), null, 'no Main Menu button on the main menu');
  await menu.save('x');
  assert.equal(notes.at(-1), 'No game in progress to save');
  assert.equal(await menu.loadSlot(3), true);
  assert.equal(stateHash(loaded[0]), stateHash(st));
});

test('phaseStartAutosave == SaveLoadManager._on_phase_changed_named_autosave: "R<round> - <army 1> vs <army 2> - <Phase>" in the phase-bar phases only', () => {
  const st = loadFixture('res://tests/saves/cus11e_c5_active.w40ksave') as unknown as { factions: { [p: string]: { name: string } }; meta: { [k: string]: unknown } };
  assert.deepEqual([...AUTOSAVE_PHASES], ['DEPLOYMENT', 'COMMAND', 'MOVEMENT', 'SHOOTING', 'CHARGE', 'FIGHT', 'SCORING']);
  const f1 = String(st.factions['1'].name);
  const f2 = String(st.factions['2'].name);
  const at = (phase: number) => phaseStartAutosave({ ...st, meta: { ...st.meta, phase, battle_round: 2, active_player: 2 } } as never);
  // GameStateData.Phase: 1 DEPLOYMENT, 6 COMMAND .. 11 SCORING are saved; FORMATIONS, the roll-offs, SCOUT, MORALE are not
  for (const [phase, name] of [[1, 'Deployment'], [6, 'Command'], [7, 'Movement'], [8, 'Shooting'], [9, 'Charge'], [10, 'Fight'], [11, 'Scoring']] as const) {
    const a = at(phase)!;
    assert.equal(a.name, `R2 - ${f1} vs ${f2} - ${name}`);
    assert.deepEqual(a.custom, { type: 'autosave', auto_generated: true, trigger: 'phase_start', phase: name, active_player: 2, battle_round: 2 });
  }
  for (const phase of [0, 2, 3, 4, 5, 12, 13]) assert.equal(at(phase), null, `phase ${phase}`);
  // GameState.get_faction_name: "Player N" without a faction
  assert.equal(phaseStartAutosave({ meta: { phase: 6, battle_round: 1 } } as never)?.name, 'R1 - Player 1 vs Player 2 - Command');
});

test('SaveLoadDialog.phaseAutosave: an autosave record (metadata type autosave) and the "Game autosaved" toast, not "Game saved!"', async () => {
  const st = loadFixture('res://tests/saves/cus11e_c5_active.w40ksave');
  const { dlg, store, notes } = mountDialog(st);
  const name = await dlg.phaseAutosave(st);
  assert.ok(name !== null && name.startsWith('R'), String(name));
  const rec = await store.get(name!);
  assert.ok(rec);
  assert.equal(rec!.metadata.save_info?.save_type, 'autosave');
  assert.equal((rec!.metadata as { [k: string]: unknown }).trigger, 'phase_start');
  const back = await loadText(rec!.text);
  assert.ok(back.ok);
  assert.equal(stateHash(back.state), stateHash(st));
  assert.deepEqual(notes, ['Game autosaved']);
  // outside the phase-bar phases: nothing
  assert.equal(await dlg.phaseAutosave({ ...(st as object), meta: { ...((st as { meta: object }).meta), phase: 0 } } as never), null);
  assert.equal(notes.length, 1);
});
