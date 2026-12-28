// The shell's pure core: settings persistence, version / What's New, lobby records and
// invites, the HUD models (turn timer, disconnect grace, hot-seat handoff, game over).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SETTINGS, SETTINGS_KEY, loadSettings, normalizeSettings, relayUrlFor, saveSettings } from '../src/core/settings.ts';
import { compareVersions, latestReleases, unseenReleases, versionBadge } from '../src/core/whats-new.ts';
import type { VersionHistory } from '../src/core/whats-new.ts';
import { CODE_CHARS, LOBBY_KEY, formatCode, forgetGame, inviteToHash, loadGames, normalizeCode, parseInvite, randomToken, resumable, saveGame } from '../src/core/lobby.ts';
import type { OnlineGame } from '../src/core/lobby.ts';
import { NO_DISCONNECT, RECONNECT_GRACE_S, continueAloneNote, continueAloneSeat, disconnectView, opponentDeciding, gameOverText, graceExpired, handoffAfter, handoffTaken, onPresence, reactiveSeatChange, timerView } from '../src/core/hud.ts';

class MapKv {
  readonly m = new Map<string, string>();
  getItem(k: string): string | null {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.m.set(k, String(v));
  }
  removeItem(k: string): void {
    this.m.delete(k);
  }
}

test('settings: defaults on first run, round trip, field-by-field repair of a damaged record', () => {
  const kv = new MapKv();
  assert.deepEqual(loadSettings(kv), DEFAULT_SETTINGS);
  const s = { ...loadSettings(kv), playerName: 'Ana', turnTimerS: 120, newGame: { ...DEFAULT_SETTINGS.newGame, mode: 'vs_ai' as const, seed: 7 } };
  saveSettings(kv, s);
  assert.deepEqual(loadSettings(kv), s);
  kv.setItem(SETTINGS_KEY, '{not json');
  assert.deepEqual(loadSettings(kv), DEFAULT_SETTINGS, 'corrupt JSON -> defaults');
  const fixed = normalizeSettings({ playerName: 42, turnTimerS: -5, relayUrl: 'http://evil', hotseatHandoff: 'yes', newGame: { mode: 'ranked', seed: 1.9, armies: { 1: 'orks' } } });
  assert.equal(fixed.playerName, DEFAULT_SETTINGS.playerName);
  assert.equal(fixed.turnTimerS, 0, 'clamped');
  assert.equal(fixed.relayUrl, '', 'only ws(s) URLs');
  assert.equal(fixed.hotseatHandoff, true);
  assert.equal(DEFAULT_SETTINGS.coverLabels, false, 'Terrain cover labels: off by default (Godot SettingsService)');
  assert.equal(normalizeSettings({ coverLabels: 'on' }).coverLabels, false, 'a bad value: the default');
  assert.equal(normalizeSettings({ coverLabels: true }).coverLabels, true);
  assert.equal(fixed.newGame.mode, 'hotseat');
  assert.equal(fixed.newGame.seed, 1);
  assert.deepEqual(fixed.newGame.armies, { 1: 'orks', 2: DEFAULT_SETTINGS.newGame.armies[2] });
  assert.equal(relayUrlFor(fixed, { protocol: 'https:', host: 'game.example:443' }), 'wss://game.example:443');
  assert.equal(relayUrlFor({ ...fixed, relayUrl: 'ws://127.0.0.1:9080' }, { protocol: 'https:', host: 'x' }), 'ws://127.0.0.1:9080');
});

test('settings: a version 1 record still on the old default armies takes the new ones; picked armies stay', () => {
  const old = { armies: { 1: 'adeptus_custodes', 2: 'orks' }, dispositions: { 1: 'take_and_hold', 2: 'disruption' } };
  const moved = normalizeSettings({ v: 1, playerName: 'Ana', newGame: { ...old, seed: 7 } });
  assert.deepEqual(moved.newGame.armies, DEFAULT_SETTINGS.newGame.armies);
  assert.deepEqual(moved.newGame.dispositions, DEFAULT_SETTINGS.newGame.dispositions);
  assert.equal(moved.newGame.seed, 7, 'the rest of the record stays');
  assert.equal(moved.playerName, 'Ana');
  const picked = { armies: { 1: 'adeptus_custodes', 2: 'recon_stomps' }, dispositions: { 1: 'take_and_hold', 2: 'disruption' } };
  assert.deepEqual(normalizeSettings({ v: 1, newGame: picked }).newGame.armies, picked.armies, 'one army picked: kept');
  assert.deepEqual(normalizeSettings({ v: 2, newGame: old }).newGame.armies, old.armies, 'picked again since: kept');
});

