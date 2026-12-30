// Cloud saves in the Save & Load dialog (src/save-load.ts hooks.cloud — SaveLoadManager's desktop dual-write +
// SaveLoadDialog's merged list): what uploads (named, quick, phase autosave; never slots or imports), the merged list
// (a local save wins its name, "[Cloud] " / "[Shared] " rows), the button states (Delete off for a shared row,
// Export off for a cloud-only one), the download by owner_id and its errors, delete-own-only, the list failure
// (local rows stay + Godot's toast), a failed upload (the local save stands, the notice says the cloud copy failed),
// and the game_data encoding (gzip + base64 at 50 KB+, as StateSerializer). Driven in happy-dom on memory stores.

import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import {
  CLOUD_LIST_FAILED_TEXT, SaveLoadDialog, cloudGameData, cloudSaveRows, cloudUploadFailedText, createSaveMetadata, loadText, memorySaveStore, mergeSaveLists, saveDisplayName, saveText, stateHash,
} from '../src/save-load.ts';
import type { CloudSaveStore, SaveEntry, SaveLoadHooks, SaveMetadata, SaveRecord } from '../src/save-load.ts';
import type { State } from '../src/model.ts';

const PINNED = 1798000000;
const ME = 'player-me-000001';
const THEM = 'player-them-00002';
const FIXTURE = fileURLToPath(new URL('../../../../40k/tests/saves/cus11e_c5_active.w40ksave', import.meta.url));
let GODOT_TEXT = '';
let ST: State;
const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};
/** Flush until `done` (at most 10 s): a compressed save inflates off-thread, which can outlast one flush on a busy machine. */
const until = async (done: () => boolean): Promise<void> => {
  for (const end = Date.now() + 10000; !done() && Date.now() < end;) await flush();
};

before(async () => {
  GODOT_TEXT = readFileSync(FIXTURE, 'utf8');
  const r = await loadText(GODOT_TEXT);
  assert.ok(r.ok);
  ST = r.state;
});

interface CloudRow { name: string; owner: string; metadata: Partial<SaveMetadata>; text: string }

/** A memory save server: rows per (owner, name), one request at a time; `fail` makes the named operation throw that text. */
function memoryCloud(rows: CloudRow[] = []) {
  const calls: string[] = [];
  const fail: { [op: string]: string } = {};
  let gate: Promise<void> | null = null;
  let putGate: Promise<void> | null = null;
  const store: CloudSaveStore = {
    list: async () => {
      calls.push('list');
      if (gate) await gate;
      if (fail.list) throw new Error(fail.list);
      return cloudSaveRows({ saves: rows.map((r) => ({ save_name: r.name, metadata: r.metadata, ownership: r.owner === ME ? 'own' : 'shared', owner_id: r.owner })) });
    },
    get: async (name, ownerId) => {
      calls.push(`get ${name} ${ownerId}`);
      if (fail.get) throw new Error(fail.get);
      const r = rows.find((x) => x.name === name && x.owner === ownerId);
      if (!r) throw new Error('Save not found');
      return { metadata: r.metadata, text: r.text };
    },
    put: async (name, metadata, text) => {
      calls.push(`put ${name}`);
      if (putGate) await putGate;
      if (fail.put) throw new Error(fail.put);
      const i = rows.findIndex((x) => x.name === name && x.owner === ME);
      const row = { name, owner: ME, metadata, text: await cloudGameData(text) };
      if (i >= 0) rows[i] = row;
      else rows.push(row);
    },
    remove: async (name) => {
      calls.push(`remove ${name}`);
      if (fail.remove) throw new Error(fail.remove);
      const i = rows.findIndex((x) => x.name === name && x.owner === ME);
      if (i < 0) throw Object.assign(new Error('Save not found'), { status: 404 });
      rows.splice(i, 1);
    },
    playerId: async () => ME,
  };
  // one request at a time, in order, as CloudSaves' queue (CloudStorage._enqueue_request)
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => (...a: A): Promise<R> => {
    const p = queue.then(() => f(...a));
    queue = p.catch(() => undefined);
    return p;
  };
  for (const k of ['list', 'get', 'put', 'remove'] as const) (store as unknown as Record<string, unknown>)[k] = serial(store[k] as (...a: unknown[]) => Promise<unknown>);
  return {
    store, rows, calls, fail,
    hold: () => { let open: () => void = () => undefined; gate = new Promise<void>((r) => (open = r)); return () => { gate = null; open(); }; },
    holdPut: () => { let open: () => void = () => undefined; putGate = new Promise<void>((r) => (open = r)); return () => { putGate = null; open(); }; },
  };
}

