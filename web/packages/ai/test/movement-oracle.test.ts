// Movement-phase AI parity against recorded Godot AI-vs-AI games
// (test/support/movement-oracle.ts): every movement decision decide() made in
// the codex-free bundles, at three levels (type+unit / destinations bit-exact
// + description / every AI key incl. _ai_assignment), plus the AIPlayer driver
// staging chain against the recorded follow-up actions.
//
// RATCHET: the floors below are the agreement measured when they were last
// raised. They may only go up; a drop is a regression.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { REPLAY_DIR, loadAiData } from './support/setup-oracle.ts';
import { agreement, runMovementOracle, type MoveCheck } from './support/movement-oracle.ts';

const data = loadAiData();
const cf = readdirSync(REPLAY_DIR).filter((f) => f.startsWith('cf_') && f.endsWith('.json.gz')).sort();

/** Floors (counts over the 4 codex-free games). */
const FLOOR = { decisions: 415, type: 415, dests: 415, full: 415, staging: 280 };

test('movement decisions of the codex-free games: agreement floors (ratchet)', () => {
  const all: MoveCheck[] = [];
  for (const f of cf) {
    const r = runMovementOracle(f, data);
    assert.equal(r.stopped, null, r.stopped ?? '');
    all.push(...r.checks);
  }
  const a = agreement(all);
  assert.ok(a.decisions >= FLOOR.decisions, `decisions ${a.decisions} < ${FLOOR.decisions}`);
  assert.ok(a.type >= FLOOR.type, `type agreement ${a.type} < floor ${FLOOR.type}`);
  assert.ok(a.dests >= FLOOR.dests, `dests agreement ${a.dests} < floor ${FLOOR.dests}`);
  assert.ok(a.full >= FLOOR.full, `full agreement ${a.full} < floor ${FLOOR.full}`);
  assert.ok(a.staging >= FLOOR.staging, `staging agreement ${a.staging} < floor ${FLOOR.staging}`);
});

/** Custodes-vs-Custodes codex games (Lions / Shield Host faction stratagems through the engine's registry): every decision exact. */
const cvc = readdirSync(REPLAY_DIR).filter((f) => /_cvc_/.test(f) && !f.startsWith('cf_') && f.endsWith('.json.gz')).sort();

test('movement decisions of the Custodes mirror codex games: all exact', () => {
  assert.ok(cvc.length >= 5, `only ${cvc.length} cvc bundles`);
  const all: MoveCheck[] = [];
  for (const f of cvc) {
    const r = runMovementOracle(f, data);
    assert.equal(r.stopped, null, r.stopped ?? '');
    all.push(...r.checks);
  }
  const a = agreement(all);
  const bad = all.filter((c) => !c.fullOk || c.stagingOk === false).map((c) => `#${c.index} ${c.type} ${c.unit}: ${(c.error ?? c.detail ?? c.stagingDetail).slice(0, 200)}`);
  assert.deepEqual(bad, []);
  assert.ok(a.decisions >= 490, `decisions ${a.decisions}`);
});

/** The codex games with an Ork army (ovo / ovc / cvo: Ork faction stratagems through the engine's registry, incl. OrkCodexMovement.aiScore): every decision exact. */
const ork = readdirSync(REPLAY_DIR).filter((f) => /_(ovo|ovc|cvo)_/.test(f) && !f.startsWith('cf_') && f.endsWith('.json.gz')).sort();

test('movement decisions of the Ork codex games: all exact', () => {
  assert.ok(ork.length >= 9, `only ${ork.length} Ork codex bundles`);
  const all: MoveCheck[] = [];
  for (const f of ork) {
    const r = runMovementOracle(f, data);
    assert.equal(r.stopped, null, r.stopped ?? '');
    all.push(...r.checks);
  }
  const a = agreement(all);
  const bad = all.filter((c) => !c.fullOk || c.stagingOk === false).map((c) => `#${c.index} ${c.type} ${c.unit}: ${(c.error ?? c.detail ?? c.stagingDetail).slice(0, 200)}`);
  assert.deepEqual(bad, []);
  assert.ok(a.decisions >= 1000, `decisions ${a.decisions}`);
});

/** The Space Marine / Space Wolves games (fixtures/replay-astartes): every decision exact, incl. the moves Godot's phase rejected (failed-move fallbacks). */
const astartes = readdirSync(join(REPLAY_DIR, '..', 'replay-astartes')).filter((f) => f.endsWith('.json.gz')).sort().map((f) => join('..', 'replay-astartes', f));

test('movement decisions of the Space Marine / Space Wolves games: all exact', () => {
  assert.ok(astartes.length >= 7, `only ${astartes.length} astartes bundles`);
  const all: MoveCheck[] = [];
  for (const f of astartes) {
    const r = runMovementOracle(f, data);
    assert.equal(r.stopped, null, r.stopped ?? '');
    all.push(...r.checks);
  }
  const a = agreement(all);
  const bad = all.filter((c) => !c.fullOk || c.stagingOk === false).map((c) => `#${c.index} ${c.type} ${c.unit}: ${(c.error ?? c.detail ?? c.stagingDetail).slice(0, 200)}`);
  assert.deepEqual(bad, []);
  assert.ok(a.decisions >= 822, `decisions ${a.decisions}`);
  assert.ok(all.filter((c) => c.type === 'REMAIN_STATIONARY (movement failed)').length >= 4, 'the rejected-move fallbacks are checked');
});

test('negative control: an AI that ignores terrain disagrees with Godot', () => {
  const r = runMovementOracle('cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz', data, {
    ports: (c) => {
      c.terrain = { ...c.terrain, terrainFeatures: () => [] };
    },
  });
  const a = agreement(r.checks);
  assert.ok(a.dests < a.decisions, 'destinations still all exact without terrain: the oracle is not sensitive to it');
});
