// Main's panel keys (W12-3): ReservesPanel (P: ReservesData.collect / summary, the deadline note) and the VP Timeline
// (V: Main._record_vp_timeline_entry from MissionManager.victory_points_scored), and the S / M / U pane map.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PANEL_TOGGLE_KEYS, formatPoints, reservesEntries, reservesPanelHtml, reservesPanelView, vpTimelineEntriesFrom, vpTimelinePanelHtml } from '../src/panel-toggles.ts';
import { HOTKEY_BINDINGS } from '../src/hotkeys.ts';

const IN_RESERVES = 7;
const model = (alive = true) => ({ alive, position: null });
const state = (round: number) => ({
  meta: { battle_round: round },
  factions: { 1: { name: 'Adeptus Custodes' }, 2: { name: 'Orks' } },
  units: {
    U_GUARD: { owner: 1, status: IN_RESERVES, reserve_type: 'strategic_reserves', meta: { name: 'Custodian Guard', points: 170 }, models: [model(), model(), model()], attachment_data: { attached_characters: ['U_CAPTAIN'] } },
    U_CAPTAIN: { owner: 1, status: IN_RESERVES, reserve_type: 'strategic_reserves', attached_to: 'U_GUARD', meta: { name: 'Shield-Captain', points: 130 }, models: [model()] },
    U_ALLARUS: { owner: 1, status: IN_RESERVES, reserve_type: 'deep_strike', meta: { name: 'Allarus Custodians', points: 1300 }, models: [model(), model(false)] },
    U_BOYZ: { owner: 2, status: 2, meta: { name: 'Boyz', points: 85 }, models: [model()] },
  },
});

test('ReservesData.collect: attached characters fold into their bodyguard, points desc; the row texts', () => {
  const e = reservesEntries({} as never, state(2) as never, 1);
  assert.deepEqual(e.map((x) => x.unitId), ['U_ALLARUS', 'U_GUARD']);
  assert.equal(e[0].detail, 'Deep Strike · 1 model · 1,300 pts');
  assert.equal(e[0].hint, 'Arrives anywhere more than 9" horizontally from enemy models.');
  assert.equal(e[1].detail, 'Strategic Reserves · 4 models · 300 pts');
  assert.equal(e[1].extras, 'Led by Shield-Captain');
  assert.equal(formatPoints(1270), '1,270');
});

test('ReservesPanel: headers with (YOU), totals, the deadline note by battle round, the empty column', () => {
  const v = reservesPanelView({} as never, state(1) as never, 1);
  assert.equal(v.columns[0].header, 'Player 1 — Adeptus Custodes  (YOU)');
  assert.equal(v.columns[0].totals, '2 units · 1,600 pts · 5 models in Reserves');
  assert.equal(v.columns[1].header, 'Player 2 — Orks');
  assert.equal(v.columns[1].totals, '0 units · 0 pts · 0 models in Reserves');
  assert.equal(v.note, 'Reserves cannot arrive until Battle Round 2. All must be on the battlefield by the end of Round 3.');
  assert.equal(reservesPanelView({} as never, state(2) as never, 2).note, 'All Reserves must arrive by the end of Battle Round 3 or they are destroyed.');
  const r3 = reservesPanelView({} as never, state(3) as never, 0);
  assert.equal(r3.note, 'Battle Round 3 — anything still in Reserves when this round ends is DESTROYED.');
  assert.equal(r3.urgent, true);
  const html = reservesPanelHtml(v);
  assert.ok(html.includes('<b>RESERVES</b>') && html.includes('Close (P)') && html.includes('data-uk-res-unit="U_ALLARUS"') && html.includes('data-uk-res-empty'));
});

test('VP Timeline: primary victory_points_scored events only, rows and totals; empty text', () => {
  const ev = [
    { type: 'victory_points_scored', player: 1, points: 5, reason: 'Take and Hold' },
    { type: 'victory_points_scored', player: 2, points: 4, reason: 'secondary', missionId: 'assassination' },
    { type: 'phase_changed' },
    { type: 'victory_points_scored', player: 2, points: 3, reason: 'Take and Hold' },
  ];
  const rows = vpTimelineEntriesFrom(ev, 2);
  assert.deepEqual(rows, [{ round: 2, player: 1, points: 5, reason: 'Take and Hold' }, { round: 2, player: 2, points: 3, reason: 'Take and Hold' }]);
  const html = vpTimelinePanelHtml(rows);
  assert.ok(html.includes('<b>VP Timeline</b>') && html.includes('>R2<') && html.includes('>+5<') && html.includes('Totals — P1: 5   P2: 3') && html.includes('Press V to close'));
  assert.ok(vpTimelinePanelHtml([]).includes('(no VP scored yet)'));
});

test('S / M / U name the Stratagems / Missions / Army panes, and the bindings exist with those keys', () => {
  assert.deepEqual(PANEL_TOGGLE_KEYS, { toggle_stratagem_panel: 'stratagems', toggle_missions_panel: 'missions', toggle_army_panel: 'army' });
  const key = (id: string) => HOTKEY_BINDINGS.find((b) => b.id === id)?.key;
  assert.deepEqual(['toggle_stratagem_panel', 'toggle_missions_panel', 'toggle_army_panel', 'toggle_reserves_panel', 'toggle_vp_timeline', 'focus_log_note'].map(key), ['S', 'M', 'U', 'P', 'V', 'C']);
});