function mount(cloud: CloudSaveStore | null, extra: Partial<SaveLoadHooks> = {}) {
  const w = new Window({ width: 1280, height: 800 });
  const host = w.document.createElement('div');
  w.document.body.appendChild(host);
  const store = memorySaveStore();
  const loaded: { state: State; rec: SaveRecord }[] = [];
  const notes: string[] = [];
  const logs: string[] = [];
  let now = PINNED * 1000;
  const dlg = new SaveLoadDialog(host as unknown as HTMLElement, {
    store,
    current: () => ST,
    load: (state, rec) => void loaded.push({ state, rec }),
    notify: (t) => void notes.push(t),
    log: (l) => void logs.push(l),
    now: () => (now += 60000),
    cloud: () => cloud,
    ...extra,
  });
  const $ = (sel: string) => dlg.el.querySelector(sel) as unknown as HTMLElement & HTMLInputElement;
  const click = async (sel: string) => {
    const b = $(sel);
    assert.ok(b, sel);
    b.click();
    await flush();
  };
  const rows = () => [...dlg.el.querySelectorAll('.uk-sl-row')].map((r) => (r.textContent ?? '').replace(/ - \d{4}-\d\d-\d\d \d\d:\d\d/, ' - <ts>'));
  return { dlg, store, loaded, notes, logs, $, click, rows };
}

const mdOf = (desc: string, created = PINNED): SaveMetadata => createSaveMetadata(ST, created, { type: 'manual', description: desc });

test('labels and merge: "[Shared] " for another player\'s row, "[Cloud] " for a cloud-only own row; a local save wins its name', () => {
  const md = mdOf('Before the charge');
  assert.ok(saveDisplayName({ name: 'a', metadata: md }).startsWith('Before the charge - '));
  assert.ok(saveDisplayName({ name: 'a', metadata: md, source: 'cloud', ownership: 'own', owner_id: ME }).startsWith('[Cloud] Before the charge - '));
  assert.ok(saveDisplayName({ name: 'a', metadata: md, source: 'cloud', ownership: 'shared', owner_id: THEM }).startsWith('[Shared] Before the charge - '));
  const local: SaveEntry[] = [{ name: 'x', metadata: {} }, { name: 'y', metadata: {} }];
  const cloud: SaveEntry[] = [{ name: 'y', metadata: {}, source: 'cloud', ownership: 'own' }, { name: 'z', metadata: {}, source: 'cloud', ownership: 'shared' }];
  assert.deepEqual(mergeSaveLists(local, cloud).map((e) => [e.name, e.source ?? 'local']), [['x', 'local'], ['y', 'local'], ['z', 'cloud']]);
  assert.deepEqual(cloudSaveRows({ saves: [{ save_name: 'q', metadata: '{"version":"1"}' }] }), [{ name: 'q', metadata: { version: '1' }, source: 'cloud', ownership: 'own', owner_id: '' }]);
  assert.deepEqual(cloudSaveRows(null), []);
});

