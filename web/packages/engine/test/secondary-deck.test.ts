// Secondary deck (item 2.10): deck order against the recorded Godot games, and
// the port of 40k/tests/test_secondary_draw_shuffle_back_terminates.gd.
import { CARD_CTX, MISSION_CARDS } from './support/mission-cards.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createContext, PhaseRegistry } from '../src/core/registry.ts';
import { Tx } from '../src/core/tx.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import {
  SmmWork,
  drawMissionsToHand,
  missionById,
  onTurnStart,
  replaceDrawnMission,
  setupTacticalDeck,
} from '../src/missions/secondary/index.ts';
import { SecondaryMissions } from '../src/data/missions/missions.ts';

const DIR = new URL('./fixtures/replay/', import.meta.url);

function work(state: any, seed = 1001): SmmWork {
  const ctx = createContext({ data: { missionCards: MISSION_CARDS }, registry: new PhaseRegistry(), seeds: new SeedSource({ testModeSeed: seed }) });
  return new SmmWork(ctx, state, new Tx(state));
}

// Every recorded game: AIBenchmarkRunner seeds the deck RNG with the bench seed;
// P1 then P2 set up from ONE stream, the first player draws, and any 1CP
// REPLACE before the first snapshot reshuffles the same stream. Deck and hand
// of both players must equal Godot's first snapshot with initialised decks.
test('deck set-up, first draw and 1CP replace reproduce every recorded game', () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith('.json.gz'));
  assert.ok(files.length >= 18);
  for (const f of files) {
    const b = JSON.parse(gunzipSync(readFileSync(new URL(f, DIR))).toString());
    const seed = b.seed?.secondary_deck_seed;
    assert.equal(typeof seed, 'number', f);
    const keys = Object.keys(b.snapshots).sort((a, c) => +a - +c);
    const k = keys.find((x) => b.snapshots[x].secondary_missions?.player_state?.['1']?.initialized);
    assert.ok(k !== undefined, f);
    const snap = b.snapshots[k];
    // Godot's state at its first COMMAND entry: round 1, first-turn player active
    const state = structuredClone(snap);
    delete state.secondary_missions;
    const ftp = snap.meta.first_turn_player;
    state.meta.battle_round = 1;
    state.meta.active_player = ftp;
    const w = work(state, seed);
    setupTacticalDeck(w, 1);
    setupTacticalDeck(w, 2);
    onTurnStart(w, ftp);
    drawMissionsToHand(w, ftp);
    for (const a of b.actions.slice(0, +k)) {
      if (a.action.type === 'REPLACE_SECONDARY_MISSION') replaceDrawnMission(w, a.action.player, a.action.mission_index);
    }
    for (const p of ['1', '2']) {
      const godot = snap.secondary_missions.player_state[p];
      assert.deepEqual(w.d.player_state[p].deck, godot.deck, `${f} P${p} deck`);
      assert.deepEqual(w.d.player_state[p].active.map((m) => m.id), godot.active.map((m: any) => m.id), `${f} P${p} hand`);
      assert.deepEqual(w.d.player_state[p].discard, godot.discard, `${f} P${p} discard`);
    }
  }
});

// test_secondary_draw_shuffle_back_terminates.gd
function prime(w: SmmWork, player: number, deck: string[]): void {
  const st = w.ps(player);
  st.initialized = true;
  st.deck = [...deck];
  st.active = [];
  st.discard = [];
}

test('test_secondary_draw_shuffle_back_terminates', () => {
  const sbId = 'behind_enemy_lines';
  assert.equal(SecondaryMissions.getWhenDrawn(missionById(CARD_CTX, sbId)).condition, 'first_battle_round');
  const state: any = { meta: { battle_round: 1, active_player: 1 }, units: {}, board: { objectives: [] } };
  let w = work(state);
  prime(w, 1, [sbId]);
  let drawn = drawMissionsToHand(w, 1);
  assert.equal(drawn.length, 0, 'round 1, deck = [shuffle-back only]: nothing drawn, no hang');
  assert.deepEqual(w.ps(1).deck, [sbId]);
  w = work(state);
  prime(w, 1, [sbId, 'assassination']);
  drawn = drawMissionsToHand(w, 1);
  assert.deepEqual(drawn.map((m) => m.id), ['assassination']);
  assert.deepEqual(w.ps(1).deck, [sbId]);
  state.meta.battle_round = 2;
  w = work(state);
  prime(w, 1, [sbId]);
  drawn = drawMissionsToHand(w, 1);
  assert.deepEqual(drawn.map((m) => m.id), [sbId], 'round 2: drawn normally');
});

