// The HUMAN seat of an online game: @w40k/board's BoardUI over its
// NetBoardSession (Z2) — the room's state through @w40k/net's WsClientLink,
// every button the player presses is sent to the room, the room's decisions
// for this seat show as prompts. The e2e clicks these buttons.
//   ?ws=URL&room=ID&seat=N&token=T
import { engineDataFromJson, stampTokenLoadouts } from '@w40k/engine/engine-context';
import { computeStateHash } from '@w40k/engine/state';
import { BoardUI } from '@w40k/board/interact';
import { NetBoardSession } from '@w40k/board/net-session';
import type { BoardMoveSpec } from '@w40k/board/interact';
import { disembarkPlacementRequest } from '@w40k/ui-kit/forms';
import { WsClientLink } from '../../src/ws-client.ts';

const DATA = ['leaders-pairings', 'terrain-layouts', 'zones-deployment', 'stratagems-faction', 'stratagems-core', 'abilities-tables', 'missions-cards', 'loadout-index', 'loadout-legacy-weapons'];
const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const q = new URLSearchParams(location.search);
const seat = Number(q.get('seat') ?? '2');
const files = await Promise.all(DATA.map(async (f) => [`${f}.json`, await (await fetch(new URL(`../../../engine/src/data/generated/${f}.json`, import.meta.url))).json()] as const));
const tables = engineDataFromJson(Object.fromEntries(files) as never);

let session: NetBoardSession | null = null;
let ui: BoardUI | null = null;
let dirty = true;
const link: WsClientLink = new WsClientLink(String(q.get('ws')), {
  room: String(q.get('room')),
  player: seat,
  token: String(q.get('token')),
  localEffect: (s) => void stampTokenLoadouts(s as never, tables.loadout),
  // as the game app's guest: an action lost around a reconnect is resent or reported, never silently dropped
  lostActions: 'resend',
  onMessage: (m) => {
    session?.received(m as never);
    dirty = true;
  },
  onClose: () => {
    dirty = true;
  },
});

function render(): void {
  if (!dirty || session === null || ui === null) return;
  dirty = false;
  ui.render();
  const c = link.client;
  const st = c.state;
  const el = $('net');
  el.dataset.connected = String(link.connected);
  el.dataset.seq = String(c.seq);
  el.dataset.hash = st === null ? '' : String(computeStateHash(st as never));
  el.dataset.desyncs = String(c.desyncs.length);
  el.dataset.ended = String(st?.meta?.game_ended === true);
  el.dataset.waiting = c.waitingOn === seat ? 'me' : 'other';
  el.dataset.pending = String(session.pending === true);
  el.dataset.rejections = String(c.rejections.length);
  const other = seat === 1 ? 2 : 1;
  el.innerHTML = `<b class="seat${seat}">Player ${seat}</b> (you, human) — ${link.connected ? 'online' : '<b>offline, reconnecting…</b>'} · result <code>#${c.seq}</code> · hash <code>${el.dataset.hash}</code> · desyncs <code>${c.desyncs.length}</code><br>`
    + `Round ${st?.meta?.battle_round ?? '?'} · phase ${st?.meta?.phase ?? '?'} · ${c.waitingOn === seat ? '<b>your move</b>' : `waiting for Player ${c.waitingOn}`} · Player ${other}: ${c.presence.get(other) === false ? 'disconnected' : 'online'}`
    + (st?.meta?.game_ended === true ? `<h2>Game over — winner: Player ${st?.meta?.winner}</h2>` : '')
    + (c.rejections.length ? `<br><small>last refusal: ${c.rejections.at(-1)!.actionType}: ${c.rejections.at(-1)!.reason}</small>` : '');
}
setInterval(render, 150);

let connecting = false;
setInterval(() => {
  if (link.connected || connecting) return;
  connecting = true;
  link.connect().catch(() => undefined).finally(() => { connecting = false; });
}, 200);

await link.connect();
// the other seat is the AI's (the room's humanSeats = [seat]): the session's context must know it, or the board misjudges
// the AI's turns (cf_g01 seq 206: no "Show Wound Roll ▶" for the defender of an AI fighter, the room waited on it)
session = new NetBoardSession(link.client as never, tables as never, seat, { isAi: (p) => p !== seat });
// The game app's disembark host, as its ui-kit prompt (prompt.ts disembarkPlacementRequest): DISEMBARK_UNIT (the board's
// "Click to Disembark") is sent, then the board places the unit model by model (beginMove 'disembark', DisembarkController)
// and this page's Confirm sends the spec's CONFIRM_DISEMBARK with the placed positions (Cancel ends the placement).
// The bare BoardUI has no such host, so a human here could not disembark at all.
let hostMove: { spec: BoardMoveSpec; draft: { [k: string]: { x: number; y: number } } } | null = null;
function renderHostMove(): void {
  const el = $('host-move');
  if (hostMove === null) {
    el.innerHTML = '';
    return;
  }
  const v = hostMove.spec.validate(hostMove.draft);
  el.innerHTML = `<div class="decision"><b>Disembark ${hostMove.spec.unitId}</b> — ${(hostMove.spec.notes ?? []).join(' · ')}<br><span id="host-move-verdict" data-valid="${v.valid}">${v.valid ? 'legal' : (v.errors[0] ?? 'not legal')}</span><br><button id="host-disembark-confirm"${v.valid ? '' : ' disabled'}>Confirm disembark</button> <button id="host-disembark-cancel">Cancel</button></div>`;
}
ui = new BoardUI({
  board: $('board'),
  panel: $('panel'),
  session,
  caption: () => `online · you are P${seat}`,
  onChange: () => {
    dirty = true;
  },
  beforeRun: (a) => {
    if (String(a.type) !== 'DISEMBARK_UNIT' || session === null) return false;
    const req = disembarkPlacementRequest(session.ctx as never, session.state as never, String(a.actor_unit_id ?? ''), { combat: (a.payload as { can_setup_tactical?: unknown } | undefined)?.can_setup_tactical === false });
    const spec = req?.options[0]?.board as BoardMoveSpec | undefined;
    if (spec === undefined) return false;
    // the board sends DISEMBARK_UNIT itself (false: not handled here); the placement starts once it has
    setTimeout(() => {
      hostMove = { spec, draft: {} };
      ui?.beginMove(spec);
      renderHostMove();
    }, 0);
    return false;
  },
  onDraft: (d) => {
    if (hostMove === null) return;
    hostMove.draft = (d ?? {}) as { [k: string]: { x: number; y: number } };
    renderHostMove();
  },
});
$('host-move').addEventListener('click', (ev) => {
  const t = ev.target as HTMLElement;
  if (hostMove === null || ui === null) return;
  if (t.id === 'host-disembark-confirm') {
    const act = hostMove.spec.action(hostMove.draft);
    hostMove = null;
    ui.beginMove(null);
    ui.run(act);
  } else if (t.id === 'host-disembark-cancel') {
    hostMove = null;
    ui.beginMove(null);
  }
  renderHostMove();
});
(window as unknown as { __human: unknown }).__human = { link, session, ui, seat };
document.body.dataset.ready = '1';