test('cloudGameData: under 50 KB the text as it is; at 50 KB+ gzip + base64 that the engine (Godot\'s reader) and loadText read back', async () => {
  assert.equal(await cloudGameData('{"a":1}'), '{"a":1}');
  const plain = saveText(ST, PINNED);
  assert.ok(plain.length > 50 * 1024);
  const up = await cloudGameData(plain);
  assert.match(up, /^[A-Za-z0-9+/]+=*$/);
  assert.equal(await cloudGameData(up), up, 'already compressed: unchanged');
  const viaNode = loadSave(up, { codec: nodeGzipCodec });
  assert.ok(viaNode.ok);
  assert.equal(stateHash(viaNode.state as never), stateHash(ST));
  const viaBrowser = await loadText(up);
  assert.ok(viaBrowser.ok && stateHash(viaBrowser.state) === stateHash(ST));
});

test('uploads: a named save, the quick save and the phase autosave go to the cloud (same metadata + text); slots stay local', async () => {
  const c = memoryCloud();
  const { dlg, store, notes, $, click } = mount(c.store);
  await dlg.show();
  $('#sl-name').value = 'Before the charge';
  await click('#sl-save');
  await dlg.quickSave();
  const auto = await dlg.phaseAutosave(ST);
  await dlg.saveSlot(2);
  await dlg.cloudIdle();
  assert.deepEqual(c.calls.filter((x) => x.startsWith('put')), ['put Before the charge', 'put quicksave', `put ${auto}`]);
  const local = await store.get('Before the charge');
  const up = c.rows.find((r) => r.name === 'Before the charge')!;
  assert.deepEqual(up.metadata, local!.metadata, 'the local metadata, verbatim (SaveLoadManager._upload_save_copy_to_cloud)');
  assert.equal((await loadText(up.text)).ok, true);
  const back = await loadText(up.text);
  assert.ok(back.ok && stateHash(back.state) === stateHash(ST));
  assert.equal(c.rows.find((r) => r.name === 'slot_2'), undefined, 'save_game_to_slot never uploads');
  assert.ok(notes.includes('Saved: Before the charge') && notes.includes('Game saved!') && notes.includes('Game autosaved') && notes.includes('Saved to slot 2!'));
  assert.ok(!notes.some((n) => /cloud save failed/.test(n)));
});