test('the working copy commits only changed keys as diffs on secondary_missions', () => {
  const state: any = { meta: { battle_round: 2, active_player: 1 }, units: {}, board: { objectives: [] }, secondary_missions: { player_state: { '1': { mode: 'tactical', deck: [], active: [], discard: [], secondary_vp: 0, secondary_vp_this_turn: 0, vp_by_mission: {}, initialized: false }, '2': { mode: 'tactical', deck: [], active: [], discard: [], secondary_vp: 0, secondary_vp_this_turn: 0, vp_by_mission: {}, initialized: false } }, units_destroyed_this_turn: [], objective_control_at_turn_start: {}, active_actions: { '1': [], '2': [] } } };
  const w = work(state);
  setupTacticalDeck(w, 1);
  const diffs = w.diffs();
  assert.deepEqual(diffs.map((d) => d.path).sort(), ['secondary_missions.player_state.1', 'secondary_missions.rng']);
  w.commit();
  assert.equal(state.secondary_missions.player_state['1'].deck.length, 18);
  assert.equal(state.secondary_missions.player_state['2'].initialized, false);
  // the saved stream continues where it stopped
  const w2 = work(state);
  setupTacticalDeck(w2, 2);
  const w3 = work(structuredClone({ ...state, secondary_missions: { ...state.secondary_missions, rng: undefined } }));
  setupTacticalDeck(w3, 1);
  setupTacticalDeck(w3, 2);
  assert.deepEqual(w2.ps(2).deck, w3.ps(2).deck);
});

// Deck RNG recovery (recover.ts): following each recorded game with the TS
// deck ops at every COMMAND entry / REPLACE / New Orders reproduces Godot's
// decks, hands and discards after every such step, all five rounds.
import { secondaryRngTimeline } from '../src/missions/secondary/index.ts';
import { toReplaySource } from '../src/replay/source.ts';

test('secondary deck RNG recovery follows every recorded game to the end', () => {
  for (const f of readdirSync(DIR).filter((x) => x.endsWith('.json.gz'))) {
    const src = toReplaySource(JSON.parse(gunzipSync(readFileSync(new URL(f, DIR))).toString()), f);
    const t = secondaryRngTimeline(src, src.rng!.testModeSeed, CARD_CTX.data);
    assert.equal(t.length, src.steps.length + 1, f);
    assert.equal(t.indexOf(null), -1, `${f}: deck stream lost at step ${t.indexOf(null) - 1}`);
  }
});

import { loadDeckRng } from '../src/missions/secondary/index.ts';
import { GodotRng } from '../src/rng/pcg32.ts';

test('a Godot-recorded deck RNG ({seed, state} as signed int64 strings) continues the same stream', () => {
  const g = new GodotRng(4001n);
  for (let i = 0; i < 37; i++) g.randiRange(0, 17);
  const rec = { seed: BigInt.asIntN(64, g.seed).toString(), state: BigInt.asIntN(64, g.state).toString() };
  const r = loadDeckRng(rec);
  for (let i = 0; i < 20; i++) assert.equal(r.randiRange(0, 17), g.randiRange(0, 17));
});

test('a when-drawn interaction is answered by ctx.decider inside the draw (AIPlayer resolves synchronously)', () => {
  const state: any = { meta: { battle_round: 2, active_player: 1 }, units: { E1: { owner: 2, status: 2, meta: { keywords: [] }, models: [{ alive: true, position: { x: 100, y: 100 } }] } }, board: { objectives: [] }, players: { '1': {}, '2': {} } };
  const asked: any[] = [];
  const ctx = createContext({ data: { missionCards: MISSION_CARDS }, registry: new PhaseRegistry(), seeds: new SeedSource({ testModeSeed: 1 }), decider: { decide: (_s: any, req: any) => { asked.push(req); return { kind: 'marked_for_death', alpha_targets: ['E1'], gamma_target: '' }; } } });
  const w = new SmmWork(ctx, state, new Tx(state));
  prime(w, 1, ['marked_for_death']);
  drawMissionsToHand(w, 1, 1);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].kind, 'secondary_interaction');
  assert.equal(asked[0].data.interaction_type, 'opponent_selects_units');
  assert.equal(w.ps(1).active[0].pending_interaction, false);
  assert.deepEqual(w.ps(1).active[0].mission_data.alpha_targets, ['E1']);
  assert.equal(state.units.E1.flags.marked_for_death, 'alpha');
});