test("version + What's New from 40k/data/version_history.json", () => {
  const h = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../40k/data/version_history.json', import.meta.url)), 'utf8')) as VersionHistory;
  const rel = latestReleases(h, 8);
  assert.equal(rel.length, 8);
  assert.equal(rel[0].version, h.releases[0].version);
  assert.match(versionBadge(rel), /^v\d+\.\d+\.\d+ \(\d{4}-\d{2}-\d{2}\)$/);
  assert.ok(rel.every((r, i) => i === 0 || compareVersions(rel[i - 1].version, r.version) >= 0), 'newest first');
  assert.equal(compareVersions('1.30.0', '1.227.1'), -1);
  assert.equal(compareVersions('2.0', '1.999.9'), 1);
  assert.deepEqual(unseenReleases(rel, '').map((r) => r.version), [rel[0].version], 'first run: the newest');
  assert.deepEqual(unseenReleases(rel, rel[3].version).map((r) => r.version), rel.slice(0, 3).map((r) => r.version));
  assert.deepEqual(unseenReleases(rel, rel[0].version), [], 'up to date');
});

test('lobby: codes, invites, resume records', () => {
  assert.equal(normalizeCode(' abc-def '), 'ABCDEF');
  assert.equal(normalizeCode('ABCDE0'), null, 'no 0 in relay codes');
  assert.equal(normalizeCode('ABC'), null);
  assert.equal(formatCode('ABCDEF'), 'ABC-DEF');
  const tok = randomToken();
  assert.match(tok, /^[A-Za-z0-9_-]{22}$/);
  assert.notEqual(randomToken(), tok);
  const inv = { code: 'K7M2QX', roomId: 'g-abc_1', token: tok };
  const hash = inviteToHash(inv);
  assert.deepEqual(parseInvite(`https://host/game/${hash}`), inv);
  assert.deepEqual(parseInvite(`k7m-2qx.g-abc_1.${tok}`), inv, 'pasted text, code as typed');
  assert.equal(parseInvite('hello'), null);
  for (const ch of 'O0I1L') assert.ok(!CODE_CHARS.includes(ch));

  const kv = new MapKv();
  const g = (roomId: string, role: OnlineGame['role'], t: number, ended?: OnlineGame['ended']): OnlineGame => ({ roomId, role, seat: role === 'host' ? 1 : 2, token: 't', code: 'ABCDEF', label: roomId, createdAt: t, updatedAt: t, lastSeq: 0, ...(ended ? { ended } : {}) });
  const now = Date.now();
  saveGame(kv, g('a', 'host', now - 10));
  saveGame(kv, g('b', 'guest', now - 5));
  saveGame(kv, { ...g('a', 'host', now), lastSeq: 40 });
  assert.deepEqual(loadGames(kv).map((x) => `${x.roomId}/${x.role}/${x.lastSeq}`), ['a/host/40', 'b/guest/0'], 'updated in place, newest first');
  saveGame(kv, g('old', 'guest', now - 30 * 24 * 3600e3, { winner: 1, reason: 'concede' }));
  assert.equal(loadGames(kv).some((x) => x.roomId === 'old'), false, 'old finished games expire');
  saveGame(kv, g('done', 'host', now, { winner: 2, reason: 'vp' }));
  assert.deepEqual(resumable(kv).map((x) => x.roomId), ['a', 'b']);
  forgetGame(kv, 'a', 'host');
  assert.deepEqual(resumable(kv).map((x) => x.roomId), ['b']);
  kv.setItem(LOBBY_KEY, '{"bad":1}');
  assert.deepEqual(loadGames(kv), []);
});