test('merged list: local rows at once, then the cloud\'s; Refresh off while it loads; prefixes, button states, slots local only', async () => {
  const c = memoryCloud([
    { name: 'Both', owner: ME, metadata: mdOf('Both', PINNED + 10), text: GODOT_TEXT },
    { name: 'Mine in cloud', owner: ME, metadata: mdOf('Mine in cloud', PINNED + 20), text: GODOT_TEXT },
    { name: 'Theirs', owner: THEM, metadata: mdOf('Theirs', PINNED + 30), text: GODOT_TEXT },
    { name: 'slot_1', owner: THEM, metadata: createSaveMetadata(ST, PINNED, { type: 'slot', slot_number: 1 }), text: GODOT_TEXT },
  ]);
  const { dlg, store, $, click, rows } = mount(c.store);
  await store.put({ name: 'Both', metadata: mdOf('Both', PINNED + 5), text: saveText(ST, PINNED) });
  const release = c.hold();
  const shown = dlg.show();
  await flush();
  assert.deepEqual(rows(), ['Both - <ts>'], 'the local saves are drawn at once');
  assert.ok($('#sl-refresh').hasAttribute('disabled'), 'Refresh is off while the cloud list loads');
  assert.equal($('#sl-refresh').getAttribute('title'), 'Reload the list of saved games from the server');
  release();
  await shown;
  assert.ok(!$('#sl-refresh').hasAttribute('disabled'));
  assert.deepEqual(rows(), ['[Shared] Theirs - <ts>', '[Cloud] Mine in cloud - <ts>', 'Both - <ts>', '[Shared] slot_1 - <ts>'], 'merged, newest first');
  const byName = (n: string) => dlg.el.querySelector(`.uk-sl-row[data-name="${n}"]`) as unknown as HTMLElement;
  assert.ok(byName('Both').textContent!.startsWith('Both - '), 'the local copy wins the name');
  assert.equal(byName('Both').getAttribute('data-source'), 'local');
  assert.ok(byName('Mine in cloud').textContent!.startsWith('[Cloud] Mine in cloud - '));
  assert.equal(byName('Mine in cloud').getAttribute('data-ownership'), 'own');
  assert.ok(byName('Theirs').textContent!.startsWith('[Shared] Theirs - '));
  assert.equal(byName('Theirs').getAttribute('data-ownership'), 'shared');
  // the slots are local files only: another player's cloud slot_1 does not fill Slot 1
  assert.equal($('.uk-sl-slot[data-slot="1"] .uk-sl-slot-info').textContent, '[Empty]');
  await click('.uk-sl-row[data-name="Theirs"]');
  assert.ok(!$('#sl-load').hasAttribute('disabled'));
  assert.ok($('#sl-delete').hasAttribute('disabled'), 'a shared row cannot be deleted');
  assert.ok($('#sl-export').hasAttribute('disabled'), 'a cloud-only row has nothing local to export');
  await click('.uk-sl-row[data-name="Mine in cloud"]');
  assert.ok(!$('#sl-delete').hasAttribute('disabled'));
  assert.ok($('#sl-export').hasAttribute('disabled'));
  await click('.uk-sl-row[data-name="Both"]');
  assert.ok(!$('#sl-delete').hasAttribute('disabled') && !$('#sl-export').hasAttribute('disabled'));
  // the selection survives a refresh that reorders the list
  await dlg.refresh();
  assert.equal(dlg.el.querySelector('.uk-sl-row.on')?.getAttribute('data-name'), 'Both');
  // the overwrite check sees my cloud names too (SaveLoadDialog._save_exists_in_cache) ...
  $('#sl-name').value = 'Mine in cloud';
  await click('#sl-save');
  assert.ok($('.uk-sl-confirm').textContent!.includes("A save file named 'Mine in cloud' already exists."));
  await click('[data-sl="confirm-no"]');
  // ... but not another player's: the save goes under my id, nothing of theirs is overwritten (web-deviations #2)
  $('#sl-name').value = 'Theirs';
  await click('#sl-save');
  assert.ok(!$('.uk-sl-confirm'), 'no overwrite prompt for a name only another player has');
  assert.ok(await store.get('Theirs'), 'saved at once');
});

test('load: a shared row downloads by its owner_id (Godot\'s notices), a Godot-written compressed save loads to its state; own cloud rows by my id', async () => {
  const godotMeta = JSON.parse(readFileSync(FIXTURE.replace(/\.w40ksave$/, '.meta'), 'utf8')) as SaveMetadata;
  const c = memoryCloud([{ name: 'From Godot', owner: THEM, metadata: godotMeta, text: GODOT_TEXT }, { name: 'Mine', owner: ME, metadata: mdOf('Mine'), text: saveText(ST, PINNED) }]);
  const { dlg, loaded, notes, $, click } = mount(c.store);
  await dlg.show();
  await click('.uk-sl-row[data-name="From Godot"]');
  await click('#sl-load');
  assert.ok($('.uk-sl-confirm').textContent!.includes("Load 'From Godot'?"));
  await click('[data-sl="confirm-yes"]');
  await until(() => notes.at(-1) === 'Game loaded!');
  assert.deepEqual(c.calls.filter((x) => x.startsWith('get')), [`get From Godot ${THEM}`]);
  assert.equal(loaded.length, 1);
  assert.equal(stateHash(loaded[0].state), stateHash(ST), 'the Godot desktop save (gzip + base64) loads to its state');
  assert.deepEqual(loaded[0].rec.metadata, godotMeta);
  assert.deepEqual(notes.slice(-3), ['Downloading from cloud...', 'Deserializing game data...', 'Game loaded!']);
  await dlg.show();
  await click('.uk-sl-row[data-name="Mine"]');
  await click('#sl-load');
  await click('[data-sl="confirm-yes"]');
  assert.equal(c.calls.filter((x) => x.startsWith('get')).at(-1), `get Mine ${ME}`, 'always by owner_id (web-deviations #2)');
  assert.equal(loaded.length, 2);
  // the quick load reads the local quick save only (Godot desktop's quick_load never asks the cloud)
  c.rows.push({ name: 'quicksave', owner: ME, metadata: createSaveMetadata(ST, PINNED, { type: 'quicksave' }), text: saveText(ST, PINNED) });
  dlg.hide();
  const gets = c.calls.filter((x) => x.startsWith('get')).length;
  assert.equal(await dlg.quickLoad(), false);
  assert.equal(c.calls.filter((x) => x.startsWith('get')).length, gets, 'no download for the quick load');
  assert.equal(notes.at(-1), 'No save named quicksave');
  assert.equal(loaded.length, 2);
});

