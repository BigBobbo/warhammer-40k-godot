// The guest seat of an online game when the guest's socket died without a close (a phone that slept or changed network):
// the player coming back gets the seat; a guest who is there keeps it ("Game is full").
//
// Run: cd server && npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { startRelay } from '../../web/tools/e2e/harness.mjs';

/** A client: `next(type)` waits for a frame of that type (or an error frame). */
async function client(base) {
  const ws = new WebSocket(base.replace(/^http/, 'ws'));
  const got = [];
  let wake = () => {};
  ws.on('message', (d) => { got.push(JSON.parse(String(d))); wake(); });
  await new Promise((ok, bad) => { ws.on('open', ok); ws.on('error', bad); });
  const next = async (type) => {
    const end = Date.now() + 5000;
    for (;;) {
      const i = got.findIndex((m) => m.type === type || m.type === 'error');
      if (i >= 0) return got.splice(i, 1)[0];
      if (Date.now() > end) throw new Error(`no ${type}`);
      await Promise.race([new Promise((r) => { wake = r; }), new Promise((r) => setTimeout(r, 200))]);
    }
  };
  return { ws, next, send: (m) => ws.send(JSON.stringify(m)) };
}

test('a silent guest socket gives its seat to the player who asks; a live one keeps it', async () => {
  const relay = await startRelay({ external: false, env: { RELAY_GUEST_PING_MS: '300' } });
  const open = [];
  const connect = async () => { const c = await client(relay.base); open.push(c); return c; };
  try {
    const host = await connect();
    host.send({ type: 'create' });
    const { code } = await host.next('created');
    const guest = await connect();
    guest.send({ type: 'join', code });
    assert.equal((await guest.next('joined')).code, code);
    await host.next('guest_joined');

    const other = await connect();
    other.send({ type: 'join', code });
    assert.equal((await other.next('joined')).message, 'Game is full', 'the guest answers the ping');

    guest.ws._socket.pause(); // (reads nothing more: no pong, no close)
    const back = await connect();
    back.send({ type: 'join', code });
    assert.equal((await back.next('joined')).type, 'joined');
    assert.equal((await host.next('opponent_disconnected')).type, 'opponent_disconnected');
    assert.equal((await host.next('guest_joined')).type, 'guest_joined');
    host.send({ type: 'relay', data: { hello: 1 } });
    assert.deepEqual((await back.next('relay')).data, { hello: 1 }, 'the seat works');
  } finally {
    for (const c of open) c.ws.terminate();
    relay.kill();
  }
});
