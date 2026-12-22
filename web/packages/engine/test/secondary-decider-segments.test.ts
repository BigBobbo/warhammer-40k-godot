// The AI-driven path for when-drawn secondary interactions (item 2.10 x Phase 4):
// Godot's AIPlayer answers Tempting Target / Marked for Death / Beacon INSIDE
// the draw (signal handler, AIPlayer.gd:3434). The engine asks ctx.decider at
// that point (src/missions/secondary/deck.ts answerInteraction) — the interface
// AI4's AiDecider implements. Fed Godot's recorded answers through that
// decider (no SecondaryInteractionResponder, no 2.10 stand-in), every COMMAND
// segment of the codex-free games is exact through its exit into MOVEMENT.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Phase } from '../src/state/schema.ts';
import { formatSegment, fromBundle, replaySegments } from '../src/replay/index.ts';
import { readReplayFile } from '../src/replay/cli.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { recordedMissions } from './support/recorded-missions.ts';

type Obj = { [key: string]: any };
const DIR = new URL('./fixtures/replay/', import.meta.url);
const CF = readdirSync(fileURLToPath(DIR)).filter((f) => /^cf_.*\.json\.gz$/.test(f)).sort();
const UI = { beforeAction: (s: Obj) => void applyTokenLoadoutStamping(s) };

let asked = 0;
for (const file of CF) {
  test(`COMMAND segments are exact with the when-drawn answers given by ctx.decider inside the draw: ${file}`, () => {
    const source = fromBundle(readReplayFile(fileURLToPath(new URL(file, DIR))) as Obj, file);
    const rm = recordedMissions(source);
    const reps = replaySegments(source, Phase.COMMAND, rm.options(UI, 'decider'));
    assert.equal(reps.length, 10);
    for (const r of reps) assert.equal(r.status, 'exact', formatSegment(r));
    assert.deepEqual(rm.calls.filter((c) => !c.startsWith('decide:')), [], 'no stand-in call, no responder call');
    asked += rm.calls.length;
  });
}

test('the decider was asked (cards needing an answer were drawn in these games)', () => {
  assert.ok(asked > 0);
});
