// Cloud saves (core/cloud-saves.ts): CloudStorage's save calls against a fake relay (fetch mocked): the URLs and
// headers, the PUT body (game_data compressed as StateSerializer at 50 KB+), the list rows, the owner_id GET, the
// retry rule (3 retries after 1.5 / 3 / 4.5 s on a network failure or 502/503/504, none on a 4xx), the error texts,
// the 2 MB limit and the one-at-a-time queue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { computeStateHash, loadSave, serializeGameState } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { CloudSaves, MAX_SAVE_BODY_BYTES } from '../src/core/cloud-saves.ts';
import type { SaveFetchFn } from '../src/core/cloud-saves.ts';

const PID = 'player-1234-abcd';
const BASE = 'http://relay.test:9080';

interface Call { method: string; url: string; headers: { [k: string]: string }; body?: string }

/** A fake relay: `answer` decides each response (status + body text), or throws for a network failure. */
function fake(answer: (c: Call, n: number) => { status: number; body: string } | Error) {
  const calls: Call[] = [];
  const sleeps: number[] = [];
  const fetchFn: SaveFetchFn = async (url, init) => {
    const c: Call = { method: init.method, url, headers: init.headers, ...(init.body !== undefined ? { body: init.body } : {}) };
    calls.push(c);
    const a = answer(c, calls.length);
    if (a instanceof Error) throw a;
    return { ok: a.status >= 200 && a.status < 300, status: a.status, text: async () => a.body };
  };
  const cs = new CloudSaves(BASE, async () => PID, fetchFn, { sleep: async (ms) => void sleeps.push(ms) });
  return { cs, calls, sleeps };
}
const json = (status: number, body: unknown) => ({ status, body: JSON.stringify(body) });
const md = { version: '1.0.0', created_at: 1798000000.25, game_state: { game_id: 'g1', player2_type: 'AI' }, save_info: { save_type: 'manual', description: 'Mine', tags: [] } };

test('list: GET /api/saves with X-Player-ID; rows with source cloud, ownership (default own), owner_id; a metadata string is parsed', async () => {
  const { cs, calls } = fake(() => json(200, { saves: [
    { save_name: 'Mine', metadata: md, created_at: 1, updated_at: 2, ownership: 'own', owner_id: PID },
    { save_name: 'Theirs', metadata: JSON.stringify(md), ownership: 'shared', owner_id: 'other-player-99' },
    { save_name: 'Old', metadata: 'not json' },
  ] }));
  const rows = await cs.list();
  assert.deepEqual(calls.map((c) => [c.method, c.url, c.headers['X-Player-ID'], c.headers['Content-Type']]), [['GET', `${BASE}/api/saves`, PID, 'application/json']]);
  assert.deepEqual(rows.map((r) => [r.name, r.source, r.ownership, r.owner_id]), [['Mine', 'cloud', 'own', PID], ['Theirs', 'cloud', 'shared', 'other-player-99'], ['Old', 'cloud', 'own', '']]);
  assert.deepEqual(rows[1].metadata, md);
  assert.deepEqual(rows[2].metadata, {});
});

test('get: /api/saves/<encoded name>?owner_id=<id>; metadata + game_data text', async () => {
  const { cs, calls } = fake(() => json(200, { save_name: 'R1 - A vs B / Command', metadata: md, game_data: '{"meta":{}}', owner_id: 'other-player-99' }));
  const got = await cs.get('R1 - A vs B / Command', 'other-player-99');
  assert.equal(calls[0].url, `${BASE}/api/saves/R1%20-%20A%20vs%20B%20%2F%20Command?owner_id=other-player-99`);
  assert.deepEqual(got, { metadata: md, text: '{"meta":{}}' });
  const none = await fake(() => json(200, { metadata: '{"version":"1"}' })).cs.get('x', PID);
  assert.deepEqual(none, { metadata: { version: '1' }, text: '' }, 'no game_data: empty text (the dialog says "Downloaded save data is empty")');
});

test('put: PUT {metadata, game_data}; a 50 KB+ save goes up gzip + base64 (StateSerializer SAVE-17), which the engine (Godot\'s reader) loads back', async () => {
  const { cs, calls } = fake(() => json(200, { save_name: 'x', updated_at: 5 }));
  const small = '{\n\t"meta": {\n\t\t"phase": 6\n\t}\n}';
  await cs.put('small one', md as never, small);
  assert.equal(calls[0].method, 'PUT');
  assert.equal(calls[0].url, `${BASE}/api/saves/small%20one`);
  assert.deepEqual(JSON.parse(calls[0].body!), { metadata: md, game_data: small }, 'under 50 KB: the plain text');
  // a real save over the threshold: Godot's cus11e_c5_active, as the web's local save text (uncompressed)
  const godot = loadSave(readFileSync(fileURLToPath(new URL('../../../../40k/tests/saves/cus11e_c5_active.w40ksave', import.meta.url)), 'utf8'), { codec: nodeGzipCodec });
  assert.ok(godot.ok);
  const big = serializeGameState(godot.state as never, { timestamp: 1798000000, compression: false });
  assert.ok(big.length > 50 * 1024, `${big.length} chars`);
  await cs.put('big one', md as never, big);
  const sent = JSON.parse(calls[1].body!) as { game_data: string };
  assert.match(sent.game_data, /^[A-Za-z0-9+/]+=*$/);
  assert.ok(sent.game_data.length < big.length / 4, `compressed ${big.length} -> ${sent.game_data.length}`);
  const back = loadSave(sent.game_data, { codec: nodeGzipCodec });
  assert.ok(back.ok, 'the engine (StateSerializer.deserialize_game_state port) reads it');
  assert.equal(computeStateHash(back.state as never), computeStateHash(godot.state as never), 'to the same state');
  assert.equal(Buffer.from(sent.game_data, 'base64').subarray(0, 2).toString('hex'), '1f8b', 'a gzip stream (Godot COMPRESSION_GZIP)');
  // already compressed (a Godot save downloaded): sent as it is
  await cs.put('again', md as never, sent.game_data);
  assert.equal(JSON.parse(calls[2].body!).game_data, sent.game_data);
});

