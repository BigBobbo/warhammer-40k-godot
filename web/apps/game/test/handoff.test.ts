// The what-if "Play this branch" handoff, game side (src/core/handoff.ts): the #whatif=<key> route, the
// one-time record (read once, deleted; a missing / foreign / broken record is an error for the player),
// the start screen's "where", and the seats typed for hot-seat / vs AI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HANDOFF_PREFIX, branchMover, branchWhere, originNote, parseWhatIfHash, takeHandoff, withSeats } from '../src/core/handoff.ts';
import { PHASE_NAMES, Phase } from '@w40k/engine/state';

const mem = () => {
  const m = new Map<string, string>();
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};
const state = { meta: { battle_round: 2, active_player: 1, phase: Phase.MOVEMENT, game_config: { player1_type: 'AI', player2_type: 'AI', source: 'calc-live-table' } }, units: { U1: {} } };

test('parseWhatIfHash: #whatif=<key> only, a sane key', () => {
  assert.equal(parseWhatIfHash('#whatif=abc123XYZ_-'), 'abc123XYZ_-');
  assert.equal(parseWhatIfHash('whatif=k3y4'), 'k3y4');
  assert.equal(parseWhatIfHash('#join=ABCD.room.key'), null);
  assert.equal(parseWhatIfHash('#whatif=a'), null, 'too short');
  assert.equal(parseWhatIfHash('#whatif=../../x'), null);
  assert.equal(parseWhatIfHash(''), null);
});

test('takeHandoff: read once and deleted; missing, broken and other-version records are errors', () => {
  const s = mem();
  s.setItem(`${HANDOFF_PREFIX}k1k1`, JSON.stringify({ v: 1, state, label: 'Push one unit 4"', stateHash: 'h', createdAt: 5, steps: ['End Command Phase', 'Battlewagon: normal move 4.0"'] }));
  const r = takeHandoff(s, 'k1k1');
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.rec.label, 'Push one unit 4"');
    assert.equal(r.rec.stateHash, 'h');
    assert.deepEqual(r.rec.state, state);
    assert.deepEqual(r.rec.steps, ['End Command Phase', 'Battlewagon: normal move 4.0"']);
    assert.equal(originNote(r.rec), 'Started from what-if: Push one unit 4" — End Command Phase → Battlewagon: normal move 4.0"');
  }
  assert.equal(s.m.size, 0, 'the record is gone after one read');
  const again = takeHandoff(s, 'k1k1');
  assert.ok(!again.ok && /no longer here/.test(again.error));
  s.setItem(`${HANDOFF_PREFIX}bad1`, '{nope');
  const bad = takeHandoff(s, 'bad1');
  assert.ok(!bad.ok && /not JSON/.test(bad.error));
  assert.equal(s.m.size, 0, 'a broken record is deleted too');
  s.setItem(`${HANDOFF_PREFIX}v2v2`, JSON.stringify({ v: 2, state }));
  const v2 = takeHandoff(s, 'v2v2');
  assert.ok(!v2.ok && /another version/.test(v2.error));
  s.setItem(`${HANDOFF_PREFIX}nost`, JSON.stringify({ v: 1, label: 'x' }));
  const ns = takeHandoff(s, 'nost');
  assert.ok(!ns.ok && /no game state/.test(ns.error));
});

test('branchWhere: round, player, phase', () => {
  assert.equal(branchWhere(state, PHASE_NAMES), 'Round 2 · Player 1 · Movement');
});

test('withSeats: hot-seat = both HUMAN, vs AI = that seat AI; a copy (the record stays as it was)', () => {
  type GC = { meta: { game_config: { player1_type: string; player2_type: string; source: string } }; units: unknown };
  const hs = withSeats(state, null) as unknown as GC;
  assert.deepEqual([hs.meta.game_config.player1_type, hs.meta.game_config.player2_type], ['HUMAN', 'HUMAN']);
  assert.equal(hs.meta.game_config.source, 'calc-live-table', 'the rest of game_config is kept');
  const ai2 = withSeats(state, 2) as unknown as GC;
  assert.deepEqual([ai2.meta.game_config.player1_type, ai2.meta.game_config.player2_type], ['HUMAN', 'AI']);
  assert.equal(state.meta.game_config.player1_type, 'AI', 'the input is not changed');
  assert.notEqual(hs.units, state.units);
});

test('originNote: no steps (an older record) -> the label alone', () => {
  const s = mem();
  s.setItem(`${HANDOFF_PREFIX}old1`, JSON.stringify({ v: 1, state, label: 'Let the AI play', stateHash: 'h', createdAt: 1 }));
  const r = takeHandoff(s, 'old1');
  assert.ok(r.ok);
  if (r.ok) assert.equal(originNote(r.rec), 'Started from what-if: Let the AI play');
});

test('branchMover: the side to move (the default human side vs the AI); P1 when absent or odd', () => {
  assert.equal(branchMover(state), 1);
  assert.equal(branchMover({ meta: { active_player: 2 } }), 2);
  assert.equal(branchMover({ meta: { active_player: '2' } }), 2);
  assert.equal(branchMover({ meta: {} }), 1);
  assert.equal(branchMover({}), 1);
});
