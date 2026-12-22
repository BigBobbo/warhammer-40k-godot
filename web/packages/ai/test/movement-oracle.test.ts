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
