// The AI's when-drawn secondary interactions == Godot on the recorded SM / SW games
// (R1's replay-astartes, exporter 2.1.0): COMMAND + SCOUT segments replayed by the
// engine with the AI installed (test/support/interaction-oracle.ts). Without an AI
// the engine stops each of these draws ("unported rule (4 AI) ...
// _on_secondary_requires_interaction"); with it no segment stops there, and every
// Beacon / A Tempting Target / Marked for Death answer is Godot's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Phase } from '@w40k/engine/state';
import { ASTARTES_DIR, runInteractionOracle } from './support/interaction-oracle.ts';

const files = readdirSync(ASTARTES_DIR).filter((f) => f.endsWith('.json.gz')).sort().map((f) => join(ASTARTES_DIR, f));

test('when-drawn secondary interactions: the AI answers every draw of the recorded SM / SW games as Godot did', () => {
  const r = runInteractionOracle(files, [Phase.COMMAND, Phase.SCOUT]);
  assert.deepEqual(r.disagree, []);
  assert.equal(r.aiInteractionStops, 0, r.notExact.filter((l) => l.includes('_on_secondary_requires_interaction')).join('\n'));
  assert.ok(r.answers >= 64, `${r.answers} answers`);
  assert.equal(r.agree, r.answers);
});

// Y6's 2.1.0 cf games (engine test replay-scoring-entry-segments): without an AI 5 SCORING segments
// stop at the draws the AI answers in Godot (g02 SCORING#3/#5/#6, g06 SCORING#1, g08 SCORING#1);
// with the AI none stops there, every answer is Godot's, and every segment is exact.
const REPLAY_DIR = new URL('../../engine/test/fixtures/replay/', import.meta.url).pathname;
const cf = readdirSync(REPLAY_DIR).filter((f) => f.startsWith('cf_') && f.endsWith('.json.gz')).sort().map((f) => join(REPLAY_DIR, f));

test('cf 2.1.0 SCORING segments: exact with the AI installed, every when-drawn answer Godot\'s', () => {
  assert.equal(cf.length, 4, cf.join(', '));
  const r = runInteractionOracle(cf, [Phase.SCORING]);
  assert.deepEqual(r.disagree, []);
  assert.equal(r.aiInteractionStops, 0, r.notExact.filter((l) => l.includes('_on_secondary_requires_interaction')).join('\n'));
  assert.ok(r.segments >= 40, `${r.segments} segments`);
  // with Y3's canonical segments.ts (wave 8 cp7: the 2.1.0 leading-completion RNG counter fix) every
  // segment is exact with the AI installed (Y6: 40/40)
  assert.equal(r.stopped, 0, r.notExact.join('\n'));
  assert.equal(r.exact, r.segments, r.notExact.join('\n'));
  assert.ok(r.answers >= 5, `${r.answers} answers`);
  assert.equal(r.agree, r.answers);
  const bare = runInteractionOracle(cf, [Phase.SCORING], false);
  assert.equal(bare.aiInteractionStops, 5, 'without the AI the 5 draws stop the engine');
});