test('load errors: "Cloud load failed: <err>", "Downloaded save data is empty", "Failed to deserialize cloud save data"', async () => {
  const c = memoryCloud([{ name: 'Empty', owner: THEM, metadata: mdOf('Empty'), text: '' }, { name: 'Junk', owner: THEM, metadata: mdOf('Junk'), text: 'not a save' }, { name: 'Gone', owner: THEM, metadata: mdOf('Gone'), text: GODOT_TEXT }]);
  const { dlg, loaded, notes } = mount(c.store);
  await dlg.show();
  const row = (n: string): SaveEntry => ({ name: n, metadata: {}, source: 'cloud', ownership: 'shared', owner_id: THEM });
  assert.equal(await dlg.load('Empty', undefined, row('Empty')), false);
  assert.equal(notes.at(-1), 'Load failed: Downloaded save data is empty');
  assert.equal(await dlg.load('Junk', undefined, row('Junk')), false);
  assert.equal(notes.at(-1), 'Load failed: Failed to deserialize cloud save data');
  c.fail.get = 'HTTP request failed (Failed to fetch)';
  assert.equal(await dlg.load('Gone', undefined, row('Gone')), false);
  assert.equal(notes.at(-1), 'Load failed: Cloud load failed: HTTP request failed (Failed to fetch)');
  assert.equal(loaded.length, 0);
});

test('delete: the local copy and my cloud copy; a cloud-only own row from the cloud; a local-only save never calls the server; a failed delete says so', async () => {
  const c = memoryCloud([{ name: 'Both', owner: ME, metadata: mdOf('Both'), text: GODOT_TEXT }, { name: 'Cloud only', owner: ME, metadata: mdOf('Cloud only'), text: GODOT_TEXT }]);
  const { dlg, store, notes, $, click } = mount(c.store);
  await store.put({ name: 'Both', metadata: mdOf('Both'), text: saveText(ST, PINNED) });
  await store.put({ name: 'Local only', metadata: mdOf('Local only'), text: saveText(ST, PINNED) });
  await dlg.show();
  const del = async (n: string) => {
    await click(`.uk-sl-row[data-name="${n}"]`);
    await click('#sl-delete');
    assert.ok($('.uk-sl-confirm').textContent!.includes(`Are you sure you want to delete the save file '${n}'?`));
    await click('[data-sl="confirm-yes"]');
  };
  await del('Both');
  assert.equal(await store.get('Both'), null);
  assert.equal(c.rows.some((r) => r.name === 'Both'), false);
  await del('Cloud only');
  assert.equal(c.rows.length, 0);
  await del('Local only');
  assert.deepEqual(c.calls.filter((x) => x.startsWith('remove')), ['remove Both', 'remove Cloud only'], 'no blind delete for a local-only save');
  assert.equal(dlg.el.querySelectorAll('.uk-sl-row').length, 0, 'the list is refreshed');
  // a failed cloud delete
  c.rows.push({ name: 'Stuck', owner: ME, metadata: mdOf('Stuck'), text: GODOT_TEXT });
  await dlg.refresh();
  c.fail.remove = 'Save not found';
  await del('Stuck');
  assert.equal(notes.at(-1), 'Cloud delete failed: Save not found');
});