test('HUD: turn timer view, disconnect grace (P2-41), hot-seat handoff, game over text', () => {
  assert.equal(timerView(null, 1, 0).visible, false);
  const t = { player: 1, deadline: 100_000 };
  assert.deepEqual(timerView(t, 1, 100_000 - 65_000), { visible: true, who: 'Your turn', secondsLeft: 65, text: '1:05', level: 'ok', mine: true });
  assert.equal(timerView(t, 2, 100_000 - 25_000).level, 'warn');
  assert.equal(timerView(t, 2, 100_000 - 9_500).level, 'danger');
  assert.equal(timerView(t, 2, 200_000).text, '0:00');
  assert.equal(timerView(t, 2, 0).who, 'Player 1');

  let d = onPresence(NO_DISCONNECT, 1, 2, false, 1000);
  assert.deepEqual(disconnectView(d, 1000), { open: true, header: 'CONNECTION LOST', status: 'Player 2 has disconnected.', countdown: `Waiting for reconnection... ${RECONNECT_GRACE_S}s remaining`, secondsLeft: RECONNECT_GRACE_S, expired: false });
  assert.equal(onPresence(d, 1, 2, false, 5000), d, 'a repeated "left" keeps the grace start');
  assert.equal(onPresence(d, 1, 1, false, 5000), d, 'my own presence is not a disconnect');
  assert.equal(graceExpired(d, 1000 + RECONNECT_GRACE_S * 1000 - 1), false);
  assert.equal(graceExpired(d, 1000 + RECONNECT_GRACE_S * 1000), true);
  assert.equal(disconnectView(d, 1000 + RECONNECT_GRACE_S * 1000).countdown, 'Reconnection window expired.');
  d = onPresence(d, 1, 2, true, 9000);
  assert.equal(d.resolved, 'reconnected');
  assert.equal(disconnectView(d, 9000).open, false);

  const human = (p: number): boolean => p === 1 || p === 2;
  let h = { showing: 1, pending: 0 };
  h = handoffAfter(h, 1, human, true);
  assert.deepEqual(h, { showing: 1, pending: 0 }, 'same seat: nothing');
  h = handoffAfter(h, 2, human, true);
  assert.deepEqual(h, { showing: 1, pending: 2 }, 'cover for P2');
  assert.deepEqual(handoffTaken(h), { showing: 2, pending: 0 });
  assert.deepEqual(handoffAfter({ showing: 1, pending: 0 }, 2, (p) => p === 1, true), { showing: 1, pending: 0 }, 'an AI seat never gets the device');
  // cover off in settings: the waiting seat is shown at once (no cover); it used to stay on seat 1 and P2 could never act
  assert.deepEqual(handoffAfter({ showing: 1, pending: 0 }, 2, human, false), { showing: 2, pending: 0 }, 'off in settings: switched, not covered');
  assert.deepEqual(handoffAfter({ showing: 2, pending: 0 }, 2, human, false), { showing: 2, pending: 0 }, 'off: the shown seat keeps the screen');
  assert.deepEqual(handoffAfter({ showing: 1, pending: 0 }, 2, (p) => p === 1, false), { showing: 1, pending: 0 }, 'off: an AI seat never gets the device either');
  assert.deepEqual(handoffAfter({ showing: 1, pending: 2 }, 1, human, true), { showing: 1, pending: 0 }, 'back to the shown seat (an out-of-turn answer): uncover');
  // reactive decisions (Godot HandoffManager.gd:20-22): P1's Fire Overwatch window in P2's Movement is shown to P1 at once,
  // and the game goes back to P2 the same way; a new turn (the active player changed) and the pre-battle phases cover
  assert.deepEqual(handoffAfter({ showing: 2, pending: 0 }, 1, human, true, true), { showing: 1, pending: 0 }, 'reactive: switched, not covered');
  assert.deepEqual(handoffAfter({ showing: 1, pending: 0 }, 2, human, true, true), { showing: 2, pending: 0 }, 'back from it: not covered');
  assert.deepEqual(handoffAfter({ showing: 2, pending: 0 }, 1, (p) => p === 2, true, true), { showing: 2, pending: 0 }, 'reactive: an AI seat never gets the device');
  assert.equal(reactiveSeatChange(7, 2, 2), true, "P2's Movement, P2 still active: P1's window is reactive");
  assert.equal(reactiveSeatChange(11, 2, 2), true, 'Scoring: a coherency removal of the other seat is reactive');
  assert.equal(reactiveSeatChange(6, 2, 1), false, "the active player changed (P2's turn starts): a handoff seam");
  assert.equal(reactiveSeatChange(0, 1, 1), false, 'Formations: the secret declarations swap is covered');
  assert.equal(reactiveSeatChange(1, 2, 1), false, 'Deployment: covered as before');
  assert.equal(reactiveSeatChange(3, 1, 1), false, 'the roll-offs: covered as before');

  assert.deepEqual(gameOverText(1, 'concede', 1), { title: 'Victory!', detail: 'Player 1 wins by surrender' });
  assert.deepEqual(gameOverText(1, 'turn_timeout', 2), { title: 'Defeat', detail: 'Player 1 wins on turn timeouts' });
  assert.equal(gameOverText(0, 'vp', 1).title, 'Draw');
});

