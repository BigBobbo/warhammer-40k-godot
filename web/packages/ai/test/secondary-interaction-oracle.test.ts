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
