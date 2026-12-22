// The whole-game AI oracle (AI4): the TS AI driver plays each committed
// recorded game from Godot's initial state; every action Godot recorded must
// come out of the driver identically, with Godot's state hash after it
// (src/driver/replay-oracle.ts, CLI scripts/ai-replay.ts).
//
// Today the engine stops at the first phase whose PhaseHandler is not ported
// (COMMAND, Y2): the gate is "every recorded action up to that point is
// reproduced exactly and the run stops with not_ported" — never a mismatch.
// As phases land the reproduced prefix grows; the floors below only go up.
//
// With the engine's recorded-missions stand-in for 2.10's primary half
// (--missions, engine/test/support/recorded-missions.ts) the driver also plays
// battle round 1's COMMAND (Y2) and MOVEMENT (Y3; available actions from AI3's
// test shim until Y3's get_available_actions lands) phases: the codex-free games
// reproduce both exactly and stop at SHOOTING (no engine Shooting phase yet, Y4);
// the codex games stop inside COMMAND on codex rules their owners have not ported.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { REPLAY_DIR, bundlePath } from './support/setup-oracle.ts';
// The AI driver is checked against the recording its Godot run produced in the 2.0.0 export
// (replay-legacy-2.0/ for the codex-free games R1 re-recorded with exporter 2.1.0): the 2.1.0
// re-recordings add the phase-completing actions (END_COMMAND ...) as recorded steps, which this
// driver does not submit yet (it stops at cf_g01 #30 END_COMMAND on them).
import { loadRecordedMissions, replayOne } from '../scripts/ai-replay.ts';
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
    const r = replayOne(bundlePath(file), false, false, 'check', true);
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

const SHOOTING = 8;
// Retired once FULL_GAMES holds (coordinator): the real 2.10 path (Y1) + every phase handler
// play the whole game, asserted exactly above; the stand-in copies Godot's mission state and
// cannot follow a game past the phases it was written for.
for (const file of FULL_GAMES ? [] : bundles) {
  test(`AI driver + recorded-missions stand-in: ${file}`, async () => {
    await loadRecordedMissions();
    const base = replayOne(bundlePath(file)).matched;
    const r = replayOne(bundlePath(file), false, true, 'check');
    const s = r.stop;
    assert.ok(s === null || s.reason === 'not_ported', `${file}: ${s?.reason} at #${s?.index}: ${s?.detail}`);
    assert.ok(r.matched >= base, `${file}: ${r.matched} < ${base} without the stand-in`);
    if (file.startsWith('cf_')) assert.ok(s === null || s.phase >= SHOOTING, `${file}: codex-free game stopped in phase ${s?.phase}: ${s?.detail}`);
  });
}
