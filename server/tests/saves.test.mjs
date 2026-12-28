// The relay's cloud saves (relay-server.js handleSaves), as the Godot game's CloudStorage and the web game's
// core/cloud-saves.ts use them: PUT / list / GET by owner / DELETE, ownership per X-Player-ID, the 401 / 400 / 404s.
// No server change: this pins the contract both clients rely on.
//
// Run: cd server && npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startRelay } from '../../web/tools/e2e/harness.mjs';

const A = 'player-aaaa-0001';
const B = 'player-bbbb-0002';
const meta = (desc, gameId = '') => ({ version: '1.0.0', created_at: 1798000000.5, game_state: { turn: 1, battle_round: 1, turn_number: 1, phase: 6, active_player: 1, game_id: gameId, player1_type: 'HUMAN', player2_type: 'AI', is_multiplayer: false }, save_info: { save_type: 'manual', description: desc, tags: [] }, preview: { players: {}, battle_round: 1 }, web_game: { mode: 'vs_ai', seed: 7 } });

test('cloud saves: PUT, list with ownership, GET by owner_id, DELETE own only; the errors', async () => {
  const relay = await startRelay({ external: false });
  const call = async (method, path, { id, body } = {}) => {
    const headers = { 'Content-Type': 'application/json' };
    if (id) headers['X-Player-ID'] = id;
    const r = await fetch(`${relay.base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  try {
    // writes need an id of 8+ characters; PUT needs both fields
    assert.equal((await call('PUT', '/api/saves/x', { body: { metadata: meta('x'), game_data: '{}' } })).status, 401);
    assert.equal((await call('PUT', '/api/saves/x', { id: 'short', body: { metadata: meta('x'), game_data: '{}' } })).status, 401);
    const bad = await call('PUT', '/api/saves/x', { id: A, body: { metadata: meta('x') } });
    assert.deepEqual([bad.status, bad.data.error], [400, 'Missing metadata or game_data in request body']);

    // a name with a slash and spaces travels encoded (one path segment)
    const name = 'R1 - Orks vs Custodes / Command';
    const put = await call('PUT', `/api/saves/${encodeURIComponent(name)}`, { id: A, body: { metadata: meta(name, 'g-1'), game_data: 'H4sIAAAA' } });
    assert.equal(put.status, 200);
    assert.equal(put.data.save_name, name);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal((await call('PUT', '/api/saves/quicksave', { id: B, body: { metadata: meta('quicksave'), game_data: '{"b":1}' } })).status, 200);

    // the list: every player's saves, newest first; 'own' only for the asking id; metadata comes back an object
    const listA = await call('GET', '/api/saves', { id: A });
    assert.deepEqual(listA.data.saves.map((s) => [s.save_name, s.ownership, s.owner_id]), [['quicksave', 'shared', B], [name, 'own', A]]);
    assert.deepEqual(listA.data.saves[1].metadata, meta(name, 'g-1'));
    const anon = await call('GET', '/api/saves');
    assert.deepEqual(anon.data.saves.map((s) => s.ownership), ['shared', 'shared'], 'reads work without an id; nothing is "own"');

    // GET: by owner_id the exact copy; without it the newest save of that name from ANY player
    assert.equal((await call('PUT', '/api/saves/quicksave', { id: A, body: { metadata: meta('quicksave'), game_data: '{"a":1}' } })).status, 200);
    const mine = await call('GET', `/api/saves/quicksave?owner_id=${encodeURIComponent(B)}`, { id: A });
    assert.deepEqual([mine.data.game_data, mine.data.owner_id], ['{"b":1}', B]);
    const newest = await call('GET', '/api/saves/quicksave', { id: B });
    assert.deepEqual([newest.data.game_data, newest.data.owner_id], ['{"a":1}', A], "Godot's own-row load (no owner_id) can return another player's newer save");
    const got = await call('GET', `/api/saves/${encodeURIComponent(name)}?owner_id=${A}`);
    assert.equal(got.data.game_data, 'H4sIAAAA');
    assert.equal((await call('GET', `/api/saves/nothing?owner_id=${A}`)).status, 404);

    // DELETE: only the asking player's copy; another player's answers 404
    const del404 = await call('DELETE', `/api/saves/${encodeURIComponent(name)}`, { id: B });
    assert.deepEqual([del404.status, del404.data.error], [404, 'Save not found']);
    const del = await call('DELETE', `/api/saves/${encodeURIComponent(name)}`, { id: A });
    assert.deepEqual([del.status, del.data], [200, { deleted: true }]);
    assert.deepEqual((await call('GET', '/api/saves', { id: A })).data.saves.map((s) => [s.save_name, s.owner_id]), [['quicksave', A], ['quicksave', B]]);

    // CORS: a relay on another origin answers the preflight
    const pre = await fetch(`${relay.base}/api/saves/x`, { method: 'OPTIONS' });
    assert.equal(pre.status, 204);
    assert.match(pre.headers.get('access-control-allow-headers') ?? '', /X-Player-ID/);
    assert.match(pre.headers.get('access-control-allow-methods') ?? '', /PUT/);
  } finally {
    relay.kill();
  }
});

// GET /api/game-player-id (the builder's and the web game's dev assist: the desktop game's player id on a Mac). With no
// desktop id it answers 200 {player_id: null}, not a 404: the web game asks on its first cloud save, and a 404 was a
// console error on every such page (e2e-calc-whatif "no page errors in the vs-AI game", PR #1058).
test('game-player-id: the desktop id when the file is there; 200 player_id null when it is not', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'w40k-gpid-'));
  const relay = await startRelay({ external: false, env: { HOME: home, USERPROFILE: home } });
  try {
    const none = await fetch(`${relay.base}/api/game-player-id`);
    assert.equal(none.status, 200);
    const d0 = await none.json();
    assert.equal(d0.player_id, null);
    const dir = path.join(home, 'Library', 'Application Support', 'Godot', 'app_userdata', '40k');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'player_id.txt'), 'desktop-player-0123456789\n');
    const some = await fetch(`${relay.base}/api/game-player-id`);
    assert.deepEqual([some.status, (await some.json()).player_id], [200, 'desktop-player-0123456789']);
    assert.equal((await fetch(`${relay.base}/api/game-player-id`, { method: 'POST' })).status, 405);
  } finally {
    relay.kill();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
