// The Phase 2 exit oracle in engine mode: the four CODEX-FREE games
// (test/fixtures/replay/cf_g0*.json.gz) replay through the engine's REAL phase
// registry and core listeners hash-exact on BOTH hashes (state + bundle-v2
// extended: board, mission / stratagem / ability manager dumps) through every
// setup phase, and stop only where a phase or rule is not ported yet — never at
// a hash mismatch. Codex games must reach at least the end of deployment.
// As Phase 2 handlers land, the stop moves later; the "never a mismatch" rule stays.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readReplayFile } from '../src/replay/cli.ts';
import { engineContextFor, formatReport, replay, toReplaySource } from '../src/replay/index.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { Phase } from '../src/state/schema.ts';

const DIR = new URL('./fixtures/replay/', import.meta.url);
const FILES = readdirSync(DIR).filter((f) => f.endsWith('.json.gz')).sort();
const CODEX_FREE = FILES.filter((f) => f.startsWith('cf_'));
const UNPORTED = new Set(['no_handler', 'unported_action', 'unported_rule']);

function run(file: string) {
  const source = toReplaySource(readReplayFile(fileURLToPath(new URL(file, DIR))) as { [k: string]: unknown }, file);
  const r = replay(source, { mode: 'engine', ctx: engineContextFor(source), beforeAction: (s) => void applyTokenLoadoutStamping(s) });
  return { source, r };
}

test('the oracle has the four codex-free games', () => {
  assert.equal(CODEX_FREE.length, 4, CODEX_FREE.join());
});

for (const file of CODEX_FREE) {
  test(`codex-free ${file}: every setup phase hash-exact (state + extended), stops only at an unported phase/rule`, () => {
    const { source, r } = run(file);
    assert.ok(source.steps.some((s) => s.extendedHashAfter !== undefined), 'bundle v2 with extended hashes');
    assert.equal(r.status, 'stopped', formatReport(r));
    assert.ok(UNPORTED.has(r.stop!.reason), formatReport(r));
    // REDEPLOYMENT, FIRST_TURN_ROLLOFF, SCOUT and COMMAND entries all matched.
    assert.ok(r.phaseChangesMatched >= 4, formatReport(r));
    assert.ok(r.stop!.phase >= Phase.COMMAND && r.stop!.phase !== Phase.FIRST_TURN_ROLLOFF, formatReport(r));
  });
}

for (const file of FILES.filter((f) => !f.startsWith('cf_'))) {
  test(`codex ${file}: at least every deployment action hash-exact`, () => {
    const { source, r } = run(file);
    const deployment = source.steps.filter((s) => s.kind === 'action' && s.phase === Phase.DEPLOYMENT).length;
    assert.ok(deployment > 0);
    // The last deployment action completes the phase inside its dispatch, so it has no
    // action_taken hash point of its own: it is counted once the REDEPLOYMENT entry matches.
    assert.ok(r.actionsReplayed >= deployment - 1, formatReport(r));
    if (r.stop?.reason === 'hash_mismatch' && r.actionsReplayed === deployment - 1) assert.match(r.stop.detail, /after entering REDEPLOYMENT/, formatReport(r));
  });
}
