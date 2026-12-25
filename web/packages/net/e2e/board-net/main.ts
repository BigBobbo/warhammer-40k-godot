// One seat of an online game: @w40k/board's BoardUI over a NetBoardSession
// (the room's state through @w40k/net's WsClientLink). ?ws=URL&room=ID&seat=N&token=T
import { engineDataFromJson, stampTokenLoadouts } from '@w40k/engine/engine-context';
import { unitMoveActions } from '@w40k/board';
import { BoardUI } from '@w40k/board/interact';
import { WsClientLink } from '@w40k/net/ws-client';
import { NetBoardSession } from '@w40k/board/net-session';

const DATA_URLS: { [file: string]: URL } = {
  'leaders-pairings.json': new URL('../../../engine/src/data/generated/leaders-pairings.json', import.meta.url),
  'terrain-layouts.json': new URL('../../../engine/src/data/generated/terrain-layouts.json', import.meta.url),
  'zones-deployment.json': new URL('../../../engine/src/data/generated/zones-deployment.json', import.meta.url),
  'stratagems-faction.json': new URL('../../../engine/src/data/generated/stratagems-faction.json', import.meta.url),
  'stratagems-core.json': new URL('../../../engine/src/data/generated/stratagems-core.json', import.meta.url),
  'abilities-tables.json': new URL('../../../engine/src/data/generated/abilities-tables.json', import.meta.url),
  'missions-cards.json': new URL('../../../engine/src/data/generated/missions-cards.json', import.meta.url),
  'loadout-index.json': new URL('../../../engine/src/data/generated/loadout-index.json', import.meta.url),
  'loadout-legacy-weapons.json': new URL('../../../engine/src/data/generated/loadout-legacy-weapons.json', import.meta.url),
};

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const q = new URLSearchParams(location.search);
const seat = Number(q.get('seat') ?? '1');
const entries = await Promise.all(Object.entries(DATA_URLS).map(async ([f, u]) => [f, await (await fetch(u)).json()] as const));
const tables = engineDataFromJson(Object.fromEntries(entries) as never);

const link = new WsClientLink(String(q.get('ws')), {
  room: String(q.get('room')),
  player: seat,
  token: String(q.get('token')),
  // Godot's token loadout stamping: the same peer-local write the room makes before each action
  localEffect: (s) => void stampTokenLoadouts(s as never, tables.loadout),
  onMessage: (msg) => {
    session?.received(msg as never);
    // the room refused what a drop sent: show it as the board's (red) move result
    if (msg.t === 'rejected' && ui?.last) ui.last = { ...ui.last, dispatched: false, verdict: { valid: false, reason: `room: ${msg.reason}`, failedAt: -1 } };
    refresh();
  },
});

let session: NetBoardSession | null = null;
let ui: BoardUI | null = null;

function netPanel(): void {
  const c = link.client;
  const el = $('net');
  el.dataset.connected = String(link.connected);
  el.dataset.seq = String(c.seq);
  el.dataset.rejections = String(c.rejections.length);
  el.dataset.opponent = String(c.presence.get(seat === 1 ? 2 : 1) ?? 'unknown');
  const other = seat === 1 ? 2 : 1;
  el.innerHTML = `<b class="seat${seat}">Player ${seat}</b> — ${link.connected ? 'online' : '<b>offline</b>'} · result <code>#${c.seq}</code> · state hash <code>${session?.hash ?? '-'}</code><br>`
    + `Player ${other}: ${c.presence.get(other) === false ? '<b>disconnected</b>' : c.presence.get(other) ? 'online' : '?'} · active player P${c.state?.meta?.active_player ?? '?'}`
    + (c.rejections.length ? `<br>last refusal: ${c.rejections.at(-1)!.actionType}: ${c.rejections.at(-1)!.reason}` : '')
    + (c.desyncs.length ? `<br><b>desyncs: ${c.desyncs.length}</b>` : '');
}

function refresh(): void {
  if (session !== null && ui !== null) ui.render();
  netPanel();
}

await link.connect();
// @w40k/board's NetBoardSession, as the game app runs it: the room's state through the client; validate / trial run
// the engine locally on a scratch copy (previews), every action goes to the room, which rolls the dice. Two humans.
session = new NetBoardSession(link.client as never, tables as never, seat);
ui = new BoardUI({ board: $('board'), panel: $('panel'), session, caption: () => `online · P${seat}` });
refresh();
(window as unknown as { __net: unknown }).__net = { link, session, ui, unitMoveActions, seat };
document.body.dataset.ready = '1';