test('delete: another player\'s older save of the same name never hides my own cloud copy (cloud-only row and local quicksave)', async () => {
  // the relay lists every player's saves newest first: my copy, then theirs of the same name
  const c = memoryCloud([
    { name: 'quicksave', owner: ME, metadata: createSaveMetadata(ST, PINNED + 20, { type: 'quicksave' }), text: GODOT_TEXT },
    { name: 'quicksave', owner: THEM, metadata: createSaveMetadata(ST, PINNED + 10, { type: 'quicksave' }), text: GODOT_TEXT },
    { name: 'Shared name', owner: ME, metadata: mdOf('Shared name', PINNED + 40), text: GODOT_TEXT },
    { name: 'Shared name', owner: THEM, metadata: mdOf('Shared name', PINNED + 30), text: GODOT_TEXT },
  ]);
  const { dlg, store, notes, $, click } = mount(c.store);
  await store.put({ name: 'quicksave', metadata: createSaveMetadata(ST, PINNED + 20, { type: 'quicksave' }), text: saveText(ST, PINNED) });
  await dlg.show();
  // my cloud-only row (the shared row of the same name comes after it)
  await click('.uk-sl-row[data-name="Shared name"][data-ownership="own"]');
  assert.ok(!$('#sl-delete').hasAttribute('disabled'));
  await click('#sl-delete');
  await click('[data-sl="confirm-yes"]');
  assert.ok(c.calls.includes('remove Shared name'), 'my cloud copy is removed');
  assert.deepEqual(c.rows.filter((r) => r.name === 'Shared name').map((r) => r.owner), [THEM], 'theirs stays');
  // my local quick save: its cloud copy goes too (no "[Cloud] quicksave" left behind)
  await click('.uk-sl-row[data-name="quicksave"][data-source="local"]');
  await click('#sl-delete');
  await click('[data-sl="confirm-yes"]');
  assert.ok(c.calls.includes('remove quicksave'));
  assert.deepEqual(c.rows.map((r) => `${r.owner}:${r.name}`), [`${THEM}:quicksave`, `${THEM}:Shared name`]);
  assert.equal(dlg.el.querySelectorAll('.uk-sl-row[data-ownership="own"]').length, 0, 'none of mine left');
  assert.ok(!notes.some((n) => /delete failed/.test(n)));
});

test('delete while the upload is still in flight: the cloud copy is removed after it lands (no "[Cloud]" comeback); a failed upload\'s 404 is silent', async () => {
  const c = memoryCloud();
  const { dlg, store, notes, $, click, rows } = mount(c.store);
  await dlg.show();
  const release = c.holdPut();
  $('#sl-name').value = 'Racey';
  await click('#sl-save');
  assert.ok(await store.get('Racey'));
  await click('.uk-sl-row[data-name="Racey"]');
  await click('#sl-delete');
  await click('[data-sl="confirm-yes"]');
  release();
  await dlg.cloudIdle();
  await flush();
  await dlg.refresh();
  assert.deepEqual(c.calls.filter((x) => x.startsWith('put') || x.startsWith('remove')), ['put Racey', 'remove Racey'], 'the DELETE follows the PUT');
  assert.deepEqual(c.rows, []);
  assert.deepEqual(rows(), []);
  assert.ok(!notes.some((n) => /delete failed/.test(n)));
  // the upload fails: the DELETE answers 404 (nothing to remove), which is not an error to show
  const release2 = c.holdPut();
  c.fail.put = 'HTTP request failed (Failed to fetch)';
  $('#sl-name').value = 'Racey 2';
  await click('#sl-save');
  await click('.uk-sl-row[data-name="Racey 2"]');
  await click('#sl-delete');
  await click('[data-sl="confirm-yes"]');
  release2();
  await dlg.cloudIdle();
  await flush();
  assert.ok(c.calls.includes('remove Racey 2'));
  assert.ok(!notes.some((n) => /delete failed/.test(n)), 'the 404 of a copy that never landed is not reported');
});