test('rollOffStepForAi: the roll-off steps an AI seat owes become the human dialog (Main.gd roll-off dialog)', async () => {
  const { rollOffStepForAi } = await import('../src/core/rolloff.ts');
  const { rollOffAvailableActions, firstTurnAvailableActions } = await import('@w40k/engine/phases/setup');
  const st = (phase: number, active: number, local: Record<string, unknown>, key: string): Record<string, unknown> => ({ meta: { phase, active_player: active }, phase_state: { [key]: local } });
  // deployment roll-off: AI active and not rolled -> roll for it; human active -> the board's button (null)
  assert.deepEqual(rollOffStepForAi(3, rollOffAvailableActions(st(3, 2, {}, 'roll_off') as never) as never, [2])?.action, { type: 'ROLL_OFF_DEPLOYMENT', player: 2 });
  assert.equal(rollOffStepForAi(3, rollOffAvailableActions(st(3, 1, {}, 'roll_off') as never) as never, [2]), null);
  // the AI won: acknowledge, it deploys second (Attacker), stamped with the winner
  const won = rollOffStepForAi(3, rollOffAvailableActions(st(3, 1, { _roll_complete: true, _roll_off_winner: 2 }, 'roll_off') as never) as never, [2]);
  assert.deepEqual(won && { seat: won.seat, action: won.action, button: won.button }, { seat: 2, action: { type: 'CHOOSE_DEPLOYMENT', choice: 'second', player: 2 }, button: 'Continue' });
  assert.match(won!.text, /Player 2 won and will deploy second \(Attacker\)/);
  // the human won: their choice is on the board
  assert.equal(rollOffStepForAi(3, rollOffAvailableActions(st(3, 2, { _roll_complete: true, _roll_off_winner: 1 }, 'roll_off') as never) as never, [2]), null);
  // first-turn roll-off: roll and confirm for the AI when it is the active player
  assert.deepEqual(rollOffStepForAi(13, firstTurnAvailableActions(st(13, 2, {}, 'first_turn_roll_off') as never) as never, [2])?.action, { type: 'ROLL_OFF_FIRST_TURN', player: 2 });
  assert.deepEqual(rollOffStepForAi(13, firstTurnAvailableActions(st(13, 2, { _roll_complete: true, _first_turn_player: 2 }, 'first_turn_roll_off') as never) as never, [2])?.action, { type: 'CONFIRM_FIRST_TURN', player: 2 });
  // other phases, hot-seat (no AI seat): nothing
  assert.equal(rollOffStepForAi(6, [{ type: 'END_COMMAND', player: 2 }], [2]), null);
  assert.equal(rollOffStepForAi(3, rollOffAvailableActions(st(3, 2, {}, 'roll_off') as never) as never, []), null);
});

test('rollOffNotice: both dice and who won, or that the tie must be rolled again', async () => {
  const { rollOffNotice } = await import('../src/core/rolloff.ts');
  assert.equal(rollOffNotice({ player1_roll: 1, player2_roll: 1, tied: true }), 'Player 1 rolled 1, Player 2 rolled 1: tied, roll again!');
  assert.equal(rollOffNotice({ player1_roll: 6, player2_roll: 3, winner: 1, tied: false }), 'Player 1 rolled 6, Player 2 rolled 3: Player 1 wins');
  assert.equal(rollOffNotice({ player1_roll: 2, player2_roll: 5, first_turn_player: 2 }), 'Player 1 rolled 2, Player 2 rolled 5: Player 2 wins');
  assert.equal(rollOffNotice({}), '');
});

