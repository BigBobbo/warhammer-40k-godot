// "Its dice" on Godot recordings: a recorded phase, rebuilt from Godot's own
// writes and replayed through the sim with Godot's counter-scheme dice
// (Choice.diceCounter) and Godot's phase entry (completeCurrentPhase),
// reproduces Godot's hash at every action AND Godot's RNG counter — for every
// segment the engine's own segment replay reproduces (same engine, so the
// sim adds nothing and loses nothing).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import type { State } from '@w40k/engine/core';
import { Phase } from '@w40k/engine/state';
import { fromBundle, replaySegments, stateHash } from '@w40k/engine/replay';
import type { ReplaySource } from '@w40k/engine/replay';
import { runPlayoutState } from '../src/run.ts';
import { godotPoints, godotRecordingScenario, godotRootAt, godotTurnChoices } from '../src/godot.ts';

const DIR = new URL('../../../engine/test/fixtures/replay/', import.meta.resolve('@w40k/engine/core'));
function load(file: string): ReplaySource {
  const b = JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(fileURLToPath(new URL(file, DIR))))));
  return fromBundle(b, file);
}

const FILES = ['cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz', 'cf_g02_ovo_disruption_vs_priority_assets_3_4002.json.gz'];
// Every phase whose segments the engine may reproduce; the test follows the engine as phases get ported.
const PHASES = [Phase.DEPLOYMENT, Phase.REDEPLOYMENT, Phase.ROLL_OFF, Phase.FIRST_TURN_ROLLOFF, Phase.SCOUT, Phase.COMMAND, Phase.MOVEMENT, Phase.SHOOTING, Phase.CHARGE, Phase.FIGHT];

test('Godot recordings: every segment the engine reproduces, the sim\'s "its dice" option reproduces too (Godot\'s hash at every action)', () => {
  let checked = 0;
  let withDice = 0;
  for (const file of FILES) {
    const source = load(file);
    for (const phase of PHASES) {
      const engine = replaySegments(source, phase);
      // replaySegments reports come in phaseSegments order, which is godotPoints order.
      const pts = godotPoints(source, new Set([phase]));
      assert.equal(pts.length, engine.length);
      for (const p of pts.filter((_, i) => engine[i].status !== 'stopped')) {
        const root = godotRootAt(source, p, 'phase');
        if (root.actions.length === 0) continue;
        const sc = godotRecordingScenario(source, root);
        const { actual } = godotTurnChoices(root);
        const hashes: number[] = [];
        const { result } = runPlayoutState(sc, root.state, actual, 1, 0, undefined, {
          startPhase: true,
          maxActions: root.actions.length,
          observer: { actionTaken: (s: State) => void hashes.push(stateHash(s)) },
        });
        // The last action's completion cascade may run into the next (unported) phase: the hashes are taken before it.
        assert.ok(result.stop === 'max_actions' || hashes.length === root.actions.length, `${file} ${p.label}: ${result.error ?? result.stop}`);
        assert.deepEqual(hashes, root.actionSteps.map((s) => s.hashAfter), `${file} ${p.label}: Godot's hash after every action`);
        checked += 1;
        const last = root.actionSteps.at(-1)!.rngCounterAfter ?? root.dice.counter;
        if (last > root.dice.counter) withDice += 1;
      }
    }
  }
  assert.ok(checked > 0, 'no segment checked');
  assert.ok(withDice > 0, 'no checked segment rolled dice');
  console.log(`  ${checked} recorded segments replayed with Godot's dice through the sim (${withDice} rolled dice)`);
});

test('negative control: the same segments with fresh (sim) dice do NOT reproduce Godot where dice were rolled', () => {
  const source = load(FILES[0]);
  const engine = replaySegments(source, Phase.FIRST_TURN_ROLLOFF);
  const p = godotPoints(source, new Set([Phase.FIRST_TURN_ROLLOFF])).find((_, i) => engine[i].status !== 'stopped');
  if (!p) return;
  const root = godotRootAt(source, p, 'phase');
  const sc = godotRecordingScenario(source, root);
  const { fresh } = godotTurnChoices(root);
  const differs = [1, 2, 3, 4, 5, 6].some((seed) => {
    const hashes: number[] = [];
    runPlayoutState(sc, root.state, fresh, seed, 0, undefined, { startPhase: true, maxActions: root.actions.length, observer: { actionTaken: (s: State) => void hashes.push(stateHash(s)) } });
    return JSON.stringify(hashes) !== JSON.stringify(root.actionSteps.map((s) => s.hashAfter));
  });
  assert.ok(differs, 'fresh dice reproduced Godot for every seed');
});

test('the root is Godot\'s exact state; a turn spans the phases up to the next command phase', () => {
  const source = load(FILES[0]);
  const pts = godotPoints(source, new Set([Phase.COMMAND]));
  const root = godotRootAt(source, pts[1], 'turn');
  assert.equal(stateHash(root.state), source.steps[pts[1].enterStep - 1].hashAfter);
  const types = new Set(root.actions.map((a) => a.type));
  assert.ok(root.actions.length > 5 && types.size > 2, [...types].join(','));
  assert.ok(root.dice.counter > 0);
});