test('Refresh goes off at once when pressed (before the local list is read), back on when the cloud list is in', async () => {
  const c = memoryCloud([{ name: 'Theirs', owner: THEM, metadata: mdOf('Theirs', PINNED + 30), text: GODOT_TEXT }]);
  const { dlg, $, click, rows } = mount(c.store);
  await dlg.show();
  assert.ok(!$('#sl-refresh').hasAttribute('disabled'));
  const release = c.hold();
  click('#sl-refresh');
  assert.ok($('#sl-refresh').hasAttribute('disabled'), 'off in the same tick as the press: no window where it looks ready over the old list');
  await flush();
  assert.ok($('#sl-refresh').hasAttribute('disabled'), 'still off while the cloud list loads');
  release();
  await dlg.cloudIdle();
  for (let i = 0; i < 20 && $('#sl-refresh').hasAttribute('disabled'); i++) await flush();
  assert.ok(!$('#sl-refresh').hasAttribute('disabled'));
  assert.deepEqual(rows(), ['[Shared] Theirs - <ts>']);
});

test('the cloud list fails: the local saves stay usable, Godot\'s toast, Refresh back on', async () => {
  const c = memoryCloud();
  c.fail.list = 'HTTP request failed (Failed to fetch)';
  const { dlg, store, notes, logs, $, rows } = mount(c.store);
  await store.put({ name: 'Local', metadata: mdOf('Local'), text: saveText(ST, PINNED) });
  await dlg.show();
  assert.deepEqual(rows(), ['Local - <ts>']);
  assert.equal(notes.at(-1), CLOUD_LIST_FAILED_TEXT);
  assert.equal(CLOUD_LIST_FAILED_TEXT, "Couldn't reach the save server — showing local saves only");
  assert.ok(logs.some((l) => l.includes('Cloud list failed: HTTP request failed (Failed to fetch)')));
  assert.ok(!$('#sl-refresh').hasAttribute('disabled'));
});

test('a failed upload: the local save stands; the notice says it is on this device only and why (quietly for an autosave)', async () => {
  const c = memoryCloud();
  c.fail.put = 'HTTP request failed (Failed to fetch)';
  const quiet: boolean[] = [];
  const d2notes: string[] = [];
  const { dlg, store, notes, $, click } = mount(c.store);
  const d2 = mount(c.store, { notify: (t, _tone, o) => { quiet.push(!!o?.quiet); d2notes.push(t); } });
  await dlg.show();
  $('#sl-name').value = 'Offline';
  await click('#sl-save');
  await dlg.cloudIdle();
  assert.ok(await store.get('Offline'), 'the local save is written');
  assert.deepEqual(notes.filter((n) => n.startsWith('Saved')), ['Saved: Offline', cloudUploadFailedText('Saved: Offline', 'HTTP request failed (Failed to fetch)')]);
  assert.equal(notes.at(-1), 'Saved: Offline — on this device only (cloud save failed: HTTP request failed (Failed to fetch))');
  assert.ok(dlg.el.querySelector('.uk-sl-row[data-name="Offline"]'), 'and listed');
  await d2.dlg.phaseAutosave(ST);
  await d2.dlg.cloudIdle();
  assert.deepEqual(d2notes, ['Game autosaved', 'Game autosaved — on this device only (cloud save failed: HTTP request failed (Failed to fetch))']);
  assert.deepEqual(quiet, [true, true]);
});

test('no cloud (hooks.cloud absent or null): the dialog is the local one (no prefixes, no server calls, the old Refresh title)', async () => {
  const { dlg, store, $, rows } = mount(null);
  await store.put({ name: 'Local', metadata: mdOf('Local'), text: saveText(ST, PINNED) });
  await dlg.show();
  assert.deepEqual(rows(), ['Local - <ts>']);
  assert.equal($('#sl-refresh').getAttribute('title'), 'Reload the list of saved games');
  await dlg.quickSave();
  await dlg.cloudIdle();
});
