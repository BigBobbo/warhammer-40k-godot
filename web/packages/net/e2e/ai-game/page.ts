// One seat of an online game, played by AI4's AiDriver in the browser (seat.ts:
// a lockstep replica + the driver), connected to the room by @w40k/net's
// WsClientLink; the board shows the client's authoritative copy of the room's
// state. Reloading the page rejoins by token (a snapshot). While the room host
// is down the page keeps reconnecting (catch-up from its last seq).
//   ?ws=URL&room=ID&seat=N&token=T&aiSeed=S&inActionSeed=R
import { engineDataFromJson, stampTokenLoadouts } from '@w40k/engine/engine-context';
import { computeStateHash } from '@w40k/engine/state';
import { aiDataFrom } from '@w40k/ai';
import { renderBoardSvg } from '@w40k/board';
import { WsClientLink } from '../../src/ws-client.ts';
import { AiSeat } from './seat.ts';

const DATA = ['leaders-pairings', 'terrain-layouts', 'zones-deployment', 'stratagems-faction', 'stratagems-core', 'abilities-tables', 'missions-cards', 'loadout-index', 'loadout-legacy-weapons'];
const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const q = new URLSearchParams(location.search);
const seat = Number(q.get('seat') ?? '1');
const files = await Promise.all(DATA.map(async (f) => [`${f}.json`, await (await fetch(new URL(`../../../engine/src/data/generated/${f}.json`, import.meta.url))).json()] as const));
const tables = engineDataFromJson(Object.fromEntries(files) as never);
const aiData = aiDataFrom(await (await fetch(new URL('../../../ai/src/data/generated/ai-data.json', import.meta.url))).json());
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
const localEffect = (s: any): void => void stampTokenLoadouts(s, tables.loadout);
const lines: string[] = [];
const log = (s: string): void => {
  lines.push(s);
  if (lines.length > 60) lines.shift();
};

let ai: AiSeat | null = null;
let dirty = true;
const link: WsClientLink = new WsClientLink(String(q.get('ws')), {
  room: String(q.get('room')),
  player: seat,
  token: String(q.get('token')),
  localEffect,
  onMessage: (m) => {
    ai?.onMessage(m);
    if (m.t === 'snapshot' || m.t === 'catch_up') log(`${m.t} at #${link.client.seq}`);
    if (m.t === 'game_over') log(`game over: ${m.winner}`);
    dirty = true;
  },
  onClose: (ev) => {
    log(`socket closed ${ev.code} ${ev.reason}`);
    dirty = true;
  },
});

function render(): void {
  if (!dirty) return;
  dirty = false;
  const c = link.client;
  const st = c.state;
  if (st !== null) $('board').innerHTML = renderBoardSvg(st as never, { caption: `online · AI P${seat}` });
  const ended = st?.meta?.game_ended === true;
  const el = $('net');
  el.dataset.connected = String(link.connected);
  el.dataset.seq = String(c.seq);
  el.dataset.hash = st === null ? '' : String(computeStateHash(st as never));
  el.dataset.desyncs = String(c.desyncs.length);
  el.dataset.ended = String(ended);
  el.dataset.resyncs = String(ai?.replica.resyncs ?? 0);
  const other = seat === 1 ? 2 : 1;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
  const p = (n: number): Record<string, any> => st?.players?.[String(n)] ?? {};
  el.innerHTML = `<b class="seat${seat}">Player ${seat}</b> (AI, in this browser) — ${link.connected ? 'online' : '<b>offline, reconnecting…</b>'}<br>`
    + `result <code>#${c.seq}</code> · state hash <code>${el.dataset.hash}</code> · desyncs <code>${c.desyncs.length}</code><br>`
    + `Round ${st?.meta?.battle_round ?? '?'} · phase ${st?.meta?.phase ?? '?'} · active P${st?.meta?.active_player ?? '?'} · Player ${other}: ${c.presence.get(other) === false ? 'disconnected' : 'online'}`
    + `<table><tr><td></td><td class="seat1">P1</td><td class="seat2">P2</td></tr><tr><td>VP</td><td>${p(1).vp ?? 0}</td><td>${p(2).vp ?? 0}</td></tr><tr><td>CP</td><td>${p(1).cp ?? 0}</td><td>${p(2).cp ?? 0}</td></tr></table>`
    + (ended ? `<h2>Game over — winner: Player ${st?.meta?.winner}</h2>` : '')
    + `<small>replica: ${ai?.replica.replayed ?? 0} replayed, ${ai?.replica.confirmed ?? 0} own confirmed, ${ai?.replica.resyncs ?? 0} resyncs · AI steps ${ai?.steps ?? 0}</small>`;
  $('log').textContent = lines.join('\n');
}
setInterval(render, 250);

let connecting = false;
async function ensureConnected(): Promise<void> {
  if (link.connected || connecting) return;
  connecting = true;
  try {
    await link.connect();
  } catch {
    /* host down: retry */
  } finally {
    connecting = false;
  }
}
await link.connect();
const humanSeats = (q.get('human') ?? '').split(',').filter((x) => x !== '').map(Number);
ai = new AiSeat({ seat, client: link.client, tables, aiData, aiSeed: Number(q.get('aiSeed') ?? 1), inActionSeed: Number(q.get('inActionSeed') ?? 777), humanSeats, started: q.get('started') === '1', localEffect, log: (s) => { if (s.includes('executing') || s.includes('threw')) log(s.slice(0, 160)); } });
setInterval(() => void ensureConnected(), 200);
(window as unknown as { __seat: unknown }).__seat = { link, ai };
document.body.dataset.ready = '1';
void ai.run().then(() => {
  log('AI loop finished');
  dirty = true;
});