test('seats: vs AI is human P1 / AI P2 unless the game says aiSeat 1 (a what-if branch with the human on P2); other modes are all human', async () => {
  const { aiSeatsOf, humanSeatsOf } = await import('../src/core/seats.ts');
  assert.deepEqual([humanSeatsOf('vs_ai'), aiSeatsOf('vs_ai')], [[1], [2]], 'vs AI default (as New game)');
  assert.deepEqual([humanSeatsOf('vs_ai', 2), aiSeatsOf('vs_ai', 2)], [[1], [2]]);
  assert.deepEqual([humanSeatsOf('vs_ai', 1), aiSeatsOf('vs_ai', 1)], [[2], [1]], 'aiSeat 1: the human plays P2');
  for (const mode of ['hotseat', 'host', 'join'] as const) {
    assert.deepEqual([humanSeatsOf(mode, 1), aiSeatsOf(mode, 1)], [[1, 2], []], `${mode}: no AI seat (aiSeat ignored)`);
  }
});

test('P2-41 continue in single-player: the AI takes the departed seat (Main.gd _on_disconnect_continue_single_player)', () => {
  assert.equal(continueAloneSeat(1, 2), 2); // the host's guest left
  assert.equal(continueAloneSeat(2, 1), 1); // a guest whose host left
  assert.equal(continueAloneSeat(2, 0), 1); // the departed seat unknown: the one that is not mine
  assert.equal(continueAloneSeat(1, 0), 2);
  assert.throws(() => continueAloneSeat(1, 1), /this player's own/);
  assert.equal(continueAloneNote(2), 'Continuing in single-player — Player 2 is now AI');
});

test('opponentDeciding: an opponent who is not connected decides nothing — no blocker (the lobby / host-gone panel shows instead)', () => {
  const sw = [{ kind: 'stratagem_window', player: 2 }];
  // Z3 z3-full-online SEED 24: the host restarted while P2's movement_phase_start window was open; P2 is offline
  assert.equal(opponentDeciding(1, 2, sw, false), null);
  assert.equal(opponentDeciding(1, 2, sw, true)?.title, "Waiting for opponent's stratagem decision...");
  // the guest's side: the host is offline
  assert.equal(opponentDeciding(2, 1, [{ kind: 'fire_overwatch', player: 1 }], false), null);
  // the default (presence not passed) keeps the old behaviour
  assert.equal(opponentDeciding(1, 2, sw)?.player, 2);
});

test('MA-42 opponentDeciding: online, the board waits while the seat the room waits on answers a reactive decision', () => {
  const ow = [{ kind: 'fire_overwatch', player: 2 }];
  assert.deepEqual(opponentDeciding(1, 2, ow), { player: 2, kind: 'fire_overwatch', title: "Waiting for opponent's Fire Overwatch decision...", detail: 'Your opponent is deciding — the game continues when they respond.' });
  assert.equal(opponentDeciding(1, 2, [{ kind: 'stratagem_window', player: 2 }])?.title, "Waiting for opponent's stratagem decision...");
  assert.equal(opponentDeciding(2, 2, ow), null, 'my own decision: my dialog, no block');
  assert.equal(opponentDeciding(1, 1, ow), null, 'the room waits on me');
  assert.equal(opponentDeciding(1, 0, ow), null, 'waiting on nobody known');
  assert.equal(opponentDeciding(1, 2, [{ kind: 'secondary_interaction', player: 2 }]), null, 'not a reactive window (Godot has no MA-42 overlay for it)');
  assert.equal(opponentDeciding(1, 2, [{ kind: 'fire_overwatch', player: 1 }]), null, 'the waiting decision is not the decider the room waits on');
});

test('settings: SettingsMenu values (SettingsService) and key bindings persist; hot-seat cover / cover labels are mirrored, not stored twice', async () => {
  const { fromSettingsMenu, normalizeSettings, settingsMenuValues, DEFAULT_SETTINGS } = await import('../src/core/settings.ts');
  const { HOTKEY_BINDINGS, SETTINGS_DEFAULTS } = await import('@w40k/ui-kit');
  const s0 = normalizeSettings({});
  assert.deepEqual([s0.godot, s0.bindings], [{}, null], 'defaults: nothing stored');
  const v0 = settingsMenuValues(s0);
  assert.equal(v0.hotseat_handoff_enabled, DEFAULT_SETTINGS.hotseatHandoff);
  assert.equal(v0.show_terrain_cover_labels, DEFAULT_SETTINGS.coverLabels);
  assert.equal(v0.master_volume, SETTINGS_DEFAULTS.master_volume);
  // A menu change: only non-default values are kept; the two mirrored keys land in the app fields.
  const s1 = fromSettingsMenu(s0, { ...v0, master_volume: 0.3, hotseat_handoff_enabled: false, show_terrain_cover_labels: true });
  assert.deepEqual(s1.godot, { master_volume: 0.3 });
  assert.deepEqual([s1.hotseatHandoff, s1.coverLabels], [false, true]);
  // A stored record round-trips; unknown keys and wrong types are dropped field by field.
  const s2 = normalizeSettings(JSON.parse(JSON.stringify({ ...s1, godot: { ...s1.godot, nope: 1, music_volume: 'loud' } })));
  assert.deepEqual(s2.godot, { master_volume: 0.3 });
  assert.equal(settingsMenuValues(s2).master_volume, 0.3);
  // Bindings: a full table is kept, a partial one falls back to the defaults (null).
  const rebound = HOTKEY_BINDINGS.map((b) => (b.id === HOTKEY_BINDINGS[0].id ? { ...b, key: 'F9' } : { ...b }));
  assert.equal(normalizeSettings({ bindings: rebound }).bindings?.[0].key, 'F9');
  assert.equal(normalizeSettings({ bindings: rebound.slice(1) }).bindings, null);
});

test('settings: a stored table still on Godot\'s Ctrl+1..5 slot saves takes the web\'s Alt+1..5 (web-deviations #1); a player\'s own key stays', async () => {
  const { normalizeSettings } = await import('../src/core/settings.ts');
  const { HOTKEY_BINDINGS } = await import('@w40k/ui-kit');
  for (let n = 1; n <= 5; n++) assert.deepEqual(HOTKEY_BINDINGS.find((b) => b.id === `save_slot_${n}`)?.mods, { alt: true });
  const old = HOTKEY_BINDINGS.map((b) => (/^save_slot_/.test(b.id) ? { ...b, mods: { ctrl: true } } : { ...b }));
  // the player moved slot 2 to Ctrl+Shift+2 and slot 4 to F4: kept as chosen
  const chosen = old.map((b) => (b.id === 'save_slot_2' ? { ...b, mods: { ctrl: true, shift: true } } : b.id === 'save_slot_4' ? { ...b, key: 'F4', mods: { ctrl: true } } : b));
  const got = normalizeSettings({ bindings: chosen }).bindings!;
  const slot = (n: number) => got.find((b) => b.id === `save_slot_${n}`)!;
  assert.deepEqual([1, 3, 5].map((n) => slot(n).mods), [{ alt: true }, { alt: true }, { alt: true }]);
  assert.deepEqual(slot(2).mods, { ctrl: true, shift: true });
  assert.deepEqual([slot(4).key, slot(4).mods], ['F4', { ctrl: true }]);
  // nothing else in the table moves
  assert.deepEqual(got.filter((b) => !/^save_slot_/.test(b.id)), old.filter((b) => !/^save_slot_/.test(b.id)));
});

test('settings: the new-game secondaries choice (MainMenu P2-85) persists; a damaged record falls back to Tactical', () => {
  const s = normalizeSettings({ newGame: { secondaries: { 1: { mode: 'fixed', missions: ['assassination', 'bring_it_down', 'extra'] }, 2: { mode: 'bogus', missions: ['x'] } } } });
  assert.deepEqual(s.newGame.secondaries, { 1: { mode: 'fixed', missions: ['assassination', 'bring_it_down'] }, 2: { mode: 'tactical', missions: [] } });
  assert.deepEqual(normalizeSettings({}).newGame.secondaries, DEFAULT_SETTINGS.newGame.secondaries);
  assert.deepEqual(DEFAULT_SETTINGS.newGame.secondaries, { 1: { mode: 'tactical', missions: [] }, 2: { mode: 'tactical', missions: [] } });
});
