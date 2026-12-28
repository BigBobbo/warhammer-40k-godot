// Cloud armies in the new-game pickers (core/cloud-armies.ts): Godot's MainMenu labels and merge rules,
// and the relay client (player id, list, download, cache).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CloudArmies, PLAYER_ID_KEY, addCloudArmies, cloudArmyLabel, cloudArmyNames, cloudBaseUrl, formatArmyName, formatDateDisplay } from '../src/core/cloud-armies.ts';
import type { ArmyOption, FetchFn, Kv } from '../src/core/cloud-armies.ts';

test('labels: MainMenu._format_army_name / _format_date_display / "(Cloud)"', () => {
  assert.equal(formatArmyName('adeptus_custodes'), 'Adeptus Custodes');
  assert.equal(formatArmyName('WPO5_E2E_Orks'), 'WPO5 E2E Orks');
  assert.equal(formatArmyName('my__list_'), 'My List');
  assert.equal(formatDateDisplay('2025-03-07'), 'Mar 7, 2025');
  assert.equal(formatDateDisplay(''), '');
  assert.equal(formatDateDisplay('2025-13-01'), '2025-13-01');
  assert.equal(formatDateDisplay('yesterday'), 'yesterday');
  assert.equal(cloudArmyLabel('WPO5_E2E_Orks'), 'WPO5 E2E Orks (Cloud)');
  assert.equal(cloudArmyLabel('orks', '2026-12-23'), 'Orks (Cloud) (Dec 23, 2026)');
});

test('relay base: ws → http, wss → https, path dropped', () => {
  assert.equal(cloudBaseUrl('ws://127.0.0.1:9080'), 'http://127.0.0.1:9080');
  assert.equal(cloudBaseUrl('wss://example.org/relay'), 'https://example.org');
  assert.equal(cloudBaseUrl('http://localhost:3000/'), 'http://localhost:3000');
});

test('list answer: {army_name} entries and strings; anything else ignored', () => {
  assert.deepEqual(cloudArmyNames({ armies: [{ army_name: 'a' }, 'b', { army_name: '' }, 7, null] }), ['a', 'b']);
  assert.deepEqual(cloudArmyNames({}), []);
  assert.deepEqual(cloudArmyNames(null), []);
});

test('merge: _on_cloud_armies_loaded adds names not already offered, never tutorial_*, in server order', () => {
  const opts: ArmyOption[] = [{ id: 'orks', name: 'orks', source: 'local' }];
  const added = addCloudArmies(opts, ['orks', 'tutorial_basics', 'B_list', 'a_list']);
  assert.deepEqual(added.map((o) => [o.id, o.name, o.source]), [['B_list', 'B List (Cloud)', 'cloud'], ['a_list', 'A List (Cloud)', 'cloud']]);
  assert.equal(opts.length, 3);
  assert.deepEqual(addCloudArmies(opts, ['a_list', 'B_list']), [], 'a refresh does not add an army twice');
});

function memKv(init: { [k: string]: string } = {}): Kv & { data: { [k: string]: string } } {
  const data = { ...init };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => void (data[k] = v) };
}

// relay-server.js handleArmies: the GETs are shared across players (the id is sent, as Godot's CloudStorage does).
function fakeRelay(armies: { [name: string]: unknown }, gamePlayerId: string | null) {
  const calls: string[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    calls.push(`${init?.method ?? 'GET'} ${url} ${init?.headers?.['X-Player-ID'] ?? ''}`.trim());
    const path = new URL(url).pathname;
    const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
    const err = (status: number, error: string) => ({ ok: false, status, json: async () => ({ error }) });
    if (path === '/api/game-player-id') return gamePlayerId ? ok({ player_id: gamePlayerId }) : err(404, 'Game player ID file not found');
    const mine = armies;
    if (path === '/api/armies') return ok({ armies: Object.keys(mine).map((n) => ({ army_name: n })) });
    const name = decodeURIComponent(path.slice('/api/armies/'.length));
    return name in mine ? ok({ army_name: name, army_data: mine[name] }) : err(404, 'Army not found');
  };
  return { calls, fetchFn };
}

test("client: the builder's stored player id; list; download (string or object army_data); cache", async () => {
  const kv = memKv({ [PLAYER_ID_KEY]: 'builder-player-0001' });
  const relay = fakeRelay({ WPO5_E2E_Orks: '{"units":{}}', obj_list: { units: { u: 1 } } }, 'desktop-player-0002');
  const c = new CloudArmies('http://relay:1', kv, relay.fetchFn);
  assert.equal(await c.playerId(), 'builder-player-0001');
  assert.deepEqual(await c.list(), ['WPO5_E2E_Orks', 'obj_list']);
  assert.equal(await c.armyText('WPO5_E2E_Orks'), '{"units":{}}');
  assert.equal(await c.armyText('obj_list'), '{"units":{"u":1}}');
  await c.armyText('WPO5_E2E_Orks');
  assert.equal(relay.calls.filter((x) => x.includes('/api/armies/WPO5_E2E_Orks')).length, 1, 'cached after the first download');
  assert.ok(!relay.calls.some((x) => x.includes('game-player-id')), 'a stored id is used as is');
  assert.ok(relay.calls.filter((x) => x.includes('/api/armies')).every((x) => x.endsWith('builder-player-0001')), 'every request carries X-Player-ID');
  await assert.rejects(c.armyText('missing'), /Army not found/);
});

test("client: no stored id → the desktop game's id (relay /api/game-player-id), stored; else a new one", async () => {
  const kv = memKv();
  const c = new CloudArmies('http://relay:1', kv, fakeRelay({}, 'desktop-player-0002').fetchFn);
  assert.equal(await c.playerId(), 'desktop-player-0002');
  assert.equal(kv.data[PLAYER_ID_KEY], 'desktop-player-0002');
  const kv2 = memKv({ [PLAYER_ID_KEY]: 'short' });
  const c2 = new CloudArmies('http://relay:1', kv2, fakeRelay({}, null).fetchFn, () => 'made-up-player-0003');
  assert.equal(await c2.playerId(), 'made-up-player-0003');
  assert.equal(kv2.data[PLAYER_ID_KEY], 'made-up-player-0003');
});

test('client: the relay\'s 200 {player_id: null} (no desktop id; PR #1058) also means a new id', async () => {
  const kv = memKv();
  const calls: string[] = [];
  const fetchFn = async (url: string) => { calls.push(url); return { ok: true, status: 200, json: async () => ({ player_id: null, reason: 'No game player ID found' }) }; };
  const c = new CloudArmies('http://relay:1', kv, fetchFn, () => 'made-up-player-0004');
  assert.equal(await c.playerId(), 'made-up-player-0004');
  assert.equal(kv.data[PLAYER_ID_KEY], 'made-up-player-0004');
  assert.deepEqual(calls, ['http://relay:1/api/game-player-id']);
});