test('put: over the relay\'s 2 MB body limit it is refused before any request', async () => {
  const { cs, calls } = fake(() => json(200, {}));
  // incompressible-ish text already in base64 form (sent as it is)
  let s = '';
  let x = 12345;
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  while (s.length < MAX_SAVE_BODY_BYTES + 100) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    s += abc[x % 64];
  }
  s = s.slice(0, s.length - (s.length % 4));
  await assert.rejects(cs.put('huge', md as never, s), /save too large for the save server \(2\.0 MB; the limit is 2 MB\)/);
  assert.equal(calls.length, 0);
});

test('remove: DELETE /api/saves/<name>; another player\'s save answers 404 "Save not found" (the server\'s error text)', async () => {
  const { cs, calls } = fake((c) => (c.url.endsWith('/mine') ? json(200, { deleted: true }) : json(404, { error: 'Save not found' })));
  await cs.remove('mine');
  await assert.rejects(cs.remove('theirs'), /^Error: Save not found$/);
  assert.deepEqual(calls.map((c) => `${c.method} ${c.url}`), [`DELETE ${BASE}/api/saves/mine`, `DELETE ${BASE}/api/saves/theirs`]);
});

test('retries: a network failure / 502 / 503 / 504 is retried 3 times after 1.5, 3, 4.5 s; then "HTTP request failed (...)" / "Server returned 503"', async () => {
  const down = fake(() => new TypeError('Failed to fetch'));
  await assert.rejects(down.cs.list(), /^Error: HTTP request failed \(Failed to fetch\)$/);
  assert.equal(down.calls.length, 4);
  assert.deepEqual(down.sleeps, [1500, 3000, 4500]);
  const waking = fake((_c, n) => (n < 3 ? json(503, { error: 'waking' }) : json(200, { saves: [] })));
  assert.deepEqual(await waking.cs.list(), []);
  assert.deepEqual(waking.sleeps, [1500, 3000]);
  const gw = fake(() => ({ status: 502, body: '<html>Bad Gateway</html>' }));
  await assert.rejects(gw.cs.list(), /^Error: Server returned 502$/);
  assert.equal(gw.calls.length, 4);
  const notFound = fake(() => ({ status: 404, body: '' }));
  await assert.rejects(notFound.cs.remove('x'), (e: Error & { status?: number }) => e.message === 'Server returned 404' && e.status === 404);
  assert.equal(notFound.calls.length, 1, 'a 4xx is not retried');
  assert.deepEqual(notFound.sleeps, []);
});

test('a 200 that is not JSON (a static host with no relay: index.html) is an error, not an empty list', async () => {
  const { cs } = fake(() => ({ status: 200, body: '<!doctype html><html></html>' }));
  await assert.rejects(cs.list(), /Server returned 200 without a JSON answer \(no save server at http:\/\/relay\.test:9080\)/);
});

test('one request at a time, in order (CloudStorage.request_queue): the upload is answered before the list that follows it', async () => {
  const order: string[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  const fetchFn: SaveFetchFn = async (url, init) => {
    order.push(`start ${init.method} ${new URL(url).pathname}`);
    if (init.method === 'PUT') await gate;
    order.push(`end ${init.method}`);
    return { ok: true, status: 200, text: async () => JSON.stringify(init.method === 'PUT' ? { save_name: 'a' } : { saves: [] }) };
  };
  const cs = new CloudSaves(BASE, async () => PID, fetchFn);
  const up = cs.put('a', md as never, '{}');
  const ls = cs.list();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(order, ['start PUT /api/saves/a'], 'the list waits for the upload');
  release();
  await Promise.all([up, ls]);
  assert.deepEqual(order, ['start PUT /api/saves/a', 'end PUT', 'start GET /api/saves', 'end GET']);
  // a failed request does not stop the queue
  const f2 = fake((c) => (c.method === 'PUT' ? json(400, { error: 'Missing metadata or game_data in request body' }) : json(200, { saves: [] })));
  await assert.rejects(f2.cs.put('b', md as never, '{}'), /Missing metadata or game_data in request body/);
  assert.deepEqual(await f2.cs.list(), []);
});
