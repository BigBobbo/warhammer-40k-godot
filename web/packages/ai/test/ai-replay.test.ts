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
import { REPLAY_DIR } from './support/setup-oracle.ts';
import { replayOne } from '../scripts/ai-replay.ts';
import { join } from 'node:path';

const bundles = readdirSync(REPLAY_DIR).filter((f) => f.endsWith('.json.gz')).sort();

for (const file of bundles) {
  test(`AI driver reproduces Godot's game: ${file}`, () => {
    const r = replayOne(join(REPLAY_DIR, file));
    const s = r.stop;
    assert.ok(s === null || s.reason === 'not_ported', `${file}: ${s?.reason} at #${s?.index}: ${s?.detail}`);
    // Setup (deployment through the first-turn roll-off) is always reproduced.
    assert.ok(r.matched >= 20, `${file}: only ${r.matched} recorded actions reproduced (${s?.detail ?? ''})`);
  });
}
