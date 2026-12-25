// The whole-game AI oracle (AI4): the TS AI driver plays each committed
// recorded game from Godot's initial state; every action Godot recorded must
// come out of the driver identically, with Godot's state hash after it
// (src/driver/replay-oracle.ts, CLI scripts/ai-replay.ts).
//
// Today the engine stops at the first phase whose PhaseHandler is not ported
// (COMMAND, Y2): the gate is "every recorded action up to that point is
// reproduced exactly and the run stops with not_ported" — never a mismatch.
// As phases land the reproduced prefix grows; the floors below only go up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { REPLAY_DIR, bundlePath } from './support/setup-oracle.ts';
import { replayOne } from '../scripts/ai-replay.ts';
import { Phase } from '@w40k/engine/state';
import { engineRegistry } from '@w40k/engine/replay';

const bundles = readdirSync(REPLAY_DIR).filter((f) => f.endsWith('.json.gz')).sort();

// Once every battle-phase handler exposes availableActions (Y1-Y6) the driver plays whole
// games: each recorded game must then complete with every action and the final hash exact.
const BATTLE_PHASES = [Phase.COMMAND, Phase.MOVEMENT, Phase.SHOOTING, Phase.CHARGE, Phase.FIGHT, Phase.SCORING];
const registry = engineRegistry();
const FULL_GAMES = BATTLE_PHASES.every((p) => typeof (registry.get(p) as { availableActions?: unknown } | undefined)?.availableActions === 'function');

for (const file of bundles) {
  test(`AI driver reproduces Godot's game: ${file}`, () => {
    // 'check' snapshots: any AI write into a snapshot, or a stale read, fails the run (test/snapshot-guard.test.ts);
    // writeCheck: AI decisions (decide, reactive handlers, window / in-action deciders) perform zero
    // writes to the live state (LiveStateWrite names the path) — networked replicas rely on it.
    const r = replayOne(bundlePath(file), false, 'check', true);
    const s = r.stop;
    assert.ok(s === null || s.reason === 'not_ported', `${file}: ${s?.reason} at #${s?.index}: ${s?.detail}`);
    if (FULL_GAMES) {
      assert.equal(s, null, `${file}: stopped at #${s?.index}: ${s?.detail}`);
      assert.equal(r.matched, r.totalActions);
      assert.equal(r.finalHashMatch, true, `${file}: final state hash differs from Godot's`);
    }
    // Setup (deployment through the first-turn roll-off) is always reproduced.
    assert.ok(r.matched >= 20, `${file}: only ${r.matched} recorded actions reproduced (${s?.detail ?? ''})`);
  });
}

// The recorded-missions stand-in tests (engine/test/support/recorded-missions.ts) are retired: FULL_GAMES holds, so
// every game is asserted whole and exact above (the real 2.10 path, Y1, and every phase handler).
